// @vitest-environment node
/** Actual synthetic PostgreSQL settlement regressions; no live token accounts. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { RetryOptions } from '@/lib/db/withRetry';
import type { TestHarness, SeedUserOverrides } from '@/lib/db/__tests__/pgliteHarness';

const harnessRef = vi.hoisted(() => ({ current: null as TestHarness | null }));
const faultState = vi.hoisted(() => ({ pending: '' as '' | 'before' | 'after', code: 'ECONNRESET' as 'ECONNRESET' | 'UND_ERR_SOCKET', armed: false, optedAttempts: [] as number[], recoveryFault: false }));
vi.mock('server-only', () => ({}));
const harness = () => harnessRef.current!;
vi.mock('@/lib/db/client', async () => {
  const { withRetry } = await import('@/lib/db/withRetry');
  const { DrizzleQueryError } = await import('drizzle-orm/errors');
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
        const err = new DrizzleQueryError('synthetic parameterized statement', [],
          Object.assign(new Error(faultState.code === 'ECONNRESET' ? 'connection reset by peer' : 'other side closed'), { code: faultState.code }));
        if (fault === 'before') throw err;
        const result = await operation();
        if (fault === 'after') throw err;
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
beforeEach(async () => { faultState.pending = ''; faultState.code = 'ECONNRESET'; faultState.armed = false; faultState.optedAttempts = []; faultState.recoveryFault = false; await harness().truncateAll(); });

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
    ['before', false, 'UND_ERR_SOCKET'], ['after', true, 'UND_ERR_SOCKET'],
  ] as const)('preserves exact monthly/addon allocation and recovers a real wrapped outage %s the atomic write (recovery read fault=%s, code=%s)', async (fault, recoveryFault, code) => {
    const id = await user({ monthlyTokens: 10, addonTokens: 90 }); const reservation = await reserve(id);
    faultState.pending = fault; faultState.armed = true; faultState.recoveryFault = recoveryFault; faultState.code = code;
    const result = await releaseUnusedBudget(id, reservation, 0);
    faultState.armed = false;
    expect(faultState.optedAttempts).toEqual(fault === 'before' ? [2] : [2, recoveryFault ? 2 : 1]);
    expect(result.refunded).toBe(30);
    expect(await pools(id)).toEqual({ monthlyUsed: 0, addon: 90 });
    expect(await ledger(id)).toBe(0);
    expect((await harness().db.execute(sql`SELECT tokens FROM token_usage WHERE user_id = ${id}::uuid AND operation = 'partial_refund'`)).rows).toEqual([{ tokens: -30 }]);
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
