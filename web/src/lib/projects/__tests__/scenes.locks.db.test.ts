// @vitest-environment node
// The locks of stored scenes, with real connections to a real Postgres. PGlite has only one,
// so `scenes.db.test.ts` would pass without them. Runs where the engine-journeys job of
// ci.yml has set up its database, and is skipped everywhere else.
//
// The proxy there checks the password again for each request, which takes 0.2 s or more, while the
// query takes 2 ms. So there are few requests, and `paced` makes sure that they overlap.
import { randomUUID } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { describe, expect, it, vi } from 'vitest';
import { applyE2eNeonEndpointOverride } from '@/lib/db/e2eNeonEndpoint';
import * as schema from '@/lib/db/schema';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db/client', () => ({
  getNeonSql: () => pacedSql(),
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

let pace: { startAt: number; pause: number } | null = null;

/** The same statements in one transaction, but it begins at a set time and pauses after each of them. */
function pacedSql(): typeof sql {
  if (!pace) return sql;
  const { startAt, pause } = pace;
  const transaction = async (queries: Array<ReturnType<typeof sql>>) => {
    const results = await sql.transaction([
      sql`SELECT pg_sleep_until(to_timestamp(${startAt / 1000}))`,
      ...queries.flatMap((query) => [query, sql`SELECT pg_sleep(${pause / 1000})`]),
    ]);
    return queries.map((_query, index) => results[1 + 2 * index]);
  };
  return Object.assign((...args: Parameters<typeof sql>) => sql(...args), { transaction }) as unknown as typeof sql;
}

/** `run` asks for its connection before it waits for anything, so the pace is its own. */
function paced<T>(startAt: number, run: () => Promise<T>, pause = 150): Promise<T> {
  pace = { startAt, pause };
  try {
    return run();
  } finally {
    pace = null;
  }
}

/** Late enough for the proxy to have let all requests of a test in. */
const soon = () => Date.now() + 1200;
const LIMIT = SCENE_STORAGE_LIMITS.starter.bytes;
const v = (digit: string) => digit.repeat(64);
const scene = (length: number) => ({ formatVersion: 3, entities: ['x'.repeat(length)] });

/** A person with projects, and what each of them stores: `bytes` as far as the limits know. */
async function seed(tier: SceneStorageTier, ...projects: Array<Array<{ version: string; bytes: number; hoursAgo?: number }>>) {
  const user = randomUUID();
  // In this order in the table, which is not the order of the ids.
  const ids = projects.map(() => randomUUID()).sort().reverse();
  const rows = projects.flatMap((stored, index) => stored.map((row) => ({ hoursAgo: 0, ...row, project: ids[index] })));
  await sql.transaction([
    sql`INSERT INTO users (id, clerk_id, email, tier) VALUES (${user}::uuid, ${user}, ${`${user}@example.test`}, ${tier}::tier)`,
    ...ids.map((id) => sql`INSERT INTO projects (id, user_id, name, scene_data, updated_at) VALUES (${id}::uuid, ${user}::uuid, 'Game', '{}'::jsonb, 'epoch')`),
    sql`
      INSERT INTO project_scenes (project_id, version, data, byte_size, stored_at)
      SELECT project, version, '{}'::jsonb, bytes, now() - "hoursAgo" * interval '1 hour'
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS row(project uuid, version text, bytes integer, "hoursAgo" integer)`,
  ]);
  return { user, projects: ids };
}

/** A save of the open scene, and of another one whose content is stored already. */
const save = (openVersion: string, length: number, other?: string): ProjectSave => ({
  sceneData: { ...scene(length), sceneId: 'a' }, openVersion, baseRevision: 0, baseUpdatedAt: 0, saveId: randomUUID(),
  scenes: [
    { id: 'a', name: 'Main', isStart: true, version: openVersion },
    ...(other === undefined ? [] : [{ id: 'b', name: 'Level 2', isStart: false, version: other }]),
  ],
});

const until = (time: number) => sql`SELECT pg_sleep_until(to_timestamp(${time / 1000}))`;

it.runIf(process.env.LOCK_TESTS_REQUIRED === 'true')('has the database that CI sets up for it', () => {
  expect(available, 'E2E_NEON_HTTP_ENDPOINT is not set, so no lock would be tested').toBe(true);
});

