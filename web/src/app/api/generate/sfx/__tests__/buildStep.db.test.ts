// @vitest-environment node
/**
 * A sound that a build generates is paid out of the build's reservation (#10035).
 *
 * The real route, resolver and token code run against Postgres in the process. The sign-in,
 * the rate limits and the provider's HTTP answer are fakes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestHarness } from '@/lib/db/__tests__/pgliteHarness';

const harnessRef = vi.hoisted(() => ({ current: null as TestHarness | null }));
const harness = () => harnessRef.current!;
/** Every statement reaches the database, its answer is lost, and it is sent again. */
const answersAreLost = vi.hoisted(() => ({ current: false }));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db/client', () => ({
  getNeonSql: () => harness().neonSql,
  getDb: () => harness().db,
  queryWithResilience: async <T>(operation: () => Promise<T>): Promise<T> => {
    if (answersAreLost.current) await operation();
    return operation();
  },
}));
vi.mock('@/lib/auth/api-auth', () => ({ authenticateRequest: vi.fn() }));
vi.mock('@/lib/rateLimit', () => ({ rateLimitResponse: vi.fn() }));
vi.mock('@/lib/rateLimit/distributed', () => {
  const allowed = vi.fn().mockResolvedValue({ allowed: true, remaining: 9, resetAt: 0 });
  return { distributedRateLimit: allowed, aggregateGenerationRateLimit: allowed };
});
vi.mock('@/lib/monitoring/sentry-server', () => ({
  captureException: vi.fn(),
  sentryLogger: { info: vi.fn(), warn: vi.fn() },
}));

import { NextRequest } from 'next/server';
import { createTestHarness, getUserRow, seedUser, type SeedUserOverrides } from '@/lib/db/__tests__/pgliteHarness';
import { authenticateRequest } from '@/lib/auth/api-auth';
import { _memoryCache } from '@/lib/api/responseCache';
import { deductFromReservation, releaseUnusedBudget, reserveTokenBudget } from '@/lib/tokens/budget';
import { BUILD_STEP_HEADER } from '@/lib/tokens/buildStep';
import { getTokenCost } from '@/lib/tokens/pricing';
import { silentMp3 } from '@/test/utils/silentMp3';
import { POST } from '../route';

const SOUND = getTokenCost('sfx_generation');
const provider = vi.fn();

beforeAll(async () => {
  harnessRef.current = await createTestHarness();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await harnessRef.current?.close();
});
beforeEach(async () => {
  await harness().truncateAll();
  _memoryCache.clear();
  answersAreLost.current = false;
  vi.stubEnv('PLATFORM_ELEVENLABS_KEY', 'test-key');
  vi.stubGlobal('fetch', provider);
  provider.mockReset().mockImplementation(async () => new Response(silentMp3()));
});

async function userWith(tokens: SeedUserOverrides): Promise<string> {
  const { id } = await seedUser(harness().neonSql, { tier: 'creator', ...tokens });
  vi.mocked(authenticateRequest).mockImplementation(async () => {
    const row = (await getUserRow(harness().neonSql, id))!;
    const user = {
      id, tier: row.tier, monthlyTokens: Number(row.monthly_tokens),
      monthlyTokensUsed: Number(row.monthly_tokens_used), addonTokens: Number(row.addon_tokens),
    };
    return { ok: true, ctx: { clerkId: 'clerk', user } } as never;
  });
  return id;
}

async function reserve(userId: string, tokens: number): Promise<string> {
  const result = await reserveTokenBudget(userId, tokens);
  if (!result.success) throw new Error('not reserved');
  return result.reservationId;
}

async function balance(userId: string): Promise<number> {
  const row = (await getUserRow(harness().neonSql, userId))!;
  return Number(row.monthly_tokens) - Number(row.monthly_tokens_used) + Number(row.addon_tokens);
}

/** What the ledger says was spent: it must match the balance. */
async function ledger(userId: string): Promise<number> {
  const [row] = await harness().neonSql`SELECT COALESCE(SUM(tokens), 0) AS spent FROM token_usage WHERE user_id = ${userId}::uuid`;
  return Number(row!.spent);
}

const generate = (build: string | null, prompt = 'a crate breaking') =>
  POST(new NextRequest('http://localhost/api/generate/sfx', {
    method: 'POST',
    headers: build === null ? {} : { [BUILD_STEP_HEADER]: build },
    body: JSON.stringify({ prompt, durationSeconds: 3 }),
  }));

