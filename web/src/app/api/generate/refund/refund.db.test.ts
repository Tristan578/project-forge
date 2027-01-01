// @vitest-environment node
/**
 * POST /api/generate/refund against a real Postgres (PGlite, production
 * migrations): which charges come back, read from the balance and not from a
 * mocked query.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { TestHarness } from '@/lib/db/__tests__/pgliteHarness';

const ref = vi.hoisted(() => ({ harness: null as TestHarness | null, userId: '' }));
function harness(): TestHarness {
  if (!ref.harness) throw new Error('PGlite harness not initialised');
  return ref.harness;
}

vi.mock('server-only', () => ({}));
vi.mock('@/lib/monitoring/sentry-server');
vi.mock('@/lib/db/client', () => ({
  getDb: () => harness().db,
  getNeonSql: () => harness().neonSql,
  queryWithResilience: (fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@/lib/api/middleware', () => ({
  withApiMiddleware: async (req: { json: () => Promise<unknown> }) => ({
    userId: ref.userId,
    body: await req.json(),
  }),
}));

import { createTestHarness, getUserRow, seedUser } from '@/lib/db/__tests__/pgliteHarness';
import { deductTokens } from '@/lib/tokens/service';
import { POST } from './route';

const COST = 100;

async function charge(): Promise<string> {
  const result = await deductTokens(ref.userId, '3d_generation_standard', COST, 'meshy');
  if (!result.success) throw new Error('seed charge failed');
  return result.usageId;
}

async function addJob(usageId: string, status: string, imported: number, userId = ref.userId): Promise<void> {
  await harness().neonSql`
    INSERT INTO generation_jobs (user_id, provider, provider_job_id, type, prompt, status, imported, token_usage_id)
    VALUES (${userId}::uuid, 'meshy', 'task-1', 'model', 'a chair', ${status}::job_status, ${imported}, ${usageId})
  `;
}

async function requestRefund(usageId: string): Promise<{ status: number; addon: number }> {
  const res = await POST(new NextRequest('http://test/api/generate/refund', {
    method: 'POST',
    body: JSON.stringify({ usageId }),
  }));
  const user = await getUserRow(harness().neonSql, ref.userId);
  return { status: res.status, addon: Number(user?.addon_tokens) };
}

beforeAll(async () => {
  ref.harness = await createTestHarness();
});
afterAll(async () => {
  await ref.harness?.close();
});
beforeEach(async () => {
  await harness().truncateAll();
  ref.userId = (await seedUser(harness().neonSql, { addonTokens: 500 })).id;
});

describe('POST /api/generate/refund', () => {
  it('refuses a charge whose result is in the editor', async () => {
    const usageId = await charge();
    await addJob(usageId, 'completed', 1);
    expect(await requestRefund(usageId)).toEqual({ status: 409, addon: 400 });
  });

  it.each([
    ['is still running (a time-out)', 'processing', 0],
    ['finished on the server but could not be imported', 'completed', 0],
    ['failed', 'failed', 0],
    ['failed while no tab was open', 'failed', 1],
  ])('refunds a charge whose job %s', async (_name, status, imported) => {
    const usageId = await charge();
    await addJob(usageId, status, imported);
    expect(await requestRefund(usageId)).toEqual({ status: 200, addon: 500 });
  });

  it('refunds a charge whose job was never recorded', async () => {
    expect(await requestRefund(await charge())).toEqual({ status: 200, addon: 500 });
  });

  it('does not let a job row of somebody else stop a refund', async () => {
    const usageId = await charge();
    const other = (await seedUser(harness().neonSql)).id;
    await addJob(usageId, 'completed', 1, other);
    expect(await requestRefund(usageId)).toEqual({ status: 200, addon: 500 });
  });
});
