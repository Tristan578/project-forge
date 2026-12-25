// @vitest-environment node
// The scenes of a project in the cloud (#10600), against real Postgres (PGlite).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHarness, seedUser, type SeededUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';

vi.mock('server-only', () => ({}));

const state = vi.hoisted(() => ({ harness: null as unknown as TestHarness, loseAnswer: false }));
vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  getNeonSql: () => state.harness.neonSql,
  queryWithResilience: async (run: () => Promise<unknown>) => {
    const result = await run();
    if (!state.loseAnswer) return result;
    state.loseAnswer = false;
    return run();
  },
}));

import { deleteProject, getProject, updateProject } from '../service';
import { SCENE_STORAGE_LIMITS, type SceneStorageTier } from '../limits';
import {
  exportScenes, getPublishedScene, getSceneToPublish, getSceneVersion, saveProject as saveProjectOf, storeSceneVersion as storeSceneVersionOf, type ProjectSave,
} from '../scenes';

const sql = () => state.harness.neonSql;
const LIMIT = SCENE_STORAGE_LIMITS.pro.bytes;
const saveProject = (user: string, project_: string, save_: ProjectSave, tier: SceneStorageTier = 'pro') => saveProjectOf(user, tier, project_, save_);
const storeSceneVersion = (user: string, project_: string, version: string, data: unknown, tier: SceneStorageTier = 'pro') =>
  storeSceneVersionOf(user, tier, project_, version, data);
const v = (digit: string) => digit.repeat(64);
const scene = (name: string, more: object = {}) => ({ formatVersion: 3, entities: [name], ...more });
let ana: SeededUser;
let ben: SeededUser;
let id: string;

const LIST = [
  { id: 'a', name: 'Menu', isStart: false, version: v('a') },
  { id: 'b', name: 'Level 1', isStart: true, version: v('b') },
  { id: 'c', name: 'Level 2', isStart: false, version: v('c') },
];
const save = (more: Partial<ProjectSave> = {}): ProjectSave => ({
  sceneData: scene('open', { sceneId: 'a', gameUi: '{"screens":[]}' }), openVersion: v('a'), baseRevision: 0, baseUpdatedAt: 0, saveId: 'save-1', scenes: LIST, ...more,
});
const project = async () => (await getProject(ana.id, id))!;
const storedVersions = async () =>
  (await sql()`SELECT version FROM project_scenes WHERE project_id = ${id} ORDER BY version`).map((row) => (row.version as string)[0]);
const age = (version: string) => sql()`UPDATE project_scenes SET stored_at = now() - interval '2 days' WHERE version = ${version}`;

beforeAll(async () => { state.harness = await createTestHarness(); });
afterAll(async () => { await state.harness.close(); });
beforeEach(async () => {
  await state.harness.truncateAll();
  state.loseAnswer = false;
  ana = await seedUser(sql(), { clerkId: 'user_ana' });
  ben = await seedUser(sql(), { clerkId: 'user_ben' });
  id = randomUUID();
  await sql()`INSERT INTO projects (id, user_id, name, scene_data, updated_at) VALUES (${id}, ${ana.id}, 'Game', ${JSON.stringify(scene('old'))}::jsonb, 'epoch')`;
  await storeSceneVersion(ana.id, id, v('b'), scene('one'));
});

