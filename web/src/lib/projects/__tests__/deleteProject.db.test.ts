// @vitest-environment node
// Real Postgres (PGlite) and an in-memory bucket.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHarness, seedUser, type SeededUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';

vi.mock('server-only', () => ({}));

const state = vi.hoisted(() => ({
  harness: null as unknown as TestHarness,
  bucket: new Map<string, Uint8Array>(),

}));

vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  getNeonSql: () => state.harness.neonSql,
  queryWithResilience: (run: () => Promise<unknown>) => run(),
}));
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock('@/lib/storage/r2', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/storage/r2')>(),
  presignUpload: async (key: string) => ({ url: `https://bucket.test/${key}`, headers: {} }),
  getSignedDownloadUrl: async (key: string) => `https://bucket.test/${key}`,
  readFileFromR2: async (key: string) => {
    const bytes = state.bucket.get(key);
    return bytes ? { bytes, etag: 'etag' } : null;
  },
  copyInR2: async (from: string, to: string) => { state.bucket.set(to, state.bucket.get(from)!); },
  deleteManyFromR2: async (keys: string[]) => {
    keys.forEach((key) => state.bucket.delete(key));
    return { requested: keys.length, deleted: keys.length, failedKeys: [], errors: [] };
  },
}));

import { deleteProject } from '../service';

const sql = () => state.harness.neonSql;
let ana: SeededUser;
let ben: SeededUser;
const bundle = (user: SeededUser, slug: string) => `games/${user.clerkId}/${slug}/${randomUUID()}/bundle.json`;

async function seedProject(user: SeededUser): Promise<string> {
  const id = randomUUID();
  await sql()`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${id}, ${user.id}, 'Game', '{}'::jsonb)`;
  return id;
}
async function seedGame(user: SeededUser, project: string, status: string, key: string | null = null): Promise<string> {
  const id = randomUUID();
  await sql()`INSERT INTO published_games (id, user_id, project_id, slug, title, status, cdn_bundle_key)
    VALUES (${id}, ${user.id}, ${project}, ${key?.split('/')[2] ?? id}, 'Game', ${status}, ${key})`;
  return id;
}
const exists = async (project: string) => (await sql()`SELECT 1 FROM projects WHERE id = ${project}`).length === 1;

beforeAll(async () => { state.harness = await createTestHarness(); });
afterAll(async () => { await state.harness.close(); });
beforeEach(async () => {
  await state.harness.truncateAll();
  state.bucket.clear();
  ana = await seedUser(sql(), { clerkId: 'user_ana' });
  ben = await seedUser(sql(), { clerkId: 'user_ben' });
});

