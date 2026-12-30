// @vitest-environment node
/** The public route of a published game against real Postgres (PGlite) (#10567). */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestHarness, seedUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';

vi.mock('server-only', () => ({}));
const state = vi.hoisted(() => ({ harness: null as unknown as TestHarness, answers: [] as unknown[] }));
vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  queryWithResilience: async (run: () => Promise<unknown>) => {
    const answer = await run();
    state.answers.push(answer);
    return answer;
  },
}));
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/play/publishedScripts', () => ({ arePublishedScriptsOn: async () => false }));

import { GET } from './route';

const sql = () => state.harness.neonSql;
let game: string;

beforeAll(async () => { state.harness = await createTestHarness(); });
afterAll(async () => { await state.harness.close(); });
beforeEach(async () => {
  await state.harness.truncateAll();
  const author = await seedUser(sql(), { clerkId: 'user_author' });
  const project = randomUUID();
  game = randomUUID();
  await sql()`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${project}, ${author.id}, 'Game', '{}'::jsonb)`;
  await sql()`INSERT INTO published_games (id, user_id, project_id, slug, title, status, published_scene_data)
    VALUES (${game}, ${author.id}, ${project}, 'game', 'Game', 'published', '{"entities":[]}'::jsonb)`;
  state.answers = [];
});

const load = async (address: string) => {
  const request = new NextRequest('http://localhost/x', { headers: { 'x-vercel-forwarded-for': address } });
  return (await GET(request, { params: Promise.resolve({ userId: 'user_author', slug: 'game' }) }) as Response).status;
};

it('counts one play for a visitor who loads the game many times', async () => {
  for (let i = 0; i < 3; i += 1) expect(await load('203.0.113.1')).toBe(200);
  await load('203.0.113.2');
  // The answer does not wait for the count.
  await vi.waitFor(async () => expect(await sql()`SELECT play_count FROM published_games`).toEqual([{ play_count: 2 }]));
});

it.each(['unpublished', 'processing', 'flagged'])('does not even read a game that is %s', async (status) => {
  await sql()`UPDATE published_games SET status = ${status}`;
  expect(await load('203.0.113.3')).toBe(404);
  // The creator is found, and no game.
  expect(state.answers).toEqual([[expect.objectContaining({ id: expect.any(String) })], []]);
});
