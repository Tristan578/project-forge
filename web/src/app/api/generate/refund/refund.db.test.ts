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
import { POST, PUT } from './route';

const COST = 100;

async function charge(): Promise<string> {
  const result = await deductTokens(ref.userId, '3d_generation_standard', COST, 'meshy');
  if (!result.success) throw new Error('seed charge failed');
  return result.usageId;
}

async function addJob(usageId: string | null, status: string, imported: number, userId = ref.userId): Promise<string> {
  const [row] = await harness().neonSql`
    INSERT INTO generation_jobs (user_id, provider, provider_job_id, type, prompt, status, imported, token_usage_id)
    VALUES (${userId}::uuid, 'meshy', 'task-1', 'model', 'a chair', ${status}::job_status, ${imported}, ${usageId})
    RETURNING id
  `;
  return String(row.id);
}

async function requestClaim(usageId: string | null, generationJobId: string) {
  const res = await PUT(new NextRequest('http://test/api/generate/refund', {
    method: 'PUT',
    body: JSON.stringify({ usageId, providerFailure: true, generationJobId }),
  }));
  const user = await getUserRow(harness().neonSql, ref.userId);
  return { status: res.status, addon: Number(user?.addon_tokens), body: await res.json() };
}

async function requestRefund(usageId: string, generationJobId?: string): Promise<{ status: number; addon: number }> {
  const res = await POST(new NextRequest('http://test/api/generate/refund', {
    method: 'POST',
    body: JSON.stringify({ usageId, ...(generationJobId !== undefined && { providerFailure: true, generationJobId }) }),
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

  it('refuses a stale provider failure for an authoritative, unimported completion', async () => {
    const usageId = await charge();
    const id = await addJob(usageId, 'completed', 0);
    expect(await requestRefund(usageId, id)).toEqual({ status: 409, addon: 400 });
    // Genuine artifact import failure retains the existing refund path.
    expect(await requestRefund(usageId)).toEqual({ status: 200, addon: 500 });
  });

  it('permits a provider failure refund for a failed job', async () => {
    const usageId = await charge();
    const id = await addJob(usageId, 'failed', 0);
    expect(await requestRefund(usageId, id)).toEqual({ status: 200, addon: 500 });
  });

  it('claims a nonterminal owned job as failed before refund and prevents a later durable callback from finalizing it', async () => {
    const usageId = await charge();
    const id = await addJob(usageId, 'processing', 0);
    expect(await requestRefund(usageId, id)).toEqual({ status: 200, addon: 500 });
    const { updateJobStatusByProviderJob } = await import('@/lib/generate/jobRecord');
    await updateJobStatusByProviderJob('task-1', ref.userId, { status: 'completed', progress: 100, resultUrl: 'https://cdn.example.com/model.glb' });
    const [row] = await harness().neonSql`SELECT status, imported FROM generation_jobs WHERE id = ${id}::uuid`;
    expect(row).toMatchObject({ status: 'failed', imported: 0 });
    expect(await requestRefund(usageId, id)).toEqual({ status: 200, addon: 500 });
  });

  it('refuses a provider failure claim for a row belonging to another account', async () => {
    const usageId = await charge();
    const other = (await seedUser(harness().neonSql)).id;
    const id = await addJob(usageId, 'processing', 0, other);
    expect(await requestRefund(usageId, id)).toEqual({ status: 404, addon: 400 });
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

describe('PUT /api/generate/refund saved failure claim', () => {
  it('confirms actual new credit, and does not report a second credit on replay', async () => {
    const usageId = await charge();
    const id = await addJob(usageId, 'processing', 0);
    expect(await requestClaim(usageId, id)).toEqual({ status: 200, addon: 500,
      body: { success: true, claimed: true, status: 'failed', refunded: true } });
    expect(await requestClaim(usageId, id)).toEqual({ status: 200, addon: 500,
      body: { success: true, claimed: true, status: 'failed', refunded: false } });
  });

  it('claims an exact no-charge row without refund and prevents later provider completion', async () => {
    const id = await addJob(null, 'processing', 0);
    expect(await requestClaim(null, id)).toEqual({ status: 200, addon: 500,
      body: { success: true, claimed: true, status: 'failed', refunded: false } });
    const { updateJobStatusByProviderJob } = await import('@/lib/generate/jobRecord');
    await updateJobStatusByProviderJob('task-1', ref.userId, { status: 'completed', progress: 100, resultUrl: 'https://cdn.example.com/model.glb' });
    const [row] = await harness().neonSql`SELECT status, imported FROM generation_jobs WHERE id = ${id}::uuid`;
    expect(row).toMatchObject({ status: 'failed', imported: 0 });
  });

  it('refuses a no-charge claim for a completed, paid or foreign row', async () => {
    const completed = await addJob(null, 'completed', 0);
    const usageId = await charge();
    const paid = await addJob(usageId, 'processing', 0);
    const other = (await seedUser(harness().neonSql)).id;
    const foreign = await addJob(null, 'processing', 0, other);
    expect((await requestClaim(null, completed)).status).toBe(409);
    expect((await requestClaim(null, paid)).status).toBe(404);
    expect((await requestClaim(null, foreign)).status).toBe(404);
    const rows = await harness().neonSql`SELECT status FROM generation_jobs WHERE id IN (${paid}::uuid, ${foreign}::uuid)`;
    expect(rows).toEqual([{ status: 'processing' }, { status: 'processing' }]);
    expect(Number((await getUserRow(harness().neonSql, ref.userId))?.addon_tokens)).toBe(400);
  });

  it('does not use a separate completed free row to block an exact free-row failure', async () => {
    await addJob('free', 'completed', 0);
    const id = await addJob('free', 'processing', 0);
    expect(await requestClaim('free', id)).toEqual({ status: 200, addon: 500,
      body: { success: true, claimed: true, status: 'failed', refunded: false } });
  });
});
