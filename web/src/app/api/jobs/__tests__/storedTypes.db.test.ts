// @vitest-environment node
/**
 * Every kind of generation that the browser tracks has to survive a reload: the route stores the
 * job, Postgres accepts its type, and the list of active jobs gives it back (#10327). Runs on the
 * real migrations. A type that is missing in one of the two places fails here.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { TestHarness } from '@/lib/db/__tests__/pgliteHarness';
import type { GenerationType } from '@/stores/generationStore';

const db = vi.hoisted(() => ({ current: null as TestHarness | null, userId: '' }));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db/client', () => ({
  getNeonSql: () => db.current!.neonSql,
  getDb: () => db.current!.db,
  queryWithResilience: <T>(operation: () => Promise<T>): Promise<T> => operation(),
}));
vi.mock('@/lib/auth/api-auth', () => ({
  authenticateRequest: async () => ({ ok: true, ctx: { user: { id: db.userId } } }),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: async () => ({ allowed: true, remaining: 9, resetAt: 0 }) }));

import { createTestHarness, seedUser } from '@/lib/db/__tests__/pgliteHarness';
import { GET, POST } from '../route';

const TYPES = Object.keys({
  model: 0, texture: 0, sfx: 0, voice: 0, skybox: 0, music: 0, sprite: 0, sprite_sheet: 0, tileset: 0, 'pixel-art': 0,
} satisfies Record<GenerationType, 0>);

beforeAll(async () => {
  db.current = await createTestHarness();
  db.userId = (await seedUser(db.current.neonSql)).id;
});
afterAll(async () => {
  await db.current?.close();
});

it('stores a running job of every type and gives it back after a reload', async () => {
  for (const type of TYPES) {
    const body = JSON.stringify({
      providerJobId: `job-${type}`, provider: 'replicate', type, prompt: 'a knight',
      parameters: { autoPlace: true, targetEntityId: 'hero' },
    });
    const stored = await POST(new NextRequest('http://localhost/api/jobs', { method: 'POST', body }));
    expect([type, stored.status]).toEqual([type, 201]);
  }

  const { jobs } = await (await GET(new NextRequest('http://localhost/api/jobs?status=active'))).json();
  expect(jobs.map((job: { type: string }) => job.type).sort()).toEqual([...TYPES].sort());
  expect(jobs.find((job: { type: string }) => job.type === 'pixel-art')).toMatchObject({
    providerJobId: 'job-pixel-art', status: 'pending', parameters: { autoPlace: true, targetEntityId: 'hero' },
  });
});
