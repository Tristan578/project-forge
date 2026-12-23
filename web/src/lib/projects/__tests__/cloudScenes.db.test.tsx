// @vitest-environment jsdom
/**
 * Every scene of a project in the cloud (#10600): the editor's stores, toolbar and Scene
 * Browser against the real routes and a real Postgres (PGlite). Only the engine, the sign-in
 * and the network between them are replaced. A browser is a localStorage; "another computer"
 * is an empty one.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { createTestHarness, seedUser, type SeededUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';

vi.mock('server-only', () => ({}));
const state = vi.hoisted(() => ({ harness: null as unknown as TestHarness, userId: '' }));
vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  getNeonSql: () => state.harness.neonSql,
  queryWithResilience: (run: () => Promise<unknown>) => run(),
}));
vi.mock('@/lib/auth/api-auth', () => ({
  authenticateRequest: async () => ({ ok: true, ctx: { clerkId: 'clerk', user: { id: state.userId, tier: 'pro' } } }),
}));
vi.mock('@/lib/rateLimit', async (original) => ({
  ...(await original<typeof import('@/lib/rateLimit')>()),
  rateLimit: async () => ({ allowed: true, remaining: 1, resetAt: 0 }),
}));
vi.mock('@/lib/toast', async (original) => ({
  ...(await original<typeof import('@/lib/toast')>()),
  showPersistentError: vi.fn(), showPersistentInfo: vi.fn(), showError: vi.fn(), dismissToast: vi.fn(),
}));

import { GET, PUT } from '@/app/api/projects/[id]/route';
import { GET as GET_SCENE, PUT as PUT_SCENE } from '@/app/api/projects/[id]/scenes/[version]/route';
import { SceneBrowser } from '@/components/editor/SceneBrowser';
import { SceneToolbar } from '@/components/editor/SceneToolbar';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import { loadProjectScenes, saveProjectScenes, type ProjectScenes, type SceneFileData } from '@/lib/scenes/sceneManager';
import { keepScenesHere } from '@/lib/scenes/scenesOnlyHere';
import { offeredSets } from '@/lib/scenes/projectSet';
import { showPersistentError, showPersistentInfo } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { useScenesOnlyHereStore } from '@/stores/scenesOnlyHereStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { loadCloudScenes, openCloudScenes, type CloudProject } from '../cloudScenes';
import { MAX_SAVE_BYTES } from '../sceneList';

const editor = () => useEditorStore.getState();
const sql = () => state.harness.neonSql;
let id: string;
let user: SeededUser;

// ---- The network ----
type Fault = (url: string, method: string) => 'lost' | 'offline' | 'fail' | 'slow' | undefined;
let fault: Fault | undefined;
let held: Promise<void> | undefined;
let requests: string[] = [];
const route = async (url: string, init: RequestInit = {}): Promise<Response> => {
  const method = init.method ?? 'GET';
  requests.push(`${method} ${url.replace(id, ':id').replace(/[0-9a-f]{64}/, ':version')}`);
  const problem = fault?.(url, method);
  if (problem === 'offline') throw new TypeError('Failed to fetch');
  if (problem === 'fail') return new Response('{}', { status: 500 });
  if (problem === 'slow') await held;
  const [, , , projectId, , version] = url.split('/');
  const request = new NextRequest(`http://localhost${url}`, { method, ...(init.body ? { body: init.body as string } : {}) });
  const answer = version === undefined
    ? await (method === 'PUT' ? PUT : GET)(request, { params: Promise.resolve({ id: projectId }) })
    : await (method === 'PUT' ? PUT_SCENE : GET_SCENE)(request, { params: Promise.resolve({ id: projectId, version }) });
  if (problem === 'lost') throw new TypeError('Failed to fetch');
  return answer as Response;
};

// ---- The engine ----
let engine: Record<string, unknown>;
const handle = (name: string, data: Record<string, unknown>) => handleTransformEvent(name, data, vi.fn(), vi.fn() as never);
function attachEngine() {
  setSceneDispatcher((command, payload) => {
    if (command === 'export_scene') {
      const { requestId } = payload as { requestId?: string };
      const json = JSON.stringify(engine);
      queueMicrotask(() => handle('SCENE_EXPORTED', { json, name: 'Scene', ...(requestId ? { requestId } : {}) }));
    }
    if (command === 'load_scene' || command === 'new_scene') {
      const { gameUi: _ui, dialogue: _dialogue, sceneId: _id, ...scene } = (command === 'new_scene'
        ? sceneFixture('New') : JSON.parse((payload as { json: string }).json)) as Record<string, unknown>;
      engine = { ...scene, gameUi: null };
      queueMicrotask(() => handle('SCENE_LOADED', { name: 'Scene' }));
    }
    return { success: true };
  });
}

// ---- The author ----
/** A scene that can be told from others by the name of its one entity. */
const level = (mark: string, name = 'Scene') => {
  const scene = sceneFixture(name) as unknown as Record<string, unknown>;
  return {
    ...scene,
    entities: [{
      entityId: 'cube', entityType: 'cube', name: mark, visible: true, parentId: null,
      transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    }],
  } as unknown as SceneFileData;
};
const markOf = (scene: unknown) => (scene as { entities?: Array<{ name: string }> } | null)?.entities?.[0]?.name;
const edit = (mark: string) => { engine = { ...engine, entities: level(mark).entities }; };
const list = () => loadProjectScenes(id);
const marks = () => Object.fromEntries(list().scenes.map(({ name, data }) => [name, markOf(data)]));
const here = () => useScenesOnlyHereStore.getState().scenes.map(({ name, data }) => `${name}: ${markOf(data)}`);
const idOf = (name: string) => list().scenes.find((entry) => entry.name === name)!.id;
const told = () => vi.mocked(showPersistentInfo).mock.calls.map(([message]) => message).join('\n');
const failed = () => vi.mocked(showPersistentError).mock.calls.map(([message]) => message).join('\n');
const goTo = (name: string) => act(async () => { await editor().switchScene(idOf(name)); });