describe('saving a project', () => {
  it('stores the open scene and the list together, once every scene is there', async () => {
    expect(await saveProject(ana.id, id, save())).toEqual({ status: 'missing', versions: [v('c')] });
    // Nothing has changed yet.
    expect(await project()).toMatchObject({ sceneData: scene('old'), scenes: null, saveRevision: 0 });

    await storeSceneVersion(ana.id, id, v('c'), scene('two'));
    expect(await saveProject(ana.id, id, save({ name: 'Renamed' }))).toMatchObject({ status: 'saved', saveRevision: 1 });
    expect(await project()).toMatchObject({
      name: 'Renamed', sceneData: { entities: ['open'] }, scenes: { saveId: 'save-1', items: LIST }, saveRevision: 1,
    });
    // The open scene is stored like the others, without the menus.
    expect(await storedVersions()).toEqual(['a', 'b', 'c']);
    expect(await getSceneVersion(ana.id, id, v('a'))).toEqual({ data: scene('open') });
  });

  // PGlite has one connection, so these run one after the other. That proves the check of the base.
  // `scenes.locks.db.test.ts` tests the locks.
  it('lets only one of two saves of the same base through', async () => {
    const scenes = LIST.slice(0, 2);
    const results = await Promise.all(['one', 'two'].map((saveId) => saveProject(ana.id, id, save({ saveId, scenes }))));
    expect(results.map(({ status }) => status).sort()).toEqual(['conflict', 'saved']);
    const conflict = results.find(({ status }) => status === 'conflict');
    const { scenes: list } = await project();
    expect(conflict).toEqual({ status: 'conflict', saveRevision: 1, updatedAt: expect.any(Date), saveId: (list as { saveId: string }).saveId });
  });

  it('reports a save as saved when the database had finished it but the answer got lost', async () => {
    state.loseAnswer = true;
    expect(await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }))).toMatchObject({ status: 'saved', saveRevision: 1 });
    expect((await project()).saveRevision).toBe(1);
  });

  it('keeps the list for an editor that could not load it, unless another scene is open', async () => {
    const { scenes: _, ...withoutList } = save();
    await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }));
    expect(await saveProject(ana.id, id, { ...withoutList, baseRevision: 1, saveId: 'save-2', openVersion: v('e') })).toMatchObject({ status: 'saved' });
    expect((await project()).scenes).toMatchObject({ saveId: 'save-2', openId: 'a', items: [{ ...LIST[0], version: v('e') }, LIST[1]] });
    expect(await saveProject(ana.id, id, { ...withoutList, baseRevision: 2, sceneData: scene('x', { sceneId: 'b' }) })).toEqual({ status: 'list_required' });
  });

  it('removes content that no list names, a day later', async () => {
    await storeSceneVersion(ana.id, id, v('c'), scene('two'));
    await storeSceneVersion(ana.id, id, v('d'), scene('unlisted'));
    await saveProject(ana.id, id, save());
    await Promise.all([age(v('b')), age(v('c'))]);
    await saveProject(ana.id, id, save({ baseRevision: 1, scenes: LIST.slice(0, 2) }));
    // "b" is old and listed, "c" is old and no longer listed, "d" can belong to a save on its way.
    expect(await storedVersions()).toEqual(['a', 'b', 'd']);
  });

  it('keeps old content that is being sent again', async () => {
    await age(v('b'));
    await storeSceneVersion(ana.id, id, v('b'), scene('one'));
    await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 1).map((item) => ({ ...item, isStart: true })) }));
    expect(await storedVersions()).toEqual(['a', 'b']);
  });

  it('knows the project by its id in capitals, too', async () => {
    expect(await storeSceneVersion(ana.id, id.toUpperCase(), v('d'), scene('x'))).toBe('stored');
  });

  it('does nothing for anyone else', async () => {
    expect(await saveProject(ben.id, id, save({ scenes: LIST.slice(0, 2) }))).toEqual({ status: 'not_found' });
    expect(await storeSceneVersion(ben.id, id, v('d'), scene('x'))).toBe('not_found');
    // The same answer for a version that is there, and for a project that is not.
    expect(await storeSceneVersion(ben.id, id, v('b'), scene('one'))).toBe('not_found');
    expect(await storeSceneVersion(ben.id, randomUUID(), v('b'), scene('one'))).toBe('not_found');
    expect(await saveProject(ben.id, id, save())).toEqual({ status: 'not_found' });
    expect(await getSceneVersion(ben.id, id, v('b'))).toBeNull();
    expect(await getSceneVersion(ana.id, id, v('b'))).toEqual({ data: scene('one') });
    expect(await storedVersions()).toEqual(['b']);
  });
});