describe('deleteProject', () => {
  it('leaves other people\'s projects alone', async () => {
    const project = await seedProject(ben);
    expect(await deleteProject(ana.id, project, { deletePublished: true })).toBe('not_found');
    expect(await exists(project)).toBe(true);
  });

  it('leaves everything in place when a game is public and that was not agreed to', async () => {
    const project = await seedProject(ana);
    const game = await seedGame(ana, project, 'published');
    await sql()`INSERT INTO game_tags (game_id, tag) VALUES (${game}, 'fun')`;
    expect(await deleteProject(ana.id, project)).toBe('published');
    expect(await exists(project)).toBe(true);
    expect(await sql()`SELECT 1 FROM game_tags`).toHaveLength(1);
  });

  it.each(['flagged', 'unpublished', 'published'])('keeps a held game and its reports, whatever was agreed to (%s)', async (status) => {
    const project = await seedProject(ana);
    const [held] = [await seedGame(ana, project, status), await seedGame(ana, project, 'published')];
    await sql()`UPDATE published_games SET flagged_at = now() WHERE id = ${held}`;
    await sql()`INSERT INTO game_reports (game_id, reporter_id, reason) VALUES (${held}, ${ben.id}, 'other')`;
    for (const deletePublished of [false, true]) {
      expect(await deleteProject(ana.id, project, { deletePublished })).toBe('held');
    }
    expect(await exists(project)).toBe(true);
    expect(await sql()`SELECT 1 FROM published_games`).toHaveLength(2);
    expect(await sql()`SELECT 1 FROM game_reports`).toHaveLength(1);

    await sql()`UPDATE published_games SET flagged_at = NULL WHERE id = ${held}`;
    expect(await deleteProject(ana.id, project, { deletePublished: true })).toBe('deleted');
  });

  it('deletes the game, everything about it, and its files', async () => {
    const [project, other, remix] = [await seedProject(ana), await seedProject(ana), await seedProject(ben)];
    const key = bundle(ana, 'maze');
    state.bucket.set(key, new Uint8Array(1));
    const game = await seedGame(ana, project, 'published', key);
    const otherGame = await seedGame(ana, other, 'published');
    for (const id of [game, otherGame]) {
      await sql()`INSERT INTO game_tags (game_id, tag) VALUES (${id}, 'fun')`;
      await sql()`INSERT INTO game_likes (game_id, user_id) VALUES (${id}, ${ben.id})`;
      await sql()`INSERT INTO game_ratings (game_id, user_id, rating) VALUES (${id}, ${ben.id}, 5)`;
      await sql()`INSERT INTO game_comments (game_id, user_id, content) VALUES (${id}, ${ben.id}, 'Nice')`;
      await sql()`INSERT INTO game_reports (game_id, reporter_id, reason) VALUES (${id}, ${ben.id}, 'other')`;
      await sql()`INSERT INTO featured_games (game_id) VALUES (${id})`;
    }
    await sql()`INSERT INTO game_forks (original_game_id, forked_project_id, user_id) VALUES (${game}, ${remix}, ${ben.id})`;
    await sql()`INSERT INTO generation_jobs (user_id, project_id, provider, provider_job_id, type, prompt)
      VALUES (${ana.id}, ${project}, 'meshy', 'job', 'model', 'a chair')`;

    expect(await deleteProject(ana.id, project, { deletePublished: true })).toBe('deleted');
    expect(await exists(project)).toBe(false);
    expect(await exists(other)).toBe(true);
    // The remix is its author's own project.
    expect(await exists(remix)).toBe(true);
    expect(state.bucket.size).toBe(0);
    for (const table of ['game_tags', 'game_likes', 'game_ratings', 'game_comments', 'game_reports', 'featured_games']) {
      const { rows } = await state.harness.pglite.query(`SELECT game_id FROM ${table}`);
      expect(rows, table).toEqual([{ game_id: otherGame }]);
    }
    expect(await sql()`SELECT project_id FROM generation_jobs`).toEqual([{ project_id: null }]);
  });

  it('deletes a remix, and a project whose game is no longer public', async () => {
    const original = await seedGame(ana, await seedProject(ana), 'published');
    const remix = await seedProject(ben);
    await sql()`INSERT INTO game_forks (original_game_id, forked_project_id, user_id) VALUES (${original}, ${remix}, ${ben.id})`;
    await seedGame(ben, remix, 'unpublished');
    expect(await deleteProject(ben.id, remix)).toBe('deleted');
    expect(await sql()`SELECT 1 FROM published_games`).toHaveLength(1);
  });

  it('knows every table that would stop the delete', async () => {
    const { rows } = await state.harness.pglite.query<{ child: string }>(`
      SELECT DISTINCT conrelid::regclass::text AS child FROM pg_constraint
      WHERE contype = 'f' AND confdeltype IN ('a', 'r')
        AND confrelid IN ('projects'::regclass, 'published_games'::regclass) ORDER BY 1`);
    // A new table here needs a statement in deleteProject, and a row in the test above.
    expect(rows.map((row) => row.child)).toEqual([
      'featured_games', 'game_comments', 'game_forks', 'game_likes', 'game_ratings', 'game_reports',
      'game_tags', 'generation_jobs', 'published_games',
    ]);
  });
});