describe.skipIf(!available)('two connections', () => {
  // Removing old content to make room and listing it must not happen at once: the list would name
  // a scene that is gone, and the project would not open on another computer.
  it('cannot save one project twice from the same version, nor list a scene that the other one removes', async () => {
    // Either can come first.
    await Promise.all([{ listing: 0, removing: 60 }, { listing: 60, removing: 0 }].map(async ({ listing, removing }) => {
      // There is room for the small save. The big one has to remove "b", which no list names yet.
      const { user, projects: [project] } = await seed('pro', [{ version: v('b'), bytes: 1000, hoursAgo: 2 }, { version: v('f'), bytes: LIMIT - 5000 }]);
      const start = soon();
      const [listed, big] = await Promise.all([
        paced(start + listing, () => saveProject(user, 'pro', project, save(v('1'), 10, v('b')))),
        paced(start + removing, () => saveProject(user, 'pro', project, save(v('2'), 5000))),
        // An upload makes room as well.
        paced(start + removing + 30, () => storeSceneVersion(user, 'pro', project, v('4'), scene(5000))),
      ]);
      expect([listed.status, big.status].filter((status) => status === 'saved').length).toBeLessThanOrEqual(1);
      if (listing < removing) expect(listed.status).toBe('saved');
      const missing = await sql`
        SELECT item->>'version' AS version FROM projects p, jsonb_array_elements(p.scenes->'items') AS item
        WHERE p.id = ${project}::uuid AND NOT EXISTS (
          SELECT 1 FROM project_scenes s WHERE s.project_id = p.id AND s.version = item->>'version')`;
      expect(missing).toEqual([]);
    }));
  }, 30_000);

  it('cannot store more than the plan holds, in one project or in two', async () => {
    const full = [{ version: v('f'), bytes: LIMIT - 1500 }];
    const [paid, free, saver] = await Promise.all([seed('pro', full), seed('starter', full, []), seed('starter', full, [])]);
    const start = soon();
    const [inOne, inTwo, saves] = await Promise.all([
      Promise.all(['1', '2'].map((digit) => paced(start, () => storeSceneVersion(paid.user, 'pro', paid.projects[0], v(digit), scene(10))))),
      Promise.all(free.projects.map((project, index) => paced(start, () => storeSceneVersion(free.user, 'starter', project, v(String(index)), scene(10))))),
      // The open scene is stored with a save, so saves share the same room.
      Promise.all(saver.projects.map((project) => paced(start, () => saveProject(saver.user, 'starter', project, save(v('1'), 10))))),
    ]);
    expect(inOne.sort()).toEqual(['storage_full', 'stored']);
    expect(inTwo.sort()).toEqual(['storage_full', 'stored']);
    expect(saves.map(({ status }) => status).sort()).toEqual(['saved', 'storage_full']);
  }, 30_000);

  // Two that lock the projects of one account in different orders would wait for each other for ever.
  // At the same time as the next one, which has an account of its own.
  it.concurrent('wait for the projects of one account in the order of their ids', async () => {
    const { user, projects } = await seed('starter', [], []);
    const [last, first] = projects;
    const start = soon();
    const [stored, other] = await Promise.all([
      paced(start + 300, () => storeSceneVersion(user, 'starter', last, v('1'), scene(10))),
      sql.transaction([
        sql`SELECT pg_sleep_until(to_timestamp(${start / 1000}))`,
        sql`SELECT id FROM projects WHERE id = ${first}::uuid FOR UPDATE`,
        sql`SELECT pg_sleep(1)`,
        // The upload is waiting for the first one now, so it must not have this one yet.
        sql`SELECT id FROM projects WHERE id = ${last}::uuid FOR UPDATE NOWAIT`,
      ]),
    ]);
    expect(stored).toBe('stored');
    expect(other[3]).toEqual([{ id: last }]);
  }, 30_000);

  // A free account has one limit for all its projects, so making room in one takes old content from
  // another. A deletion removes the same rows, in any order that the database likes.
  it.concurrent('do not wait for each other for ever when one makes room in a project that is being deleted', async () => {
    const { user, projects: [open, other] } = await seed('starter', [], ['a', 'b', 'c'].map((digit) => ({ version: v(digit), bytes: LIMIT / 2, hoursAgo: 2 })));
    const start = soon();
    const [stored] = await Promise.all([
      paced(start + 300, () => storeSceneVersion(user, 'starter', open, v('1'), scene(10))),
      sql.transaction([
        sql`SELECT pg_sleep_until(to_timestamp(${start / 1000}))`,
        sql`SELECT id FROM projects WHERE id = ${other}::uuid FOR UPDATE`,
        sql`DELETE FROM project_scenes WHERE project_id = ${other}::uuid AND version = ${v('c')}`,
        sql`SELECT pg_sleep(1)`,
        sql`DELETE FROM projects WHERE id = ${other}::uuid`,
      ]),
    ]);
    expect(stored).toBe('stored');
    expect(await sql`SELECT 1 FROM project_scenes WHERE project_id = ${other}::uuid`).toEqual([]);
  }, 30_000);

  it('leave nothing behind, and do not block each other, when a project is deleted while it is saved', async () => {
    // Both a save and a deletion remove "b": they must not wait for each other for ever.
    const { user, projects: [project] } = await seed('pro', [{ version: v('b'), bytes: LIMIT, hoursAgo: 2 }]);
    const start = soon();
    const [saved, stored] = await Promise.all([
      // The save removes "b" 0.7 s after its start, and changes the project 0.7 s after that.
      paced(start, () => saveProject(user, 'pro', project, save(v('1'), 10)), 700),
      paced(start + 1500, () => storeSceneVersion(user, 'pro', project, v('2'), scene(10))),
      // Its own request takes up to 0.4 s more.
      until(start + 800).then(() => deleteProject(user, project)),
    ]);
    expect(saved.status).toBe('saved');
    expect(['stored', 'not_found']).toContain(stored);
    expect(await sql`SELECT 1 FROM projects WHERE id = ${project}::uuid`).toEqual([]);
    expect(await sql`SELECT 1 FROM project_scenes WHERE project_id = ${project}::uuid`).toEqual([]);
  }, 30_000);
});