describe('the open scene', () => {
  const open = (version: string, more: Partial<ProjectSave> = {}) => save({
    openVersion: v(version), scenes: [{ ...LIST[0], version: v(version) }, LIST[1]], ...more,
  });

  it('is stored again with each save, and its last version goes at once', async () => {
    await saveProject(ana.id, id, open('1'));
    await saveProject(ana.id, id, open('2', { baseRevision: 1 }));
    expect(await storedVersions()).toEqual(['2', 'b']);
    // Another one is opened: the first keeps the version that it has.
    await saveProject(ana.id, id, open('2', { baseRevision: 2, sceneData: scene('one', { sceneId: 'b' }), openVersion: v('b') }));
    expect(await storedVersions()).toEqual(['2', 'b']);
    await saveProject(ana.id, id, open('2', { baseRevision: 3, sceneData: scene('new', { sceneId: 'b' }), openVersion: v('3'), scenes: [{ ...LIST[0], version: v('2') }, { ...LIST[1], version: v('3') }] }));
    expect(await storedVersions()).toEqual(['2', '3']);
  });

  it('that a server from before has replaced since is noticed, unless the editor has opened that', async () => {
    await saveProject(ana.id, id, open('1'));
    const before = (await project()).updatedAt;
    // What `updateProject` did before this.
    const at = new Date(before.getTime() + 5000);
    await sql()`UPDATE projects SET scene_data = ${JSON.stringify(scene('old server', { sceneId: 'b' }))}::jsonb, updated_at = ${at.toISOString()} WHERE id = ${id}`;
    const next = open('2', { baseRevision: 1, saveId: 'next', baseUpdatedAt: before.getTime() });
    expect(await saveProject(ana.id, id, next)).toMatchObject({ status: 'conflict', saveRevision: 1, updatedAt: at });
    expect(await saveProject(ana.id, id, { ...next, baseUpdatedAt: at.getTime() })).toMatchObject({ status: 'saved' });
    // The scene that was open before is still there.
    expect(await getSceneVersion(ana.id, id, v('b'))).not.toBeNull();
  });

  it('that a server from before has replaced in a project without a list is noticed, too', async () => {
    // That server does not count its saves.
    await sql()`UPDATE projects SET scene_data = ${JSON.stringify(scene('old server'))}::jsonb, updated_at = '2026-01-01T00:00:00Z' WHERE id = ${id}`;
    expect(await saveProject(ana.id, id, open('1'))).toMatchObject({ status: 'conflict', saveRevision: 0 });
    expect(await saveProject(ana.id, id, open('1', { baseUpdatedAt: Date.parse('2026-01-01T00:00:00Z') }))).toMatchObject({ status: 'saved' });
  });

  it('that the list lacks is added to it by an editor that has no list', async () => {
    await saveProject(ana.id, id, open('1'));
    const added = scene('new', { sceneId: 'n', metadata: { name: 'Level 3' } });
    await sql()`UPDATE projects SET scene_data = ${JSON.stringify(added)}::jsonb WHERE id = ${id}`;
    const { scenes: _, ...withoutList } = save();
    expect(await saveProject(ana.id, id, { ...withoutList, baseRevision: 1, sceneData: added, openVersion: v('9') })).toMatchObject({ status: 'saved' });
    expect((await project()).scenes).toMatchObject({
      openId: 'n', items: [{ ...LIST[0], version: v('1') }, LIST[1], { id: 'n', name: 'Level 3', isStart: false, version: v('9') }],
    });
    expect(await storedVersions()).toEqual(['1', '9', 'b']);
  });

  it('is not taken for replaced after a rename', async () => {
    await saveProject(ana.id, id, open('1'));
    await sql()`UPDATE projects SET updated_at = updated_at`;
    await updateProject(ana.id, id, { name: 'Renamed' });
    expect((await project()).scenes).toMatchObject({ savedAt: (await project()).updatedAt.getTime() });
    expect(await saveProject(ana.id, id, open('2', { baseRevision: 1 }))).toMatchObject({ status: 'saved' });
  });
});

