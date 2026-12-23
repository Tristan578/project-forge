// @vitest-environment node
/** Which games show their project's draft, asked of a real Postgres (#10633). */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createTestHarness, seedUser, type SeededUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';
import { projects, publishedGames } from '@/lib/db/schema';

vi.mock('server-only', () => ({}));
const ref = vi.hoisted(() => ({ current: null as unknown as TestHarness }));
vi.mock('@/lib/db/client', () => ({ getDb: () => ref.current.db, queryWithResilience: (run: () => Promise<unknown>) => run() }));

import { listProjects } from '@/lib/projects/service';
import { publicationShowsDraft } from '../showsDraft';

let user: SeededUser;
beforeAll(async () => { ref.current = await createTestHarness(); }, 60_000);
afterAll(() => ref.current.close());
beforeEach(async () => { user = await seedUser(ref.current.neonSql); });

async function project(games: Partial<typeof publishedGames.$inferInsert>[]) {
  const id = randomUUID();
  await ref.current.db.insert(projects).values({ id, userId: user.id, name: 'P', sceneData: { entities: [] } });
  for (const game of games) {
    await ref.current.db.insert(publishedGames).values({ userId: user.id, projectId: id, slug: randomUUID(), title: 'G', status: 'published', ...game });
  }
  return id;
}

it('finds published games without a copy, and the projects that they show', async () => {
  const old = await project([{}, { publishedSceneData: { entities: [] } }]);
  const fine = await project([{ publishedSceneData: { entities: [] } }, { cdnBundleKey: 'games/x/bundle.json' }]);
  const hidden = await project([{ status: 'unpublished' }, { status: 'flagged' }]);
  const never = await project([]);
  const list = Object.fromEntries((await listProjects(user.id)).map(({ id, showsDraft }) => [id, showsDraft]));
  expect(list).toEqual({ [old]: true, [fine]: false, [hidden]: false, [never]: false });

  const games = await ref.current.db.select({ projectId: publishedGames.projectId, showsDraft: publicationShowsDraft() }).from(publishedGames);
  expect(games.filter(({ showsDraft }) => showsDraft)).toEqual([{ projectId: old, showsDraft: true }]);
});
