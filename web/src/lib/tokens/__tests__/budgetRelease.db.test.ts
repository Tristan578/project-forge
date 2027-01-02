// @vitest-environment node
/** Actual synthetic PostgreSQL settlement regressions; no live token accounts. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { drizzle } from 'drizzle-orm/neon-http';
import { neon, neonConfig, NeonDbError } from '@neondatabase/serverless';
import type { RetryOptions } from '@/lib/db/withRetry';
import type { TestHarness, SeedUserOverrides } from '@/lib/db/__tests__/pgliteHarness';

const harnessRef = vi.hoisted(() => ({ current: null as TestHarness | null }));
const faultState = vi.hoisted(() => ({ pending: '' as '' | 'before' | 'after', error: null as DrizzleQueryError | null, armed: false, optedAttempts: [] as number[], recoveryFault: false }));
vi.mock('server-only', () => ({}));
const harness = () => harnessRef.current!;
vi.mock('@/lib/db/client', async () => {
  const { withRetry } = await import('@/lib/db/withRetry');
  return {
    getNeonSql: () => harness().neonSql,
    getDb: () => harness().db,
    queryWithResilience: async <T>(operation: () => Promise<T>, options?: RetryOptions): Promise<T> => {
      const index = faultState.armed && options?.retryWrappedTransientErrors ? faultState.optedAttempts.push(0) - 1 : -1;
      if (faultState.recoveryFault && index === 1) faultState.pending = 'before';
      return withRetry(async () => {
        if (index >= 0) faultState.optedAttempts[index]!++;
        const fault = faultState.pending;
        faultState.pending = '';
        const error = faultState.error;
        if (fault && !error) throw new Error('Missing precomputed driver failure');
        if (fault === 'before') throw error;
        const result = await operation();
        if (fault === 'after') throw error;
        return result;
      }, { ...options, maxAttempts: 3, baseDelayMs: 0, jitterFactor: 0 });
    },
  };
});

import { createTestHarness, seedUser } from '@/lib/db/__tests__/pgliteHarness';
import { releaseUnusedBudget, reserveTokenBudget } from '../budget';
import { refundTokenAmount } from '../service';

beforeAll(async () => { harnessRef.current = await createTestHarness(); });
afterAll(async () => { await harnessRef.current?.close(); });
beforeEach(async () => { faultState.pending = ''; faultState.error = null; faultState.armed = false; faultState.optedAttempts = []; faultState.recoveryFault = false; await harness().truncateAll(); });

type DriverFault = 'ECONNRESET' | 'UND_ERR_SOCKET' | 'http503';

// Execute through the installed Drizzle/neon-http adapter, with Neon fetch
// replaced before creating the client. Only the transport is synthetic; the
// actual driver creates the NeonDbError and Drizzle creates its wrapper.
// Capture the failure before arming the separate disposable PGlite operation.
async function driverFailure(kind: DriverFault): Promise<DrizzleQueryError> {
  const previous = neonConfig.fetchFunction;
  const fakeFetch = vi.fn(async () => {
    if (kind === 'http503') return new Response('', { status: 503 });
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error(kind === 'ECONNRESET' ? 'connection reset by peer' : 'other side closed'), { code: kind }),
    });
  });
  neonConfig.fetchFunction = fakeFetch;
  try {
    const db = drizzle(neon('postgres://synthetic:synthetic@localhost.invalid/synthetic'));
    await db.execute(sql`SELECT 1`);
    throw new Error('Expected synthetic driver failure');
  } catch (error) {
    if (!(error instanceof DrizzleQueryError) || !(error.cause instanceof NeonDbError)) throw error;
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    const driver = error.cause;
    expect(driver.code).toBeUndefined();
    if (kind === 'http503') {
      expect(driver.message).toBe('Server error (HTTP status 503): ');
      expect(driver.sourceError).toBeUndefined();
    } else {
      expect(driver.sourceError).toBeInstanceOf(TypeError);
      expect((driver.sourceError as Error).cause).toMatchObject({
        code: kind, message: kind === 'ECONNRESET' ? 'connection reset by peer' : 'other side closed',
      });
    }
    return error;
  } finally {
    neonConfig.fetchFunction = previous;
  }
}

async function user(tokens: SeedUserOverrides = { monthlyTokens: 100 }) {
  return (await seedUser(harness().neonSql, { tier: 'creator', ...tokens })).id;
}
async function reserve(userId: string, tokens = 30) {
  const result = await reserveTokenBudget(userId, tokens);
  if (!result.success) throw new Error('reservation failed');
  return result.reservationId;
}
// The legacy case tests must not depend on a random UUID containing a–f.
async function casefulReservation(userId: string) {
  const previous = await reserve(userId);
  const canonical = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await harness().db.execute(sql`UPDATE token_usage SET id = ${canonical}::uuid WHERE id = ${previous}::uuid`);
  return canonical;
}
async function pools(userId: string) {
  const [row] = (await harness().db.execute(sql`SELECT monthly_tokens_used, addon_tokens FROM users WHERE id = ${userId}::uuid`)).rows;
  if (!row) throw new Error('Expected seeded synthetic user');
  return { monthlyUsed: Number(row.monthly_tokens_used), addon: Number(row.addon_tokens) };
}
async function ledger(userId: string): Promise<number> {
  const [row] = (await harness().db.execute(sql`SELECT COALESCE(SUM(tokens), 0) AS spent FROM token_usage WHERE user_id = ${userId}::uuid`)).rows;
  return Number(row!.spent);
}

describe('reservation compatibility settlement', () => {
  it('makes a zero-credit release final rather than allowing a changed replay', async () => {
    const id = await user(); const reservation = await reserve(id);
    expect((await releaseUnusedBudget(id, reservation, 30)).refunded).toBe(0);
    expect(await pools(id)).toEqual({ monthlyUsed: 30, addon: 0 });
    expect((await releaseUnusedBudget(id, reservation, 0)).refunded).toBe(0);
    expect(await pools(id)).toEqual({ monthlyUsed: 30, addon: 0 });
    expect(await ledger(id)).toBe(30);
  });

  it('reports only an actual credit, not an idempotently rejected duplicate', async () => {
    const id = await user(); const reservation = await reserve(id);
    expect((await releaseUnusedBudget(id, reservation, 10)).refunded).toBe(20);
    expect((await releaseUnusedBudget(id, reservation, 10)).refunded).toBe(0);
    expect(await pools(id)).toEqual({ monthlyUsed: 10, addon: 0 });
    expect(await ledger(id)).toBe(10);
  });

  it.each([
    ['before', false, 'ECONNRESET'], ['after', false, 'ECONNRESET'],
    ['before', false, 'UND_ERR_SOCKET'], ['after', false, 'UND_ERR_SOCKET'], ['after', true, 'UND_ERR_SOCKET'],
    ['before', false, 'http503'], ['after', false, 'http503'], ['after', true, 'http503'],
  ] as const)('preserves exact monthly/addon allocation and recovers a real wrapped outage %s the atomic write (recovery read fault=%s, code=%s)', async (fault, recoveryFault, code) => {
    const id = await user({ monthlyTokens: 10, addonTokens: 90 }); const reservation = await reserve(id);
    faultState.error = await driverFailure(code);
    faultState.pending = fault; faultState.armed = true; faultState.recoveryFault = recoveryFault;
    const result = await releaseUnusedBudget(id, reservation, 0);
    faultState.armed = false;
    expect(faultState.optedAttempts).toEqual(fault === 'before' ? [2] : [2, recoveryFault ? 2 : 1]);
    expect(result.refunded).toBe(30);
    expect(await pools(id)).toEqual({ monthlyUsed: 0, addon: 90 });
    expect(await ledger(id)).toBe(0);
    const receipts = (await harness().db.execute(sql`
      SELECT refund.tokens, refund.metadata->>'refundedUsageId' AS reservation_key,
        refund.metadata->>'releaseId' AS release_key,
        reserved.metadata->>'releaseId' AS reserved_key
      FROM token_usage refund JOIN token_usage reserved ON reserved.id = ${reservation}::uuid
      WHERE refund.user_id = ${id}::uuid AND refund.operation = 'partial_refund'
    `)).rows;
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ tokens: -30, reservation_key: reservation, release_key: expect.any(String) });
    expect(receipts[0]!.release_key).toBe(receipts[0]!.reserved_key);
    expect((await releaseUnusedBudget(id, reservation, 0)).refunded).toBe(0);
  });

  it('settles concurrent conflicting release requests at most once', async () => {
    const id = await user(); const reservation = await reserve(id);
    const results = await Promise.all([releaseUnusedBudget(id, reservation, 10), releaseUnusedBudget(id, reservation, 20)]);
    const refunds = results.map(r => r.refunded);
    expect(refunds.filter(amount => amount > 0)).toHaveLength(1);
    const credited = refunds[0] + refunds[1];
    expect([10, 20]).toContain(credited);
    expect(await pools(id)).toEqual({ monthlyUsed: 30 - credited, addon: 0 });
    expect(await ledger(id)).toBe(30 - credited);
  });

  it('preserves the existing proportional mixed-pool and add-on-only allocation policy', async () => {
    const mixed = await user({ monthlyTokens: 10, addonTokens: 90 });
    const mixedReservation = await reserve(mixed);
    expect((await releaseUnusedBudget(mixed, mixedReservation, 15)).refunded).toBe(15);
    expect(await pools(mixed)).toEqual({ monthlyUsed: 5, addon: 80 });
    expect(await ledger(mixed)).toBe(15);
    const addon = await user({ monthlyTokens: 0, addonTokens: 100 });
    const addonReservation = await reserve(addon);
    expect((await releaseUnusedBudget(addon, addonReservation, 15)).refunded).toBe(15);
    expect(await pools(addon)).toEqual({ monthlyUsed: 0, addon: 85 });
    expect(await ledger(addon)).toBe(15);
  });

  it.each([
    { total: 66, monthly: 55, unused: 9, monthlyRefund: 7 },
    { total: 22, monthly: 11, unused: 15, monthlyRefund: 7 },
    { total: 98, monthly: 49, unused: 1, monthlyRefund: 0 },
    { total: 8, monthly: 4, unused: 1, monthlyRefund: 1 },
    { total: 28, monthly: 21, unused: 18, monthlyRefund: 14 },
  ])('matches legacy ratio-first pool rounding: $monthly/$total, refund $unused', async ({ total, monthly, unused, monthlyRefund }) => {
    const current = await user({ monthlyTokens: monthly, addonTokens: 100 });
    const legacy = await user({ monthlyTokens: monthly, addonTokens: 100 });
    const currentReservation = await reserve(current, total);
    const legacyReservation = await reserve(legacy, total);
    expect(Math.round(monthly * (unused / total))).toBe(monthlyRefund);
    await refundTokenAmount(legacy, unused, 'pipeline_unused_budget', legacyReservation);
    expect((await releaseUnusedBudget(current, currentReservation, total - unused)).refunded).toBe(unused);
    const expected = { monthlyUsed: monthly - monthlyRefund, addon: 100 - (total - monthly) + unused - monthlyRefund };
    expect(await pools(legacy)).toEqual(expected);
    expect(await pools(current)).toEqual(expected);
    expect(await ledger(current)).toBe(total - unused);
    expect(await ledger(legacy)).toBe(total - unused);
  });

  it('does not take credit for a refund previously committed by legacy code', async () => {
    const id = await user(); const reservation = await reserve(id);
    await refundTokenAmount(id, 30, 'pipeline_unused_budget', reservation);
    expect((await releaseUnusedBudget(id, reservation, 0)).refunded).toBe(0);
    expect(await pools(id)).toEqual({ monthlyUsed: 0, addon: 0 });
    expect(await ledger(id)).toBe(0);
  });

  it.each([false, true])('does not re-credit a legacy refund when the caller changes UUID letter case (legacy uppercase=%s)', async legacyUpper => {
    const id = await user(); const reservation = await casefulReservation(id);
    const upper = reservation.toUpperCase();
    expect(upper).not.toBe(reservation);
    await refundTokenAmount(id, 30, 'pipeline_unused_budget', legacyUpper ? upper : reservation);
    expect(await pools(id)).toEqual({ monthlyUsed: 0, addon: 0 });
    const replay = await releaseUnusedBudget(id, legacyUpper ? reservation : upper, 0);
    expect(replay.refunded).toBe(0);
    expect(await pools(id)).toEqual({ monthlyUsed: 0, addon: 0 });
    expect(await ledger(id)).toBe(0);
    const rows = (await harness().db.execute(sql`SELECT tokens FROM token_usage WHERE user_id = ${id}::uuid AND operation = 'partial_refund'`)).rows;
    expect(rows).toEqual([{ tokens: -30 }]);
  });

  it('writes a canonical reservation identity and recovers lost response for an uppercase caller', async () => {
    const id = await user(); const reservation = await casefulReservation(id);
    faultState.error = await driverFailure('ECONNRESET');
    faultState.pending = 'after'; faultState.armed = true;
    const result = await releaseUnusedBudget(id, reservation.toUpperCase(), 0);
    faultState.armed = false;
    expect(faultState.optedAttempts).toEqual([2, 1]);
    expect(result.refunded).toBe(30);
    expect(await pools(id)).toEqual({ monthlyUsed: 0, addon: 0 });
    const rows = (await harness().db.execute(sql`SELECT metadata->>'refundedUsageId' AS key FROM token_usage WHERE user_id = ${id}::uuid AND operation = 'partial_refund'`)).rows;
    expect(rows).toEqual([{ key: reservation }]);
  });

  it('rolls back closure on refund write failure and can settle after recovery', async () => {
    const id = await user(); const reservation = await reserve(id);
    await harness().db.execute(sql`ALTER TABLE token_usage ADD CONSTRAINT test_fail_refund CHECK (operation <> 'partial_refund')`);
    try {
      faultState.armed = true;
      await expect(releaseUnusedBudget(id, reservation, 0)).rejects.toThrow();
      faultState.armed = false;
      expect(faultState.optedAttempts).toEqual([1]);
      expect(await pools(id)).toEqual({ monthlyUsed: 30, addon: 0 });
      expect(await ledger(id)).toBe(30);
      const [row] = (await harness().db.execute(sql`SELECT metadata FROM token_usage WHERE id = ${reservation}::uuid`)).rows;
      expect(row?.metadata).not.toMatchObject({ released: true });
    } finally {
      await harness().db.execute(sql`ALTER TABLE token_usage DROP CONSTRAINT test_fail_refund`);
    }
    expect((await releaseUnusedBudget(id, reservation, 0)).refunded).toBe(30);
    expect(await pools(id)).toEqual({ monthlyUsed: 0, addon: 0 });
  });

  it('does not close or refund reservations owned by another user', async () => {
    const owner = await user(); const other = await user(); const reservation = await reserve(owner);
    expect((await releaseUnusedBudget(other, reservation, 0)).refunded).toBe(0);
    expect(await pools(other)).toEqual({ monthlyUsed: 0, addon: 0 });
    expect(await pools(owner)).toEqual({ monthlyUsed: 30, addon: 0 });
    expect((await releaseUnusedBudget(owner, reservation, 0)).refunded).toBe(30);
  });
});