describe('the limits', () => {
  it('count all projects of a free account together, and each project of a paid one', async () => {
    const other = randomUUID();
    await sql()`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${other}, ${ana.id}, 'Other', '{}'::jsonb)`;
    await sql()`INSERT INTO project_scenes (project_id, version, data, byte_size) VALUES (${other}, ${v('1')}, '{}'::jsonb, ${LIMIT - 1500})`;
    // Someone else's do not count.
    const bens = randomUUID();
    await sql()`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${bens}, ${ben.id}, 'Bens', '{}'::jsonb)`;
    expect(await storeSceneVersion(ana.id, id, v('2'), scene('x'), 'starter')).toBe('storage_full');
    expect(await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }), 'starter')).toEqual({ status: 'storage_full' });
    expect((await project()).saveRevision).toBe(0);
    expect(await storeSceneVersion(ben.id, bens, v('2'), scene('x'), 'starter')).toBe('stored');
    expect(await storeSceneVersion(ana.id, id, v('2'), scene('x'), 'hobbyist')).toBe('stored');
  });

  it('let someone over the limit save what does not add to it', async () => {
    await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }));
    await sql()`INSERT INTO project_scenes (project_id, version, data, byte_size) VALUES (${id}, ${v('1')}, '{}'::jsonb, ${LIMIT})`;
    const smaller = { baseRevision: 1, openVersion: v('2'), scenes: [{ ...LIST[0], version: v('2') }, LIST[1]] };
    expect(await saveProject(ana.id, id, save({ ...smaller, sceneData: scene('y'.repeat(5000), { sceneId: 'a' }) }))).toEqual({ status: 'storage_full' });
    expect(await saveProject(ana.id, id, save(smaller))).toMatchObject({ status: 'saved' });
  });

  const MB = 1_000_000;
  const sized = (version: string, bytes: number) => sql()`
    INSERT INTO project_scenes (project_id, version, data, byte_size) VALUES (${id}, ${version}, '{}'::jsonb, ${bytes})`;

  // An editor that could not load the list leaves it out, and the stored one stays (#10719).
  it.each([
    ['with the list', true, true, 'storage_full'],
    ['without the list', false, true, 'storage_full'],
    ['with the list', true, false, 'saved'],
    ['without the list', false, false, 'saved'],
  ])('do not count the last content of the open scene as freed %s (%s) while another scene has the same (%s)', async (_name, sendsList, isShared, status) => {
    const list = [LIST[0], { ...LIST[1], version: isShared ? v('a') : v('b') }];
    expect(await saveProject(ana.id, id, save({ scenes: list }))).toMatchObject({ status: 'saved' });
    // "a" and "b" take 1,000 each, so there is no room for another one.
    await sized(v('1'), LIMIT - 2000);
    const next = { baseRevision: 1, openVersion: v('2'), scenes: sendsList ? [{ ...list[0], version: v('2') }, list[1]] : undefined };
    expect((await saveProject(ana.id, id, save(next))).status).toBe(status);
    const [{ used }] = await sql()`SELECT sum(GREATEST(byte_size, 1000)) AS used FROM project_scenes WHERE project_id = ${id}`;
    expect(Number(used)).toBeLessThanOrEqual(LIMIT);
  });

  it('refuse content when the project is full, also what no list names', async () => {
    await sized(v('1'), LIMIT - 1500);
    expect(await storeSceneVersion(ana.id, id, v('2'), scene('more'))).toBe('storage_full');
    // What is there can still be sent again.
    expect(await storeSceneVersion(ana.id, id, v('b'), scene('one'))).toBe('stored');
    expect(await storedVersions()).toEqual(['1', 'b']);
  });

  it('count a tiny content as more than it is', async () => {
    await sized(v('1'), LIMIT - 1999);
    expect(await storeSceneVersion(ana.id, id, v('2'), {})).toBe('storage_full');
  });

  it('make room by removing what no list has named for an hour', async () => {
    await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }));
    await sized(v('1'), 60 * MB);
    await sized(v('2'), 39 * MB);
    await sql()`UPDATE project_scenes SET stored_at = now() - interval '2 hours' WHERE version IN (${v('1')}, ${v('b')})`;
    await storeSceneVersion(ana.id, id, v('3'), scene('fits'));
    expect(await storedVersions()).toEqual(['1', '2', '3', 'a', 'b']);
    expect(await storeSceneVersion(ana.id, id, v('4'), scene('y'.repeat(MB)))).toBe('stored');
    expect(await storedVersions()).toEqual(['2', '3', '4', 'a', 'b']);
  });

  it('count a content in the list as often as it is listed', async () => {
    await sized(v('1'), 20 * MB);
    const listed = (times: number) => save({
      scenes: [{ ...LIST[0], isStart: true }, ...Array.from({ length: times }, (_, index) => ({ id: `x${index}`, name: 'X', isStart: false, version: v('1') }))],
    });
    expect(await saveProject(ana.id, id, listed(3))).toEqual({ status: 'too_big' });
    expect((await project()).saveRevision).toBe(0);
    expect(await saveProject(ana.id, id, listed(2))).toMatchObject({ status: 'saved' });
  });
});

