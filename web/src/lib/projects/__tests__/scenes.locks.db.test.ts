// @vitest-environment node
// The locks of stored scenes, with real connections to a real Postgres. PGlite has only one,
// so `scenes.db.test.ts` would pass without them. Runs where the engine-journeys job of
// ci.yml has set up its database, and is skipped everywhere else.
import { randomUUID } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { describe, expect, it, vi } from 'vitest';
import { applyE2eNeonEndpointOverride } from '@/lib/db/e2eNeonEndpoint';
import * as schema from '@/lib/db/schema';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db/client', () => ({
  getNeonSql: () => sql,
  getDb: () => drizzle(sql, { schema }),
  // The real one tries again after some errors. Here every one has to show.
  queryWithResilience: async (run: () => Promise<unknown>) => run(),
}));

import { SCENE_STORAGE_LIMITS, type SceneStorageTier } from '../limits';
import { saveProject, storeSceneVersion, type ProjectSave } from '../scenes';
import { deleteProject } from '../service';

const available = Boolean(process.env.E2E_NEON_HTTP_ENDPOINT);
if (available) applyE2eNeonEndpointOverride();
const sql = neon(available ? process.env.DATABASE_URL! : 'postgres://x:x@localhost/x');

const ROUNDS = 40;
const LIMIT = SCENE_STORAGE_LIMITS.starter.bytes;
const v = (digit: string) => digit.repeat(64);
const scene = (length: number) => ({ formatVersion: 3, entities: ['x'.repeat(length)] });

async function seed(tier: SceneStorageTier, projects = 1): Promise<{ user: string; projects: string[] }> {
  const user = randomUUID();
  await sql`INSERT INTO users (id, clerk_id, email, tier) VALUES (${user}::uuid, ${user}, ${`${user}@example.test`}, ${tier}::tier)`;
  const ids = Array.from({ length: projects }, () => randomUUID());
  for (const id of ids) {
    await sql`INSERT INTO projects (id, user_id, name, scene_data, updated_at) VALUES (${id}::uuid, ${user}::uuid, 'Game', '{}'::jsonb, 'epoch')`;
  }
  return { user, projects: ids };
}

/** Content that takes `bytes` of the storage, as far as the limits know. */
const fill = (project: string, version: string, bytes: number, hoursAgo = 0) => sql`
  INSERT INTO project_scenes (project_id, version, data, byte_size, stored_at)
  VALUES (${project}::uuid, ${version}, '{}'::jsonb, ${bytes}::integer, now() - ${hoursAgo}::integer * interval '1 hour')`;

/** A save of the open scene, and of another one whose content is stored already. */
const save = (openVersion: string, length: number, other?: string): ProjectSave => ({
  sceneData: { ...scene(length), sceneId: 'a' }, openVersion, baseRevision: 0, baseUpdatedAt: 0, saveId: randomUUID(),
  scenes: [
    { id: 'a', name: 'Main', isStart: true, version: openVersion },
    ...(other === undefined ? [] : [{ id: 'b', name: 'Level 2', isStart: false, version: other }]),
  ],
});

const wait = (ms: number) => sql`SELECT pg_sleep(${ms / 1000})`;

const count = <T>(results: T[], wanted: T) => results.filter((result) => result === wanted).length;

it.runIf(process.env.LOCK_TESTS_REQUIRED === 'true')('has the database that CI sets up for it', () => {
  expect(available, 'E2E_NEON_HTTP_ENDPOINT is not set, so no lock would be tested').toBe(true);
});