async function open() {
  cleanup();
  useEditorStore.setState({ projectId: null });
  const project = await (await fetch(`/api/projects/${id}`)).json() as CloudProject;
  const loaded = await loadCloudScenes(id, project);
  editor().setProjectId(id);
  editor().loadScene(JSON.stringify(project.sceneData), { projectSet: 'own' });
  openCloudScenes(loaded, editor().setScenes);
  await Promise.resolve();
  editor().setCloudSaveStatus('idle');
  render(<SceneToolbar />);
}
async function save(expected: 'saved' | 'error' = 'saved') {
  editor().setCloudSaveStatus('idle');
  fireEvent.keyDown(window, { key: 's', ctrlKey: true });
  await waitFor(() => expect(editor().cloudSaveStatus).toBe(expected), { timeout: 5000 });
}
/** Two scenes, saved. "Main" is open. */
async function saveTwoLevels() {
  await open();
  edit('main 1');
  act(() => editor().createNewScene('Level 2'));
  await goTo('Level 2');
  edit('level 1');
  await goTo('Main');
  await save();
}

type Browser = Record<string, string>;
const leave = (): Browser => {
  const browser = { ...localStorage } as Browser;
  localStorage.clear();
  return browser;
};
const comeBack = (browser: Browser) => {
  localStorage.clear();
  for (const [key, value] of Object.entries(browser)) localStorage.setItem(key, value);
};
const cloud = async () => (await sql()`SELECT scene_data, scenes, save_revision FROM projects WHERE id = ${id}`)[0] as
  { scene_data: SceneFileData; scenes: { items: Array<{ name: string; isStart: boolean; version: string | null }> } | null; save_revision: number };
const cloudMarks = async () => {
  const { scene_data: open_, scenes } = await cloud();
  const rows = await sql()`SELECT version, data FROM project_scenes WHERE project_id = ${id}`;
  return Object.fromEntries((scenes?.items ?? []).map(({ name, version }) =>
    [name, markOf(version === null ? open_ : rows.find((row) => row.version === version)?.data)]));
};

