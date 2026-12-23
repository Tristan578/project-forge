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
import { SCENE_LIMITS } from '../limits';
import { exportScenes, getPublishedScene, getSceneToPublish, getSceneVersion, saveProject, storeSceneVersion, type ProjectSave } from '../scenes';

const sql = () => state.harness.neonSql;
const v = (digit: string) => digit.repeat(64);
const scene = (name: string, more: object = {}) => ({ formatVersion: 3, entities: [name], ...more });
let ana: SeededUser;
let ben: SeededUser;
let id: string;

const LIST = [
  { id: 'a', name: 'Menu', isStart: false, version: null },
  { id: 'b', name: 'Level 1', isStart: true, version: v('b') },
  { id: 'c', name: 'Level 2', isStart: false, version: v('c') },
];
const save = (more: Partial<ProjectSave> = {}): ProjectSave => ({
  sceneData: scene('open', { sceneId: 'a', gameUi: '{"screens":[]}' }), baseRevision: 0, saveId: 'save-1', scenes: LIST, ...more,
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
  await sql()`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${id}, ${ana.id}, 'Game', ${JSON.stringify(scene('old'))}::jsonb)`;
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
    expect(await storedVersions()).toEqual(['b', 'c']);
  });

  it('lets only one of two saves of the same base through', async () => {
    const scenes = LIST.slice(0, 2);
    const results = await Promise.all(['one', 'two'].map((saveId) => saveProject(ana.id, id, save({ saveId, scenes }))));
    expect(results.map(({ status }) => status).sort()).toEqual(['conflict', 'saved']);
    const conflict = results.find(({ status }) => status === 'conflict');
    const { scenes: list } = await project();
    expect(conflict).toEqual({ status: 'conflict', saveRevision: 1, saveId: (list as { saveId: string }).saveId });
  });

  it('reports a save as saved when the database had finished it but the answer got lost', async () => {
    state.loseAnswer = true;
    expect(await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }))).toMatchObject({ status: 'saved', saveRevision: 1 });
    expect((await project()).saveRevision).toBe(1);
  });

  it('keeps the list for an editor that could not load it, unless another scene is open', async () => {
    const { scenes: _, ...withoutList } = save();
    await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }));
    expect(await saveProject(ana.id, id, { ...withoutList, baseRevision: 1, saveId: 'save-2' })).toMatchObject({ status: 'saved' });
    expect((await project()).scenes).toEqual({ saveId: 'save-2', items: LIST.slice(0, 2) });
    expect(await saveProject(ana.id, id, { ...withoutList, baseRevision: 2, sceneData: scene('x', { sceneId: 'b' }) })).toEqual({ status: 'list_required' });
  });

  it('removes content that no list names, a day later', async () => {
    await storeSceneVersion(ana.id, id, v('c'), scene('two'));
    await storeSceneVersion(ana.id, id, v('d'), scene('unlisted'));
    await saveProject(ana.id, id, save());
    await Promise.all([age(v('b')), age(v('c'))]);
    await saveProject(ana.id, id, save({ baseRevision: 1, scenes: LIST.slice(0, 2) }));
    // "b" is old and listed, "c" is old and no longer listed, "d" can belong to a save on its way.
    expect(await storedVersions()).toEqual(['b', 'd']);
  });

  it('keeps old content that is being sent again', async () => {
    await age(v('b'));
    await storeSceneVersion(ana.id, id, v('b'), scene('one'));
    await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 1).map((item) => ({ ...item, isStart: true })) }));
    expect(await storedVersions()).toEqual(['b']);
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

describe('the limits', () => {
  const MB = 1_000_000;
  const sized = (version: string, bytes: number) => sql()`
    INSERT INTO project_scenes (project_id, version, data, byte_size) VALUES (${id}, ${version}, '{}'::jsonb, ${bytes})`;

  it('refuse content when the project is full, also what no list names', async () => {
    await sized(v('1'), SCENE_LIMITS.bytesStored - 1500);
    expect(await storeSceneVersion(ana.id, id, v('2'), scene('more'))).toBe('project_full');
    // What is there can still be sent again.
    expect(await storeSceneVersion(ana.id, id, v('b'), scene('one'))).toBe('stored');
    expect(await storedVersions()).toEqual(['1', 'b']);
  });

  it('count a tiny content as more than it is', async () => {
    await sized(v('1'), SCENE_LIMITS.bytesStored - 1999);
    expect(await storeSceneVersion(ana.id, id, v('2'), {})).toBe('project_full');
  });

  it('make room by removing what no list has named for an hour', async () => {
    await saveProject(ana.id, id, save({ scenes: LIST.slice(0, 2) }));
    await sized(v('1'), 60 * MB);
    await sized(v('2'), 39 * MB);
    await sql()`UPDATE project_scenes SET stored_at = now() - interval '2 hours' WHERE version IN (${v('1')}, ${v('b')})`;
    await storeSceneVersion(ana.id, id, v('3'), scene('fits'));
    expect(await storedVersions()).toEqual(['1', '2', '3', 'b']);
    expect(await storeSceneVersion(ana.id, id, v('4'), scene('y'.repeat(MB)))).toBe('stored');
    expect(await storedVersions()).toEqual(['2', '3', '4', 'b']);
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
      contents: { [v('b')]: scene('one') },
    }]]);
    expect([...await exportScenes(ben.id)]).toEqual([]);
  });

  it('puts a content that many scenes have into the export once', async () => {
    await storeSceneVersion(ana.id, id, v('c'), scene('x'.repeat(200_000)));
    const copies = Array.from({ length: 199 }, (_, index) => ({ id: `copy${index}`, name: 'Copy', isStart: false, version: v('c') }));
    await saveProject(ana.id, id, save({ scenes: [{ ...LIST[0], isStart: true }, ...copies] }));
    const exported = (await exportScenes(ana.id)).get(id)!;
    expect(exported.scenes).toHaveLength(200);
    expect(Object.keys(exported.contents)).toEqual([v('c')]);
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