describe.skipIf(!available)('two connections', () => {
  // Removing old content to make room and listing it must not happen at once: the list would name
  // a scene that is gone, and the project would not open on another computer.
  it('cannot save one project twice from the same version, nor list a scene that the other one removes', async () => {
    const statuses: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const { user, projects: [project] } = await seed('pro');
      await fill(project, v('b'), 1000, 2);
      // There is room for the small save. The big one has to remove "b", which no list names yet.
      await fill(project, v('f'), LIMIT - 5000);
      const results = await Promise.all([
        saveProject(user, 'pro', project, save(v('1'), 10, v('b'))),
        saveProject(user, 'pro', project, save(v('2'), 6000)),
        saveProject(user, 'pro', project, save(v('3'), 6000)),
        // An upload makes room as well.
        storeSceneVersion(user, 'pro', project, v('4'), scene(6000)),
      ]);
      const outcome = results.flatMap((result) => (typeof result === 'string' ? [] : [result.status]));
      statuses.push(...outcome);
      expect(count(outcome, 'saved')).toBeLessThanOrEqual(1);
      const missing = await sql`
        SELECT item->>'version' AS version FROM projects p, jsonb_array_elements(p.scenes->'items') AS item
        WHERE p.id = ${project}::uuid AND NOT EXISTS (
          SELECT 1 FROM project_scenes s WHERE s.project_id = p.id AND s.version = item->>'version')`;
      expect(missing).toEqual([]);
    }
    expect(statuses).toContain('saved');
  }, 120_000);

  it('cannot store more than the plan holds, in one project or in two', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const paid = await seed('pro');
      const free = await seed('starter', 2);
      await fill(paid.projects[0], v('f'), LIMIT - 1500);
      await fill(free.projects[0], v('f'), LIMIT - 1500);
      const uploads = await Promise.all([
        ...['1', '2', '3'].map((digit) => storeSceneVersion(paid.user, 'pro', paid.projects[0], v(digit), scene(10))),
        ...['1', '2', '3', '4'].map((digit, index) => storeSceneVersion(free.user, 'starter', free.projects[index % 2], v(digit), scene(10))),
      ]);
      expect([count(uploads.slice(0, 3), 'stored'), count(uploads.slice(3), 'stored')]).toEqual([1, 1]);
      expect(count(uploads, 'storage_full')).toBe(5);

      // The open scene is stored with a save, so saves share the same room.
      const saver = await seed('starter', 2);
      await fill(saver.projects[0], v('f'), LIMIT - 1500);
      const saves = await Promise.all(saver.projects.map((project) => saveProject(saver.user, 'starter', project, save(v('1'), 10))));
      expect(saves.map(({ status }) => status).sort()).toEqual(['saved', 'storage_full']);
    }
  }, 120_000);

  // A free account has one limit for all its projects, so making room in one takes old content from
  // another. A deletion removes the same rows, in any order that the database likes.
  it('do not wait for each other for ever when one makes room in a project that is being deleted', async () => {
    const { user, projects: [open, other] } = await seed('starter', 2);
    for (const digit of ['a', 'b', 'c']) await fill(other, v(digit), LIMIT / 2, 2);
    const [stored] = await Promise.all([
      wait(200).then(() => storeSceneVersion(user, 'starter', open, v('1'), scene(10))),
      sql.transaction([
        sql`SELECT id FROM projects WHERE id = ${other}::uuid FOR UPDATE`,
        sql`DELETE FROM project_scenes WHERE project_id = ${other}::uuid AND version = ${v('c')}`,
        sql`SELECT pg_sleep(1)`,
        sql`DELETE FROM projects WHERE id = ${other}::uuid`,
      ]),
    ]);
    expect(stored).toBe('stored');
    expect(await sql`SELECT 1 FROM project_scenes WHERE project_id = ${other}::uuid`).toEqual([]);
  }, 60_000);

  it('leave nothing behind, and do not block each other, when a project is deleted while it is saved', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { user, projects: [project] } = await seed('pro');
      // Both a save and a deletion remove these: they must not wait for each other for ever.
      await fill(project, v('b'), LIMIT, 2);
      const [saved, stored] = await Promise.all([
        saveProject(user, 'pro', project, save(v('1'), 10)),
        storeSceneVersion(user, 'pro', project, v('2'), scene(10)),
        deleteProject(user, project),
      ]);
      expect(['saved', 'not_found']).toContain(saved.status);
      expect(['stored', 'not_found']).toContain(stored);
      expect(await sql`SELECT 1 FROM projects WHERE id = ${project}::uuid`).toEqual([]);
      expect(await sql`SELECT 1 FROM project_scenes WHERE project_id = ${project}::uuid`).toEqual([]);
    }
  }, 120_000);
});