beforeAll(async () => { state.harness = await createTestHarness(); });
afterAll(async () => { await state.harness.close(); });
beforeEach(async () => {
  localStorage.clear();
  vi.clearAllMocks();
  fault = undefined;
  requests = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => route(url, init));
  await state.harness.truncateAll();
  user = await seedUser(sql(), { clerkId: 'clerk' });
  state.userId = user.id;
  id = randomUUID();
  await sql()`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${id}, ${user.id}, 'Game', ${JSON.stringify(sceneFixture('Main'))}::jsonb)`;
  engine = {};
  attachEngine();
});
afterEach(() => {
  cleanup();
  setSceneDispatcher(null as never);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('another computer', () => {
  it('has all scenes, with their order, names and start scene, and the open one', async () => {
    await saveTwoLevels();
    act(() => editor().createNewScene('Level 3'));
    await act(async () => { saveProjectScenes({ ...list(), scenes: list().scenes.map((s) => ({ ...s, isStartScene: s.name === 'Level 2' })) }, id); });
    await goTo('Level 2');
    await save();

    leave();
    await open();
    expect(list().scenes.map(({ name, isStartScene }) => [name, isStartScene])).toEqual([['Main', false], ['Level 2', true], ['Level 3', false]]);
    expect(marks()).toMatchObject({ Main: 'main 1', 'Level 2': 'level 1' });
    expect(editor().activeSceneId).toBe(idOf('Level 2'));
    expect(markOf(engine)).toBe('level 1');
    await goTo('Main');
    expect(markOf(engine)).toBe('main 1');
    expect(here()).toEqual([]);
  });

  it('does not open the project when a scene cannot be loaded', async () => {
    await saveTwoLevels();
    leave();
    fault = (url, method) => (method === 'GET' && url.includes('/scenes/') ? 'fail' : undefined);
    await expect(open()).rejects.toThrow('could not be loaded');
    expect(localStorage.length).toBe(0);
  });
});

describe('a save', () => {
  it('of a project from before sends all scenes once, and says so', async () => {
    const before: ProjectScenes = {
      version: '1.0', activeSceneId: 'a',
      scenes: ['Main', 'Cave', 'Tower'].map((name, index) => ({
        id: 'abc'[index], name, isStartScene: index === 0, data: level(`${name} old`, name), createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z',
      })),
    };
    await sql()`UPDATE projects SET scene_data = ${JSON.stringify(level('newer', 'Main'))}::jsonb WHERE id = ${id}`;
    localStorage.setItem(`forge-project-scenes:v2:project:${id}`, JSON.stringify(before));
    await open();
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'newer', Cave: 'Cave old', Tower: 'Tower old' });
    expect(told()).toContain('All 3 scenes of this project are now in the cloud');
    vi.mocked(showPersistentInfo).mockClear();
    await save();
    expect(told()).toBe('');
  });

  it('of an older project offers what was edited here after its last save', async () => {
    const entry = { id: 'a', name: 'Main', isStartScene: true, data: level('later', 'Main'), createdAt: '2020-01-01T00:00:00Z' };
    const store = (updatedAt: string) => localStorage.setItem(`forge-project-scenes:v2:project:${id}`,
      JSON.stringify({ version: '1.0', activeSceneId: 'a', scenes: [{ ...entry, updatedAt }] }));
    store('2020-01-01T00:00:00Z');
    await open();
    expect(here()).toEqual([]);
    leave();
    store(new Date(Date.now() + 60_000).toISOString());
    await open();
    expect(here()).toEqual(['Main: later']);
  });

  it('waits for the one before it', async () => {
    await saveTwoLevels();
    const send = async (mark: string) => {
      edit(mark);
      fireEvent.keyDown(window, { key: 's', ctrlKey: true });
      await Promise.resolve();
      await Promise.resolve();
    };
    let first = true;
    let release = () => {};
    held = new Promise((resolve) => { release = resolve; });
    fault = () => {
      const answer = first ? 'slow' : undefined;
      first = false;
      return answer;
    };
    const before = requests.length;
    await send('main 2');
    await send('main 3');
    // The first is still on its way. If the second did not wait, it would have arrived by now.
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before));
    expect(await cloudMarks()).toMatchObject({ Main: 'main 1' });
    release();
    await waitFor(async () => expect((await cloud()).save_revision).toBe(3), { timeout: 5000 });
    expect(await cloudMarks()).toMatchObject({ Main: 'main 3' });
    await waitFor(() => expect(editor().cloudSaveStatus).toBe('saved'));
  });

  it('sends only the scenes that changed', async () => {
    await saveTwoLevels();
    requests = [];
    edit('main 2');
    await save();
    expect(requests).toEqual(['PUT /api/projects/:id']);
    await goTo('Level 2');
    await save();
    expect(requests.slice(1)).toEqual(['PUT /api/projects/:id/scenes/:version', 'PUT /api/projects/:id']);
    expect(await cloudMarks()).toEqual({ Main: 'main 2', 'Level 2': 'level 1' });
  });

  it('that fails partway leaves the project as it was, says so, and works the next time', async () => {
    await saveTwoLevels();
    const before = await cloud();
    edit('main 2');
    await goTo('Level 2');
    edit('level 2');
    for (const part of ['/scenes/', id]) {
      vi.mocked(showPersistentError).mockClear();
      fault = (url, method) => (method === 'PUT' && url.includes(part) ? 'fail' : undefined);
      await save('error');
      expect(failed()).toContain('Your project was not saved to the cloud. What was saved before is unchanged.');
      expect(editor().sceneModified).toBe(true);
      expect(await cloud()).toEqual(before);
    }
    fault = undefined;
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 2', 'Level 2': 'level 2' });
  });

  it('names the scene that is too big', async () => {
    await saveTwoLevels();
    saveProjectScenes({ ...list(), scenes: list().scenes.map((s) => (s.name === 'Level 2' ? { ...s, data: level('x'.repeat(MAX_SAVE_BYTES)) } : s)) }, id);
    await save('error');
    expect(failed()).toContain('The scene "Level 2" is too big');
  });

  it('whose answer got lost is not taken for someone else\'s', async () => {
    await saveTwoLevels();
    edit('main 2');
    fault = (_url, method) => (method === 'PUT' ? 'lost' : undefined);
    await save('error');
    expect((await cloud()).save_revision).toBe(2);
    fault = undefined;
    edit('main 3');
    await save();
    expect(screen.queryByRole('dialog', { name: 'There is a newer version of this project' })).toBeNull();
    expect(await cloudMarks()).toMatchObject({ Main: 'main 3' });
  });

  it('sends a scene again that the cloud has cleaned up', async () => {
    await saveTwoLevels();
    await sql()`DELETE FROM project_scenes`;
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'level 1' });
  });
});