describe('an editor from before', () => {
  it('can save a project that has no list, and today\'s editor notices', async () => {
    expect(await updateProject(ana.id, id, { sceneData: scene('older') })).toMatchObject({ sceneData: scene('older') });
    expect(await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }))).toMatchObject({ status: 'conflict', saveRevision: 1, saveId: null });
  });

  it('cannot replace a project that has one, but can still rename it', async () => {
    await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }));
    expect(await updateProject(ana.id, id, { sceneData: scene('older') })).toBeNull();
    expect(await updateProject(ana.id, id, { name: 'New name' })).toMatchObject({ name: 'New name', saveRevision: 1, sceneData: { entities: ['open'] } });
  });
});

describe('what is made from a project', () => {
  it('publishes the start scene, or the one asked for, with the menus and conversations of the project', async () => {
    const published = async (sceneId?: string) => getSceneToPublish(await project(), sceneId);
    expect(await published()).toEqual({ sceneData: scene('old') });
    expect(await published('a')).toEqual({ problem: 'not_saved' });
    await saveProject(ana.id, id, save({ scenes: [...LIST.slice(0, 2), { id: 'e', name: 'Empty', isStart: false, version: null }] }));
    expect(await published()).toEqual({ sceneData: scene('one', { sceneId: 'b', gameUi: '{"screens":[]}' }) });
    expect(await published('a')).toMatchObject({ sceneData: { sceneId: 'a', entities: ['open'] } });
    expect(await published('e')).toEqual({ problem: 'empty' });
    expect(await published('z')).toEqual({ problem: 'not_saved' });
  });

  it('knows which scene people play now', async () => {
    expect(await getPublishedScene(id)).toBeNull();
    await sql()`INSERT INTO published_games (user_id, project_id, slug, title, status, published_scene_data)
      VALUES (${ana.id}, ${id}, 'game', 'Game', 'published', '{"sceneId":"b","metadata":{"name":"Level"}}'::jsonb)`;
    expect(await getPublishedScene(id)).toEqual({ id: 'b', name: 'Level' });
  });

  it('puts all scenes into the export of a person\'s data', async () => {
    await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }));
    expect([...await exportScenes(ana.id)]).toEqual([[id, {
      sceneData: save().sceneData,
      scenes: [{ ...LIST[0], open: true }, { ...LIST[1], open: false }],
      contents: { [v('a')]: scene('open'), [v('b')]: scene('one') },
    }]]);
    expect([...await exportScenes(ben.id)]).toEqual([]);
  });

  it('puts a content that many scenes have into the export once', async () => {
    await storeSceneVersion(ana.id, id, v('c'), scene('x'.repeat(200_000)));
    // Stored, and in no list yet.
    await storeSceneVersion(ana.id, id, v('d'), scene('unlisted'));
    const copies = Array.from({ length: 199 }, (_, index) => ({ id: `copy${index}`, name: 'Copy', isStart: false, version: v('c') }));
    await saveProject(ana.id, id, save({ scenes: [{ ...LIST[0], isStart: true }, ...copies] }));
    const exported = (await exportScenes(ana.id)).get(id)!;
    expect(exported.scenes).toHaveLength(200);
    expect(Object.keys(exported.contents).sort()).toEqual([v('a'), v('b'), v('c'), v('d')]);
    expect(JSON.stringify(exported).length).toBeLessThan(300_000);
  });

  it('says where to download them when they do not fit into a response', async () => {
    await storeSceneVersion(ana.id, id, v('c'), scene('x'.repeat(3_600_000)));
    await saveProject(ana.id, id, save());
    const exported = (await exportScenes(ana.id)).get(id);
    expect(exported?.sceneData).toEqual({ download: `/api/projects/${id}` });
    expect(exported?.contents[v('c')]).toEqual({ download: `/api/projects/${id}/scenes/${v('c')}` });
    expect(JSON.stringify(exported).length).toBeLessThan(2000);
  });

  it('deletes the scenes with the project', async () => {
    await deleteProject(ana.id, id);
    expect(await storedVersions()).toEqual([]);
  });
});
