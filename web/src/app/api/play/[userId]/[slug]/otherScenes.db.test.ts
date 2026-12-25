// @vitest-environment node
/**
 * Playing, remixing and forking a game never gives away the author's other scenes (#10600).
 * The real routes against real Postgres (PGlite).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestHarness, seedUser, type SeededUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';

vi.mock('server-only', () => ({}));
const state = vi.hoisted(() => ({ harness: null as unknown as TestHarness, visitor: null as unknown as { id: string; clerkId: string; tier: string } }));
vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  getNeonSql: () => state.harness.neonSql,
  queryWithResilience: (run: () => Promise<unknown>) => run(),
}));
vi.mock('@/lib/rateLimit', async (original) => ({
  ...(await original<typeof import('@/lib/rateLimit')>()),
  rateLimitPublicRoute: async () => null,
  rateLimit: async () => ({ allowed: true, remaining: 1, resetAt: 0 }),
}));
vi.mock('@/lib/auth/safe-auth', () => ({ safeAuth: async () => ({ userId: state.visitor.clerkId }) }));
vi.mock('@/lib/auth/api-auth', () => ({ authenticateRequest: async () => ({ ok: true, ctx: { clerkId: state.visitor.clerkId, user: state.visitor } }) }));
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));

import { GET as PLAY } from './route';
import { POST as REMIX } from './remix/route';
import { POST as FORK } from '@/app/api/community/games/[id]/fork/route';

const sql = () => state.harness.neonSql;
const SECRET = 'the secret level';
let author: SeededUser;
let game: string;

beforeAll(async () => { state.harness = await createTestHarness(); });
afterAll(async () => { await state.harness.close(); });
beforeEach(async () => {
  await state.harness.truncateAll();
  author = await seedUser(sql(), { clerkId: 'user_author' });
  const visitor = await seedUser(sql(), { clerkId: 'user_visitor', tier: 'pro' });
  state.visitor = { id: visitor.id, clerkId: visitor.clerkId, tier: 'pro' };
  const project = randomUUID();
  game = randomUUID();
  const version = 'c'.repeat(64);
  const scene = JSON.stringify({ formatVersion: 3, entities: [], metadata: { name: 'Shown' }, sceneId: 'a' });
  const items = [{ id: 'a', name: 'Shown', isStart: true, version: 'a'.repeat(64) }, { id: 'b', name: SECRET, isStart: false, version }];
  await sql()`INSERT INTO projects (id, user_id, name, scene_data, scenes)
    VALUES (${project}, ${author.id}, 'Game', ${scene}::jsonb, ${JSON.stringify({ saveId: 's', openId: 'a', savedAt: 0, items })}::jsonb)`;
  await sql()`INSERT INTO project_scenes (project_id, version, data, byte_size) VALUES (${project}, ${version}, ${JSON.stringify({ entities: [SECRET] })}::jsonb, 30)`;
  await sql()`INSERT INTO published_games (id, user_id, project_id, slug, title, status) VALUES (${game}, ${author.id}, ${project}, 'game', 'Game', 'published')`;
});

const params = () => ({ params: Promise.resolve({ userId: author.clerkId, slug: 'game', id: game }) });
const request = (method: string) => new NextRequest('http://localhost/x', { method, ...(method === 'POST' ? { body: '{}' } : {}) });

describe('the other scenes of a published project', () => {
  it('are not in what players get', async () => {
    await sql()`UPDATE published_games SET published_scene_data = (SELECT scene_data FROM projects LIMIT 1)`;
    const response = await PLAY(request('GET'), params()) as Response;
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain('Shown');
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain('saveId');
  });

  it('are not found, nor is the draft, in a game without a snapshot', async () => {
    const response = await PLAY(request('GET'), params()) as Response;
    expect([response.status, await response.text()]).toEqual([404, '{"error":"Game not found"}']);
  });

  it.each([['a remix', REMIX, 'POST'], ['a fork', FORK, 'POST']] as const)(
    'are not in %s of a game without a snapshot either, when one of them was open at the last save', async (_what, route, method) => {
      const shown = JSON.stringify({ formatVersion: 3, entities: [], metadata: { name: 'Shown' } });
      const open = JSON.stringify({ formatVersion: 3, entities: [SECRET], metadata: { name: SECRET }, sceneId: 'b' });
      await sql()`INSERT INTO project_scenes (project_id, version, data, byte_size) SELECT id, ${'a'.repeat(64)}, ${shown}::jsonb, 60 FROM projects`;
      await sql()`UPDATE projects SET scene_data = ${open}::jsonb, scenes = scenes || '{"openId":"b"}'::jsonb`;
      const response = await route(request(method), params() as never) as Response;
      expect(response.status).toBeLessThan(300);
      const copies = await sql()`SELECT scene_data::text AS scene FROM projects WHERE user_id = ${state.visitor.id}`;
      const result = `${await response.text()} ${copies.map(({ scene: copied }) => copied as string).join()}`;
      expect(result).toContain('Shown');
      expect(result).not.toContain(SECRET);
    },
  );

  it.each([['a remix', REMIX], ['a fork', FORK]])('are not in %s', async (_what, route) => {
    await sql()`UPDATE published_games SET published_scene_data = (SELECT scene_data FROM projects LIMIT 1)`;
    const response = await route(request('POST'), params() as never) as Response;
    expect(response.status).toBeLessThan(300);
    expect(await response.text()).not.toContain(SECRET);
    const [copy] = await sql()`SELECT id, scenes, save_revision, scene_data::text AS scene FROM projects WHERE user_id = ${state.visitor.id}`;
    expect(copy).toMatchObject({ scenes: null, save_revision: 0 });
    expect(copy.scene).toContain('Shown');
    expect(copy.scene).not.toContain(SECRET);
    expect(await sql()`SELECT 1 FROM project_scenes WHERE project_id = ${copy.id}`).toEqual([]);
  });
});