describe('two computers', () => {
  const question = () => screen.findByRole('dialog', { name: 'There is a newer version of this project' });
  /** This browser has "mine", and the other one has saved "theirs" since. */
  async function conflict() {
    await saveTwoLevels();
    const mine = leave();
    await open();
    edit('theirs');
    act(() => editor().createNewScene('Their level'));
    await save();
    leave();
    comeBack(mine);
    // As the tab was before the other one saved.
    const { save_revision: revision } = await cloud();
    fault = undefined;
    const answer = await (await fetch(`/api/projects/${id}`)).json() as CloudProject;
    const loaded = await loadCloudScenes(id, { ...answer, saveRevision: revision - 1, scenes: { ...(answer.scenes as object), items: list().scenes.map(({ id: sceneId, name, isStartScene }) => ({ id: sceneId, name, isStart: isStartScene, version: null })) } });
    openCloudScenes(loaded, editor().setScenes);
    useUIBuilderStore.getState().createScreen('My menu', 'blank');
    edit('mine');
    vi.clearAllMocks();
    await save('error');
  }

  it('are asked, and nothing is replaced', async () => {
    await conflict();
    const dialog = await question();
    expect(await cloudMarks()).toMatchObject({ Main: 'theirs' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(editor().sceneModified).toBe(true);
    // It is asked again, not saved the second time.
    await save('error');
    await question();
    expect(await cloudMarks()).toMatchObject({ Main: 'theirs' });
  });

  it('can replace the newer version', async () => {
    await conflict();
    fireEvent.click(within(await question()).getByRole('button', { name: 'Replace it with mine' }));
    await waitFor(async () => expect(await cloudMarks()).toEqual({ Main: 'mine', 'Level 2': 'level 1' }));
  });

  it('can open the newer version, and find their own in the browser', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    await conflict();
    fireEvent.click(within(await question()).getByRole('button', { name: 'Open the newer version' }));
    expect(reload).toHaveBeenCalledOnce();
    await open();
    expect(marks()).toMatchObject({ Main: 'theirs', 'Level 2': 'level 1' });
    expect(list().scenes.map(({ name }) => name)).toEqual(['Main', 'Level 2', 'Their level']);
    expect(here()).toEqual(['Main: mine']);
    expect(told()).toContain('other versions of scenes than the cloud: "Main"');
    expect(offeredSets()).toMatchObject([{ names: ['My menu'] }]);
  });

  it('keep a scene that only an old browser has, without a note about the cloud, as an offer', async () => {
    await saveTwoLevels();
    const old = leave();
    delete old[`forge-project-scenes-cloud:v1:project:${id}`];
    await open();
    edit('newer');
    await save();
    leave();
    comeBack(old);
    await open();
    expect(marks()).toEqual({ Main: 'newer', 'Level 2': 'level 1' });
    expect(here()).toEqual(['Main: main 1']);
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'newer', 'Level 2': 'level 1' });
  });

  it('see deletions, and are not offered what they have not changed', async () => {
    await saveTwoLevels();
    const first = leave();
    await open();
    act(() => editor().deleteScene(idOf('Level 2')));
    await save();
    leave();
    comeBack(first);
    await open();
    expect(marks()).toEqual({ Main: 'main 1' });
    expect(here()).toEqual([]);
  });
});