describe('a sound of a running build', () => {
  it('is paid with the reserved tokens, and the rest is given back', async () => {
    const user = await userWith({ monthlyTokens: 100 });
    const reservation = await reserve(user, 30);
    expect((await generate(`${reservation}/step_4`)).status).toBe(200);
    expect(await balance(user)).toBe(70);

    // The other steps of the build used 7.
    expect((await releaseUnusedBudget(user, reservation, 7)).refunded).toBe(30 - SOUND - 7);
    expect(await balance(user)).toBe(100 - SOUND - 7);
    expect(await ledger(user)).toBe(SOUND + 7);
  });

  it.each([
    ['nothing', new Uint8Array()],
    ['a sound without sound', new Uint8Array(4000).fill(0xff)],
  ])('costs nothing when the provider delivers %s', async (_what, bytes) => {
    const user = await userWith({ monthlyTokens: 100 });
    const reservation = await reserve(user, 30);
    provider.mockResolvedValue(new Response(bytes));
    const response = await generate(`${reservation}/step_4`);
    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain('Your tokens have been refunded');
    await releaseUnusedBudget(user, reservation, 0);
    expect(await balance(user)).toBe(100);
  });

  it.each(['before', 'after'])('costs nothing when the provider fails %s the build has ended', async (when) => {
    const user = await userWith({ monthlyTokens: 10, addonTokens: 90 });
    const reservation = await reserve(user, 30);
    let release = async () => {};
    if (when === 'after') release = async () => { await releaseUnusedBudget(user, reservation, 0); };
    provider.mockImplementation(async () => {
      await release();
      return new Response('down', { status: 500 });
    });
    expect((await generate(`${reservation}/step_4`)).status).toBe(500);
    await releaseUnusedBudget(user, reservation, 0);

    expect(await balance(user)).toBe(100);
    expect(await ledger(user)).toBe(0);
    // Tokens of the month do not come back as bought ones, which never lapse.
    expect(Number((await getUserRow(harness().neonSql, user))!.addon_tokens)).toBe(90);
  });

  it('is charged once when its request arrives twice', async () => {
    const user = await userWith({ monthlyTokens: 100 });
    const reservation = await reserve(user, 60);
    await generate(`${reservation}/step_4`);
    // The same request is answered from the cache.
    expect((await generate(`${reservation}/step_4`)).status).toBe(200);
    // Another server has another cache.
    _memoryCache.clear();
    expect((await generate(`${reservation}/step_4`)).status).toBe(402);

    expect(provider).toHaveBeenCalledOnce();
    await releaseUnusedBudget(user, reservation, 0);
    expect(await balance(user)).toBe(100 - SOUND);
  });

  it('can be made by a trial account whose tokens are all reserved', async () => {
    const user = await userWith({ tier: 'starter', addonTokens: 30 });
    const reservation = await reserve(user, 30);
    expect(await balance(user)).toBe(0);
    expect((await generate(null)).status).toBe(403);
    expect((await generate(`${reservation}/step_4`)).status).toBe(200);
  });

  it.each(['made up', "another person's", 'released', 'used up'])('is not unlocked for an account without tokens by a reservation that is %s', async (which) => {
    // With tokens the account has a cached answer. That one asks for no payment.
    const user = await userWith({ tier: 'starter', addonTokens: SOUND * 2 });
    expect((await generate(null)).status).toBe(200);
    const own = await reserve(user, SOUND);
    let reservation: string = crypto.randomUUID();
    if (which === "another person's") reservation = await reserve((await seedUser(harness().neonSql, { monthlyTokens: 100 })).id, 30);
    if (which === 'released') await releaseUnusedBudget(user, reservation = own, SOUND);
    if (which === 'used up') expect((await generate(`${reservation = own}/step_1`, 'a door')).status).toBe(200);
    provider.mockClear();
    for (const prompt of ['a crate breaking', 'a new sound']) {
      expect((await generate(`${reservation}/step_4`, prompt)).status).toBe(403);
    }
    expect(provider).not.toHaveBeenCalled();
  });

  it('is delivered and charged once when the database does not get its answer through', async () => {
    const user = await userWith({ monthlyTokens: 100 });
    const reservation = await reserve(user, 60);
    answersAreLost.current = true;
    expect((await generate(`${reservation}/step_4`)).status).toBe(200);
    provider.mockResolvedValue(new Response('down', { status: 500 }));
    expect((await generate(`${reservation}/step_5`, 'a door')).status).toBe(500);
    answersAreLost.current = false;
    await releaseUnusedBudget(user, reservation, 0);
    expect(await balance(user)).toBe(100 - SOUND);
    expect(await ledger(user)).toBe(SOUND);
  });

  it('is refused, and the provider not asked, when the reservation cannot pay', async () => {
    const user = await userWith({ monthlyTokens: 200 });
    const small = await reserve(user, SOUND - 1);
    const ended = await reserve(user, 30);
    await releaseUnusedBudget(user, ended, 0);
    const other = await reserve((await seedUser(harness().neonSql, { monthlyTokens: 100 })).id, 30);
    const before = await balance(user);
    for (const reservation of [small, ended, other, crypto.randomUUID()]) {
      expect((await generate(`${reservation}/step_4`)).status).toBe(402);
    }
    expect((await generate('nonsense')).status).toBe(400);
    expect(provider).not.toHaveBeenCalled();
    expect(await balance(user)).toBe(before);
  });

  it('never pays for more than is reserved when steps arrive together', async () => {
    const user = await userWith({ monthlyTokens: 100 });
    const reservation = await reserve(user, SOUND * 2 + 1);
    const paid = await Promise.all(['a', 'b', 'c', 'd'].map((stepId) =>
      deductFromReservation(user, { reservationId: reservation, stepId }, 'sfx_generation', SOUND)));
    expect(paid.filter(Boolean)).toHaveLength(2);
    expect((await releaseUnusedBudget(user, reservation, 0)).refunded).toBe(1);
  });
});