describe('this browser', () => {
  it('goes on with scenes that were edited and not saved', async () => {
    await saveTwoLevels();
    await goTo('Level 2');
    edit('level 2');
    await goTo('Main');
    await open();
    expect(marks()).toEqual({ Main: 'main 1', 'Level 2': 'level 2' });
    expect(here()).toEqual([]);
  });

  it('offers a later version of the open scene, which the cloud\'s would replace', async () => {
    await saveTwoLevels();
    edit('main 2');
    await goTo('Level 2');
    await open();
    expect(marks()).toMatchObject({ Main: 'main 1' });
    expect(here()).toEqual(['Main: main 2']);
    // Once.
    await open();
    expect(here()).toEqual(['Main: main 2']);
  });

  it('adds an offered scene, or deletes it after a question', async () => {
    await saveTwoLevels();
    edit('main 2');
    await goTo('Level 2');
    await open();
    render(<SceneBrowser isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add as a scene: Main' }));
    expect(screen.getByText(/Added as "Main \(from this browser\)"/)).toBeTruthy();
    expect(marks()).toMatchObject({ Main: 'main 1', 'Main (from this browser)': 'main 2' });
    expect(here()).toEqual([]);

    await goTo('Level 2');
    await goTo('Main');
    edit('main 3');
    await goTo('Level 2');
    await open();
    render(<SceneBrowser isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete: Main' }));
    expect(here()).toEqual(['Main: main 3']);
    fireEvent.click(screen.getByRole('button', { name: 'Delete for good: Main' }));
    expect(here()).toEqual([]);
    expect(marks()).toMatchObject({ Main: 'main 1' });
  });

  it('without room for all scenes keeps the ones in the cloud', async () => {
    await saveTwoLevels();
    leave();
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function store(this: Storage, key, value) {
      if (value.includes('level 1')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    await open();
    expect(failed()).toContain('The others are safe in the cloud');
    edit('main 2');
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 2', 'Level 2': 'level 1' });
  });

  it('keeps the same version of a scene only once', () => {
    const entry = { id: 'a', name: 'Main', isStartScene: true, data: level('mine'), createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z' };
    keepScenesHere(id, [entry]);
    keepScenesHere(id, [entry, { ...entry, data: level('another') }]);
    expect(here()).toEqual(['Main: mine', 'Main: another']);
  });

  it('replaces a damaged list, and keeps a copy of it', async () => {
    await saveTwoLevels();
    const key = `forge-project-scenes:v2:project:${id}`;
    localStorage.setItem(key, '{damaged');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    expect(marks()).toEqual({ Main: 'main 1', 'Level 2': 'level 1' });
    expect(localStorage.getItem(`${key}:damaged`)).toBe('{damaged');
  });
});
