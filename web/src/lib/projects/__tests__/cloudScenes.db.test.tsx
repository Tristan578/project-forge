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
vi.mock('@/lib/sceneFile', async (original) => ({ ...(await original<typeof import('@/lib/sceneFile')>()), downloadSceneFile: vi.fn() }));
vi.mock('@/lib/toast', async (original) => ({
  ...(await original<typeof import('@/lib/toast')>()),
  showPersistentError: vi.fn(), showPersistentInfo: vi.fn(), showError: vi.fn(), dismissToast: vi.fn(),
}));

const idb = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/storage/indexedDBFallback', () => ({
  saveToIndexedDB: vi.fn(async (key: string, value: string) => { idb.set(key, value); return true; }),
  loadFromIndexedDB: vi.fn(async (key: string) => idb.get(key) ?? null),
  deleteFromIndexedDB: vi.fn(async (key: string) => { idb.delete(key); }),
}));

import { GET, PUT } from '@/app/api/projects/[id]/route';
import { GET as LIST_GAMES } from '@/app/api/publish/list/route';
import { POST as PUBLISH } from '@/app/api/publish/route';
import { GET as GET_SCENE, PUT as PUT_SCENE } from '@/app/api/projects/[id]/scenes/[version]/route';
import { AutoSaveRecovery } from '@/components/editor/AutoSaveRecovery';
import { EarlierSetsOffer } from '@/components/editor/EarlierSetsOffer';
import { SceneBrowser } from '@/components/editor/SceneBrowser';
import { formatSavedAt } from '@/components/editor/SaveStatus';
import * as sceneFile from '@/lib/sceneFile';
import { SceneToolbar } from '@/components/editor/SceneToolbar';
import { UnsavedWorkGuard } from '@/components/editor/UnsavedWorkGuard';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import { loadProjectScenes, saveProjectScenes, type ProjectScenes, type SceneFileData } from '@/lib/scenes/sceneManager';
import { keepScenesHere } from '@/lib/scenes/scenesOnlyHere';
import { offeredSets } from '@/lib/scenes/projectSet';
import { downloadSceneFile } from '@/lib/sceneFile';
import { showError, showPersistentError, showPersistentInfo } from '@/lib/toast';
import { publishProject } from '@/lib/publishing/publishProject';
import { useEditorStore } from '@/stores/editorStore';
import { useSaveConflictStore } from '@/stores/saveConflictStore';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { COMMIT_EDITS_EVENT } from '@/lib/workspace/pendingEdits';
import { setCommandDispatcher } from '@/stores/editorStore';
import { useScenesOnlyHereStore } from '@/stores/scenesOnlyHereStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import * as autoSave from '@/lib/storage/autoSave';
import { splitProjectSet } from '@/lib/scenes/sceneSetKeys';
import type { ProjectSceneList } from '../sceneList';
import { sceneVersion } from '../sceneVersion';
import { loadCloudScenes, openCloudScenes, type CloudProject } from '../cloudScenes';
import { SCENE_LIMITS, SCENE_STORAGE_LIMITS } from '../limits';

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
  if (url.startsWith('/api/publish')) return (method === 'POST' ? await PUBLISH(request) : await LIST_GAMES()) as Response;
  const answer = version === undefined
    ? await (method === 'PUT' ? PUT : GET)(request, { params: Promise.resolve({ id: projectId }) })
    : await (method === 'PUT' ? PUT_SCENE : GET_SCENE)(request, { params: Promise.resolve({ id: projectId, version }) });
  if (problem === 'lost') throw new TypeError('Failed to fetch');
  return answer as Response;
};

// ---- The engine ----
let engine: Record<string, unknown>;
const handle = (name: string, data: Record<string, unknown>) => handleTransformEvent(name, data, vi.fn(), vi.fn() as never);
const nameOf = (scene: Record<string, unknown>) => (scene.metadata as { name?: string } | undefined)?.name ?? 'Scene';
function attachEngine() {
  setSceneDispatcher((command, payload) => {
    if (command === 'export_scene') {
      const { requestId } = payload as { requestId?: string };
      const json = JSON.stringify(engine);
      queueMicrotask(() => handle('SCENE_EXPORTED', { json, name: nameOf(engine), ...(requestId ? { requestId } : {}) }));
    }
    if (command === 'load_scene' || command === 'new_scene') {
      const { gameUi: _ui, dialogue: _dialogue, sceneId: _id, ...scene } = (command === 'new_scene'
        ? sceneFixture('New') : JSON.parse((payload as { json: string }).json)) as Record<string, unknown>;
      engine = { ...scene, gameUi: null };
      queueMicrotask(() => handle('SCENE_LOADED', { name: nameOf(engine) }));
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
  autoSave.recoveryProjectOpening();
  editor().setProjectId(id);
  editor().loadScene(JSON.stringify(project.sceneData), { deferUntilEngineAttaches: true, projectSet: 'own' });
  openCloudScenes(loaded, editor().setScenes);
  await Promise.resolve();
  editor().setCloudSaveStatus('idle');
  render(<><SceneToolbar /><UnsavedWorkGuard /></>);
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

/** Another computer opens the project, changes the open scene, adds one, and saves. Nothing of it touches this browser. */
async function saveElsewhere(mark: string, added?: string) {
  const project = await (await route(`/api/projects/${id}`)).json() as { sceneData: SceneFileData; saveRevision: number; updatedAt: string; scenes: ProjectSceneList };
  const put = async (path: string, body: object) => {
    const response = await route(path, { method: 'PUT', body: JSON.stringify(body) });
    expect(response.status).toBeLessThan(300);
  };
  const sceneData = { ...project.sceneData, entities: level(mark).entities };
  const openVersion = await sceneVersion(splitProjectSet(sceneData).scene);
  const scenes = project.scenes.items.map((item) => (item.id === project.scenes.openId ? { ...item, version: openVersion } : item));
  if (added !== undefined) {
    const version = await sceneVersion(level(added));
    await put(`/api/projects/${id}/scenes/${version}`, { data: level(added) });
    scenes.push({ id: 'theirs', name: added, isStart: false, version });
  }
  await put(`/api/projects/${id}`, {
    name: 'Game', sceneData, openVersion, scenes, saveId: randomUUID(), baseRevision: project.saveRevision, baseUpdatedAt: Date.parse(project.updatedAt),
  });
  requests = [];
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
  idb.clear();
  useUIBuilderStore.getState().loadScreens(null);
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
  it('happens with the Save button, says when, and leaves the name of the project alone (#10669)', async () => {
    const status = () => screen.getByRole('status').textContent;
    await saveTwoLevels();
    vi.mocked(downloadSceneFile).mockClear();
    act(() => { editor().newScene(); });
    await act(async () => { await Promise.resolve(); });
    expect(status()).toBe('Unsaved changes');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(status()).toBe(`Saved ${formatSavedAt(editor().lastCloudSave!)}`), { timeout: 5000 });
    expect((await cloud()).scene_data.metadata?.name).toBe('New');
    expect(await sql()`SELECT name FROM projects WHERE id = ${id}`).toEqual([{ name: 'Game' }]);
    expect(downloadSceneFile).not.toHaveBeenCalled();
    fault = (_url, method) => (method === 'PUT' ? 'offline' : undefined);
    await save('error');
    expect(status()).toBe('Not saved');
  });

  it('keeps the new name of the open scene, in its file, in the list and in a download', async () => {
    const rename = (from: string, to: string) => {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${from}`) }));
      const input = screen.getByDisplayValue(from);
      fireEvent.change(input, { target: { value: ` ${to} ` } });
      fireEvent.keyDown(input, { key: 'Enter' });
    };
    await saveTwoLevels();
    expect(screen.queryByText('*')).toBeNull();
    rename('Main', 'Cave');
    // As long as nothing is saved, New Scene would lose it.
    expect(editor().sceneModified).toBe(true);
    await save();
    expect(await cloudMarks()).toEqual({ Cave: 'main 1', 'Level 2': 'level 1' });
    expect((await cloud()).scene_data.metadata?.name).toBe('Cave');
    fireEvent.click(screen.getByLabelText('Download a copy'));
    await waitFor(() => expect(downloadSceneFile).toHaveBeenCalled());
    const [file, name] = vi.mocked(downloadSceneFile).mock.calls[0];
    expect([(JSON.parse(file) as SceneFileData).metadata?.name, name]).toEqual(['Cave', 'Cave']);
    // Another scene has its own name, and this one has the new one when the author is back.
    await goTo('Level 2');
    expect(editor().sceneName).toBe('Level 2');
    await goTo('Cave');
    expect(editor().sceneName).toBe('Cave');
    leave();
    await open();
    expect([editor().sceneName, list().scenes.map((entry) => entry.name)]).toEqual(['Cave', ['Cave', 'Level 2']]);
    // The assistant does the same.
    act(() => { editor().renameOpenScene('Tower'); });
    expect(screen.getByRole('button', { name: /^Tower/ })).toBeTruthy();
    act(() => { editor().newScene(); });
    await act(async () => { await Promise.resolve(); });
    await save();
    expect((await cloud()).scene_data.metadata?.name).toBe('New');
  });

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
    expect(told()).toContain('These are only in this browser: "Cave", "Tower". Save the project');
    vi.mocked(showPersistentInfo).mockClear();
    await open();
    expect(told()).toBe('');
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'newer', Cave: 'Cave old', Tower: 'Tower old' });
    expect(told()).toContain('All 3 scenes of this project are now in the cloud');
    vi.mocked(showPersistentInfo).mockClear();
    await save();
    expect(told()).toBe('');
  });

  it('of an older project offers the version in this browser once when it differs, whatever the clocks say', async () => {
    const entry = { id: 'a', name: 'Main', isStartScene: true, createdAt: '2020-01-01T00:00:00Z' };
    const store = (updatedAt: string, data: SceneFileData) => localStorage.setItem(`forge-project-scenes:v2:project:${id}`,
      JSON.stringify({ version: '1.0', activeSceneId: 'a', scenes: [{ ...entry, updatedAt, data }] }));
    for (const updatedAt of ['2020-01-01T00:00:00Z', new Date(Date.now() + 60_000).toISOString()]) {
      leave();
      store(updatedAt, level('here', 'Main'));
      await open();
      expect(here()).toEqual(['Main: here']);
      vi.mocked(showPersistentInfo).mockClear();
      await open();
      expect(here()).toEqual(['Main: here']);
      expect(told()).toBe('');
    }
    leave();
    store('2020-01-01T00:00:00Z', sceneFixture('Main') as SceneFileData);
    await open();
    expect(here()).toEqual([]);
  });

  it('of an older project makes the published scene the start scene, and otherwise keeps it', async () => {
    const entry = (sceneId: string, name: string, isStartScene: boolean) => ({
      id: sceneId, name, isStartScene, data: level(name, name), createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z',
    });
    const start = async (scenes = [entry('a', 'Main', true), entry('b', 'Cave', false), entry('c', 'Tower', false)]) => {
      localStorage.clear();
      localStorage.setItem(`forge-project-scenes:v2:project:${id}`, JSON.stringify({ version: '1.0', activeSceneId: 'c', scenes }));
      await open();
      return list().scenes.find(({ isStartScene }) => isStartScene)!.name;
    };
    await sql()`UPDATE projects SET scene_data = ${JSON.stringify(level('Tower', 'Tower'))}::jsonb WHERE id = ${id}`;
    expect(await start()).toBe('Main');
    const publish = (data: object) => sql()`
      INSERT INTO published_games (user_id, project_id, slug, title, status, published_scene_data)
      VALUES (${user.id}, ${id}, ${randomUUID()}, 'Game', 'published', ${JSON.stringify(data)}::jsonb)`;
    await publish(level('x', 'Cave'));
    expect(await start()).toBe('Cave');
    // The author's own choice stays.
    expect(await start([entry('a', 'Main', false), entry('b', 'Cave', false), entry('c', 'Tower', true)])).toBe('Tower');
    await sql()`DELETE FROM published_games`;
    await publish(level('x', 'Untitled'));
    // The engine's default name says nothing. The scene that the cloud has is what was published last.
    expect(await start([entry('a', 'Main', true), { ...entry('b', 'Cave', false), data: level('Cave', 'Untitled') }, entry('c', 'Tower', false)])).toBe('Tower');
  });

  it('says which limit a project is over', async () => {
    await saveTwoLevels();
    await goTo('Level 2');
    edit('level 2');
    await goTo('Main');
    await sql()`INSERT INTO project_scenes (project_id, version, data, byte_size) VALUES (${id}, ${'9'.repeat(64)}, '{}'::jsonb, ${SCENE_STORAGE_LIMITS.pro.bytes})`;
    await save('error');
    expect(failed()).toContain('A project can store 100 MB of scenes');
    const copies = Array.from({ length: SCENE_LIMITS.scenes }, (_, index) => ({ ...list().scenes[1], id: `x${index}` }));
    saveProjectScenes({ ...list(), scenes: [...list().scenes, ...copies] }, id);
    await save('error');
    expect(failed()).toContain('A project can have at most 200 scenes, and this one has 202');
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
    // Main is there already, because the open scene is stored like the others.
    expect(requests.slice(1)).toEqual(['PUT /api/projects/:id']);
    await goTo('Main');
    edit('main 3');
    await goTo('Level 2');
    await save();
    expect(requests.slice(2)).toEqual(['PUT /api/projects/:id/scenes/:version', 'PUT /api/projects/:id']);
    expect(await cloudMarks()).toEqual({ Main: 'main 3', 'Level 2': 'level 1' });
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
      expect(editor().cloudModified).toBe(true);
      expect(await cloud()).toEqual(before);
    }
    fault = undefined;
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 2', 'Level 2': 'level 2' });
  });

  it('names the scene and the object whose text cannot be stored', async () => {
    await saveTwoLevels();
    const broken = level('Door \uD83D');
    saveProjectScenes({ ...list(), scenes: list().scenes.map((s) => (s.name === 'Level 2' ? { ...s, data: broken } : s)) }, id);
    await save('error');
    expect(failed()).toContain('The scene "Level 2" in the object "Door ?" has text that cannot be stored');
    // An emoji at the end of a long name is not cut in half.
    const name = `${'x'.repeat(199)}\u{1F600}`;
    saveProjectScenes({ ...list(), scenes: list().scenes.map((s) => (s.name === 'Level 2' ? { ...s, name, data: level('fine \u{1F600}') } : s)) }, id);
    await save();
    expect(Object.keys(await cloudMarks())).toEqual(['Main', 'x'.repeat(199)]);
  });

  it('is still needed after the project was closed and opened again', async () => {
    const mark = () => screen.queryByText('*') !== null;
    await saveTwoLevels();
    // The database has the keys in another order.
    await open();
    expect(mark()).toBe(false);
    leave();
    await open();
    expect(mark()).toBe(false);

    const changes: Array<() => unknown> = [
      async () => { await goTo('Level 2'); edit('level 2'); await goTo('Main'); },
      () => { act(() => { editor().setStartScene(idOf('Level 2')); }); },
      () => { act(() => editor().createNewScene('Level 3')); },
      () => { saveProjectScenes({ ...list(), scenes: list().scenes.map((s) => (s.name === 'Level 3' ? { ...s, name: 'Boss' } : s)) }, id); },
      () => { saveProjectScenes({ ...list(), scenes: [...list().scenes].reverse() }, id); },
      () => { act(() => editor().deleteScene(idOf('Boss'))); },
    ];
    for (const change of changes) {
      await change();
      await open();
      expect(mark()).toBe(true);
      await save();
      await open();
      expect(mark()).toBe(false);
    }
  });

  it('is needed in an older project until its other scenes are in the cloud, also after the notice', async () => {
    localStorage.setItem(`forge-project-scenes:v2:project:${id}`, JSON.stringify({
      version: '1.0', activeSceneId: 'a',
      scenes: ['Main', 'Cave'].map((name, index) => ({
        id: 'ab'[index], name, isStartScene: index === 0, data: level(name, name), createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z',
      })),
    }));
    await open();
    await open();
    expect(screen.queryByText('*')).not.toBeNull();
    await save();
    await open();
    expect(screen.queryByText('*')).toBeNull();
  });

  it('does not put back what the author has changed and left while it was on its way', async () => {
    await saveTwoLevels();
    let release = () => {};
    held = new Promise((resolve) => { release = resolve; });
    fault = (_url, method) => (method === 'PUT' ? 'slow' : undefined);
    edit('main 2');
    editor().setCloudSaveStatus('idle');
    requests = [];
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(requests).toHaveLength(1));
    edit('main 3');
    await goTo('Level 2');
    release();
    await waitFor(() => expect(editor().cloudSaveStatus).toBe('saved'));
    fault = undefined;
    expect(await cloudMarks()).toMatchObject({ Main: 'main 2' });
    expect(marks()).toMatchObject({ Main: 'main 3' });
    expect(editor().cloudModified).toBe(true);
    await save();
    expect(await cloudMarks()).toMatchObject({ Main: 'main 3' });
  });

  it('that the browser has no room to note is still this tab\'s own', async () => {
    await saveTwoLevels();
    const setItem = Storage.prototype.setItem;
    let fits: 'nothing' | 'what is there' = 'what is there';
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function store(this: Storage, key, value) {
      if (key.startsWith('forge-project-scenes:') && (fits === 'nothing' || value.includes('main 2'))) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    edit('main 2');
    await save();
    // The list is up to date, without the scene. So this tab can go on.
    expect(marks()).toMatchObject({ Main: 'main 1' });
    edit('main 1');
    fits = 'nothing';
    await save();
    vi.mocked(showPersistentError).mockClear();
    act(() => editor().createNewScene('X'));
    expect(failed()).toContain('This browser has no room for all scenes');
  });

  it('that fails, or a file while the project is in the cloud, leaves the open scene unsaved', async () => {
    const change = async (mark: string) => {
      edit(mark);
      act(() => { useEditorStore.setState({ sceneModified: true }); });
      await act(async () => { editor().saveScene('automatic'); await Promise.resolve(); });
      expect(editor().openSceneModified).toBe(true);
    };
    await saveTwoLevels();
    await change('main 2');
    fault = (_url, method) => (method === 'PUT' ? 'offline' : undefined);
    await save('error');
    expect(editor().openSceneModified).toBe(true);
    const download = async () => {
      vi.mocked(downloadSceneFile).mockClear();
      fireEvent.click(editor().projectId ? screen.getByLabelText('Download a copy') : screen.getByLabelText('Save'));
      await waitFor(() => expect(downloadSceneFile).toHaveBeenCalledOnce());
    };
    await download();
    expect(editor().openSceneModified).toBe(true);
    // Without a project, the file is where the author saves.
    act(() => { useEditorStore.setState({ projectId: null }); });
    await change('main 3');
    await download();
    expect(editor().openSceneModified).toBe(false);
  });

  it('is asked about before a new scene only when the open one has something to lose', async () => {
    await saveTwoLevels();
    const isAsked = async () => {
      fireEvent.keyDown(window, { key: 'N', ctrlKey: true, shiftKey: true });
      try {
        const question = await screen.findByRole('dialog', { name: 'Save your changes first?' }, { timeout: 300 });
        expect(question.textContent).toContain('The open scene has changes that are not saved');
        fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
        return true;
      } catch {
        return false;
      }
    };
    // An edit that was only kept for recovery.
    edit('main 2');
    act(() => { useEditorStore.setState({ sceneModified: true }); });
    await act(async () => { editor().saveScene('automatic'); await Promise.resolve(); });
    expect(await isAsked()).toBe(true);
    expect(markOf(engine)).toBe('main 2');
    // One that is only in the browser's list: the author has been in another scene since.
    await goTo('Level 2');
    await goTo('Main');
    expect(editor().openSceneModified).toBe(false);
    expect(await isAsked()).toBe(true);
    act(() => { useEditorStore.setState({ sceneModified: true }); });
    await act(async () => { editor().saveScene('automatic'); await Promise.resolve(); });
    await save();
    // Now only the other scenes and their order are unsaved.
    act(() => { editor().setStartScene(idOf('Level 2')); });
    expect(editor().cloudModified).toBe(true);
    // A save that has not ended can still fail.
    let finish = () => {};
    held = new Promise<void>((resolve) => { finish = resolve; });
    fault = (_url, method) => (method === 'PUT' ? 'slow' : undefined);
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(editor().cloudSaveStatus).toBe('saving'));
    expect(await isAsked()).toBe(true);
    finish();
    await waitFor(() => expect(editor().cloudSaveStatus).toBe('saved'));
    // The game runs.
    act(() => { useEditorStore.setState({ engineMode: 'play' }); });
    expect(await isAsked()).toBe(false);
    expect(markOf(engine)).toBe('main 2');
    act(() => { useEditorStore.setState({ engineMode: 'edit' }); });
    expect(await isAsked()).toBe(false);
    expect(markOf(engine)).not.toBe('main 2');
  });

  it('can come first when another scene takes the place of the open one, which stays when the save fails', async () => {
    await saveTwoLevels();
    const newSceneAfter = async (answer: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'New scene' }));
      fireEvent.click(await screen.findByRole('button', { name: answer }));
      await act(async () => { await Promise.resolve(); });
    };
    edit('main 2');
    act(() => { useEditorStore.setState({ sceneModified: true }); });
    fault = (_url, method) => (method === 'PUT' ? 'offline' : undefined);
    await newSceneAfter('Save first');
    await waitFor(() => expect(editor().cloudSaveStatus).toBe('error'));
    expect(markOf(engine)).toBe('main 2');
    fault = undefined;
    await newSceneAfter('Save first');
    await waitFor(() => expect(markOf(engine)).not.toBe('main 2'));
    expect(await cloudMarks()).toMatchObject({ Main: 'main 2' });
    // A file from the computer, too.
    edit('main 3');
    act(() => { useEditorStore.setState({ sceneModified: true }); });
    const pick = vi.spyOn(sceneFile, 'openSceneFilePicker').mockResolvedValue('{"metadata":{"name":"File"},"entities":[]}');
    fireEvent.click(screen.getByRole('button', { name: 'Load scene' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await act(async () => { await Promise.resolve(); });
    expect(pick).toHaveBeenCalledOnce();
    expect(markOf(engine)).toBe('main 3');
    pick.mockRestore();
    edit('scratch');
    act(() => { useEditorStore.setState({ sceneModified: true }); });
    await newSceneAfter('Go on without saving');
    expect(markOf(engine)).not.toBe('scratch');
    expect(await cloudMarks()).toMatchObject({ Main: 'main 2' });
  });

  it('is needed after a change to the list, and after an edit that was only kept for recovery', async () => {
    const mark = () => screen.queryByText('*') !== null;
    await saveTwoLevels();
    expect(mark()).toBe(false);
    await open();
    // The engine sends the graph of what it has opened.
    act(() => { handleTransformEvent('SCENE_GRAPH_UPDATE', { nodes: {}, rootIds: ['opened'] }, vi.fn(), vi.fn() as never); });
    expect(mark()).toBe(false);
    await act(async () => { editor().saveScene('opened'); await Promise.resolve(); });
    expect(mark()).toBe(false);
    act(() => { editor().setStartScene(idOf('Level 2')); });
    expect(mark()).toBe(true);
    await save();
    expect(mark()).toBe(false);
    edit('main 1b');
    act(() => { useEditorStore.setState({ sceneModified: true }); });
    // The automatic export clears `sceneModified`.
    await act(async () => { editor().saveScene('automatic'); await Promise.resolve(); });
    expect(editor().sceneModified).toBe(false);
    expect(mark()).toBe(true);
    // The copy says which version of the project it belongs to.
    expect(JSON.parse([...idb.values()][0])).toMatchObject({ basedOn: 2 });
    // A new scene in its place would lose them, whichever mark is set.
    fireEvent.click(screen.getByRole('button', { name: 'New scene' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Save your changes first?' })).getByRole('button', { name: 'Cancel' }));
    expect(markOf(engine)).toBe('main 1b');
    fireEvent.click(screen.getByRole('button', { name: 'Download a copy' }));
    await act(async () => { await Promise.resolve(); });
    expect(mark()).toBe(true);
    requests = [];
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(editor().cloudSaveStatus).toBe('saved'));
    await waitFor(() => expect(requests).toEqual(['PUT /api/projects/:id']));
    await waitFor(() => expect(mark()).toBe(false));
    requests = [];
    fireEvent.keyDown(window, { key: 's', metaKey: true });
    await waitFor(() => expect(requests).toEqual(['PUT /api/projects/:id']));
  });

  it('names the scene that is too big', async () => {
    await saveTwoLevels();
    saveProjectScenes({ ...list(), scenes: list().scenes.map((s) => (s.name === 'Level 2' ? { ...s, data: level('x'.repeat(SCENE_LIMITS.bytesPerRequest)) } : s)) }, id);
    await save('error');
    expect(failed()).toContain('The scene "Level 2" is too big. Split it into smaller scenes, or remove large terrains and meshes.');
    // The open one is sent with the menus and conversations.
    act(() => editor().deleteScene(idOf('Level 2')));
    edit('x'.repeat(SCENE_LIMITS.bytesPerRequest));
    await save('error');
    expect(failed()).toContain('The scene "Main" is too big, together with the menus and conversations of the project. Split it');
    expect(failed()).toContain('or shorten its menus and conversations.');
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

describe('after a server from before has saved', () => {
  /** What it did: the open scene, and nothing else. */
  const oldServer = async (sceneName: string, mark: string) => {
    const { sceneId: _id, ...scene } = level(mark) as unknown as Record<string, unknown>;
    await sql()`UPDATE projects SET scene_data = ${JSON.stringify({ ...scene, sceneId: idOf(sceneName) })}::jsonb, updated_at = now() + interval '1 minute' WHERE id = ${id}`;
  };

  it('no scene is empty on another computer, or in the author\'s browser', async () => {
    await saveTwoLevels();
    await oldServer('Level 2', 'by the old server');
    const mine = leave();
    requests = [];
    await open();
    // The open one is not loaded twice.
    expect(requests).toEqual(['GET /api/projects/:id', 'GET /api/projects/:id/scenes/:version']);
    expect(marks()).toEqual({ Main: 'main 1', 'Level 2': 'by the old server' });
    expect(markOf(engine)).toBe('by the old server');
    leave();
    comeBack(mine);
    await open();
    expect(marks()).toEqual({ Main: 'main 1', 'Level 2': 'by the old server' });
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'by the old server' });
  });

  it.each(['on another computer', 'in the author\'s browser'])('a scene that the list lacks is one more scene %s, and the next save lists it', async (where) => {
    await saveTwoLevels();
    // Another scene has the name already.
    const { sceneId: _id, ...scene } = { ...level('level 3', 'Level 2') } as unknown as Record<string, unknown>;
    await sql()`UPDATE projects SET scene_data = ${JSON.stringify({ ...scene, sceneId: 'new_scene' })}::jsonb, updated_at = now() + interval '1 minute' WHERE id = ${id}`;
    const mine = leave();
    if (where !== 'on another computer') comeBack(mine);
    vi.mocked(showPersistentError).mockClear();
    await open();
    expect(failed()).toBe('');
    expect(markOf(engine)).toBe('level 3');
    expect(marks()).toEqual({ Main: 'main 1', 'Level 2': 'level 1', 'Level 2 (from the cloud)': 'level 3' });
    // The cloud's list lacks it still.
    expect(editor().cloudModified).toBe(true);
    await goTo('Main');
    expect(markOf(engine)).toBe('main 1');
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'level 1', 'Level 2 (from the cloud)': 'level 3' });
    leave();
    await open();
    expect(Object.keys(marks())).toHaveLength(3);
    expect(editor().cloudModified).toBe(false);
  });

  it('a page that was loaded meanwhile says that only the open scene was saved', async () => {
    await saveTwoLevels();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return real(url, init);
      // It leaves out what it does not know, and answers with the project.
      const { sceneData } = JSON.parse(init.body as string) as { sceneData: object };
      const [row] = await sql()`UPDATE projects SET scene_data = ${JSON.stringify(sceneData)}::jsonb, updated_at = now() WHERE id = ${id} RETURNING updated_at`;
      return new Response(JSON.stringify({ id, updatedAt: new Date(row.updated_at as string).toISOString() }));
    });
    edit('main 2');
    await save();
    expect(told()).toContain('Only the open scene, and the menus and conversations, were saved, because SpawnForge is being updated');
    expect(editor().cloudModified).toBe(true);
    // The new server does not take that for someone else's save.
    vi.stubGlobal('fetch', real);
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 2', 'Level 2': 'level 1' });
    expect(editor().cloudModified).toBe(false);
  });

  it('a project whose list has one scene too many opens everywhere', async () => {
    await saveTwoLevels();
    // As many as a project can have, and one more from the server from before.
    const copies = Array.from({ length: SCENE_LIMITS.scenes - 2 }, (_, index) => ({ id: `copy${index}`, name: `Copy ${index}`, isStart: false, version: null }));
    await sql()`UPDATE projects SET scenes = jsonb_set(scenes, '{items}', scenes->'items' || ${JSON.stringify(copies)}::jsonb) WHERE id = ${id}`;
    await sql()`UPDATE projects SET scene_data = ${JSON.stringify({ ...level('extra', 'Extra'), sceneId: 'extra' })}::jsonb, updated_at = now() WHERE id = ${id}`;
    leave();
    const setItem = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function store(this: Storage, key, value) {
      if (key.includes('scenes')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    edit('extra 2');
    await save();
    expect((await cloud()).scenes!.items).toHaveLength(SCENE_LIMITS.scenes + 1);
    full.mockRestore();
    await open();
    expect(markOf(engine)).toBe('extra 2');
    expect(editor().scenes).toHaveLength(SCENE_LIMITS.scenes + 1);
    // The next save says what to do about it.
    await save('error');
    expect(failed()).toContain('A project can have at most 200 scenes, and this one has 201. Delete some');
  });

  it.each(['also saves', 'does not save'])('one that knows no address for scenes, while the new one %s, stores the open scene', async (other) => {
    await saveTwoLevels();
    await goTo('Level 2');
    edit('level 2');
    await goTo('Main');
    edit('main 2');
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.includes('/scenes/')) return new Response('<html>404</html>', { status: 404, headers: { 'content-type': 'text/html' } });
      if (other === 'also saves' || init?.method !== 'PUT') return real(url, init);
      const { sceneData } = JSON.parse(init.body as string) as { sceneData: object };
      const [row] = await sql()`UPDATE projects SET scene_data = ${JSON.stringify(sceneData)}::jsonb, updated_at = now() WHERE id = ${id} RETURNING updated_at`;
      return new Response(JSON.stringify({ id, updatedAt: new Date(row.updated_at as string).toISOString() }));
    });
    await save();
    expect(markOf((await cloud()).scene_data)).toBe('main 2');
    expect(told()).toContain('were saved, because SpawnForge is being updated');
    expect(editor().cloudModified).toBe(true);
    vi.stubGlobal('fetch', real);
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 2', 'Level 2': 'level 2' });
    expect(editor().cloudModified).toBe(false);
  });

  it('one that answers only the first request does not keep anything out of the save', async () => {
    await saveTwoLevels();
    await goTo('Level 2');
    edit('level 2');
    await goTo('Main');
    const real = globalThis.fetch;
    let isFirst = true;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!isFirst || !url.includes('/scenes/')) return real(url, init);
      isFirst = false;
      return new Response('<html>404</html>', { status: 404, headers: { 'content-type': 'text/html' } });
    });
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'level 2' });
    expect(editor().cloudModified).toBe(false);
  });

  it('one that cannot store another open scene yet says to wait', async () => {
    await saveTwoLevels();
    edit('main 2');
    await goTo('Level 2');
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (
      url.includes('/scenes/') ? new Response('<html>404</html>', { status: 404, headers: { 'content-type': 'text/html' } }) : real(url, init)));
    await save('error');
    expect(failed()).toContain('SpawnForge is being updated. Your scenes are safe in this browser');
    // A project that is gone is something else.
    vi.stubGlobal('fetch', real);
    await sql()`DELETE FROM projects WHERE id = ${id}`;
    vi.mocked(showPersistentError).mockClear();
    await save('error');
    expect(failed()).toContain('could not be sent');
  });

  it('a page that it answered itself opens, also with a damaged list, and says what a save leaves out', async () => {
    await saveTwoLevels();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const { saveRevision: _revision, scenes: _scenes, ...project } = await (await real(url)).json() as Record<string, unknown>;
      return new Response(JSON.stringify(init?.method === 'PUT' ? { id } : project));
    });
    await open();
    expect(marks()).toEqual({ Main: 'main 1', 'Level 2': 'level 1' });
    expect(editor().cloudModified).toBe(true);
    await save();
    expect(told()).toContain('because SpawnForge is being updated');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(`forge-project-scenes:v2:project:${id}`, '{damaged');
    await open();
    expect(markOf(engine)).toBe('main 1');
  });

  it('a list that cannot be opened is not blamed on the storage', async () => {
    await saveTwoLevels();
    leave();
    await sql()`UPDATE project_scenes SET data = '{"formatVersion": 999}'::jsonb WHERE data::text LIKE '%level 1%'`;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    expect(failed()).toContain('could not be opened in this browser');
    expect(failed()).not.toMatch(/room|storage/);
    expect(markOf(engine)).toBe('main 1');
  });

  it('a tab that was open is asked before it replaces that', async () => {
    await saveTwoLevels();
    await oldServer('Main', 'by the old server');
    edit('main 2');
    await save('error');
    expect(await screen.findByRole('dialog', { name: 'There is a newer version of this project' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Replace it with mine' }));
    await waitFor(async () => expect(await cloudMarks()).toMatchObject({ Main: 'main 2' }));
  });
});

describe('publishing', () => {
  const publish = (sceneId?: string) => act(() => publishProject({ projectId: id, title: 'Game', slug: 'my-game', sceneId }));
  const played = async () => markOf((await sql()`SELECT published_scene_data FROM published_games`)[0]?.published_scene_data);

  /** Something is still being typed. The engine has it a frame after it was asked to take it. */
  function typing(mark: string, onFrame: () => void = () => {}) {
    const commit = (event: Event) => {
      window.removeEventListener(COMMIT_EDITS_EVENT, commit);
      event.preventDefault();
    };
    window.addEventListener(COMMIT_EDITS_EVENT, commit);
    setCommandDispatcher((command) => {
      if (command === 'get_post_processing') {
        queueMicrotask(() => {
          edit(mark);
          onFrame();
          offerEngineAnswer('QUERY_POST_PROCESSING', {});
        });
      }
      return { success: true };
    });
    attachEngine();
  }

  it('takes along what is still being typed, as a save does (#10643)', async () => {
    await saveTwoLevels();
    typing('typed 1');
    await save();
    expect(await cloudMarks()).toMatchObject({ Main: 'typed 1' });
    // A file, too.
    vi.mocked(downloadSceneFile).mockClear();
    typing('typed for the file');
    fireEvent.click(screen.getByRole('button', { name: 'Download a copy' }));
    await waitFor(() => expect(downloadSceneFile).toHaveBeenCalledOnce());
    expect(markOf(JSON.parse(vi.mocked(downloadSceneFile).mock.calls[0][0]))).toBe('typed for the file');
    typing('typed 2');
    expect(await publish()).toMatchObject({ status: 'published' });
    expect(await played()).toBe('typed 2');
    // Another project is opened in that moment.
    typing('typed 3', () => { useEditorStore.setState({ projectId: randomUUID() }); });
    requests = [];
    expect(await publish()).toMatchObject({ status: 'stopped', message: expect.stringContaining('Another project was opened') });
    expect(requests).toEqual([]);
    expect(await cloudMarks()).toMatchObject({ Main: 'typed 2' });
  });

  it('publishes what is on the screen, without a save before', async () => {
    await saveTwoLevels();
    edit('main 2');
    expect(await publish()).toMatchObject({ status: 'published', url: '/play/clerk/my-game', sceneName: 'Main', note: null });
    expect(await played()).toBe('main 2');
    expect(await cloudMarks()).toMatchObject({ Main: 'main 2' });
    // Another scene that was edited and left, while this one is open.
    await goTo('Level 2');
    edit('level 2');
    await goTo('Main');
    expect(await publish(idOf('Level 2'))).toMatchObject({ status: 'published', sceneName: 'Level 2' });
    expect(await played()).toBe('level 2');
    expect((await cloud()).scenes!.items.find(({ isStart }) => isStart)?.name).toBe('Level 2');
    expect(editor().cloudModified).toBe(false);
  });

  it('asks about a newer version first, and publishes after the answer', async () => {
    await saveTwoLevels();
    await saveElsewhere('theirs');
    edit('mine');
    const answer = async (name: string) => {
      const outcome = publishProject({ projectId: id, title: 'Game', slug: 'my-game' });
      fireEvent.click(await screen.findByRole('button', { name }));
      return act(() => outcome);
    };
    expect(await answer('Cancel')).toMatchObject({ status: 'stopped' });
    expect(await played()).toBeUndefined();
    expect(await answer('Replace it with mine')).toMatchObject({ status: 'published' });
    expect(await played()).toBe('mine');
  });

  it('neither saves nor publishes another project that was opened during the question', async () => {
    await saveTwoLevels();
    await saveElsewhere('theirs');
    edit('mine');
    const outcome = publishProject({ projectId: id, title: 'Game', slug: 'my-game' });
    const button = await screen.findByRole('button', { name: 'Replace it with mine' });
    const answer = useSaveConflictStore.getState().conflict!;
    act(() => { useEditorStore.setState({ projectId: randomUUID() }); });
    expect(button.isConnected).toBe(false);
    requests = [];
    answer.answer('replace');
    expect(await act(() => outcome)).toMatchObject({ status: 'stopped', message: expect.stringContaining('Another project was opened') });
    expect(requests).toEqual([]);
  });

  it('publishes nothing when another computer saves between the two steps, or when the save fails', async () => {
    await saveTwoLevels();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/publish') await saveElsewhere('theirs');
      return real(url, init);
    });
    expect(await publish()).toMatchObject({ status: 'stopped', message: expect.stringContaining('was saved in another tab or on another computer in the meantime') });
    vi.stubGlobal('fetch', real);
    fault = (_url, method) => (method === 'PUT' ? 'offline' : undefined);
    expect(await publish()).toMatchObject({ status: 'stopped', message: expect.stringContaining('Check your connection') });
    expect(await played()).toBeUndefined();
  });
});

describe('two computers', () => {
  const question = () => screen.findByRole('dialog', { name: 'There is a newer version of this project' });
  /** This tab is open with "mine", and another computer has saved "theirs" since. */
  async function conflict() {
    await saveTwoLevels();
    await saveElsewhere('theirs', 'Their level');
    const menu = useUIBuilderStore.getState().createScreen('My menu', 'blank');
    useUIBuilderStore.getState().updateScreen(menu, { sceneIds: ['elsewhere'] });
    edit('mine');
    vi.clearAllMocks();
    await save('error');
  }

  it('are asked, and nothing is replaced', async () => {
    await conflict();
    const dialog = await question();
    expect(dialog.textContent).toMatch(/on another computer at .*20\d\d.*after you opened it/);
    expect(await cloudMarks()).toMatchObject({ Main: 'theirs' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(editor().cloudModified).toBe(true);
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
    expect(offeredSets(editor())).toMatchObject([{ sceneName: 'Your earlier version', names: ['My menu'], isGone: false }]);
    // It was the whole project's, so it shows where it did.
    render(<EarlierSetsOffer />);
    fireEvent.click(screen.getByRole('button', { name: 'Add to this project: Your earlier version' }));
    expect(useUIBuilderStore.getState().screens).toMatchObject([{ name: 'My menu', sceneIds: ['elsewhere'] }]);
  });

  it('cannot open the newer version without room for their own, and are told what that is', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    await conflict();
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function store(this: Storage, key, value) {
      if (key.includes('only-here')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fireEvent.click(within(await question()).getByRole('button', { name: 'Open the newer version' }));
    expect(reload).not.toHaveBeenCalled();
    expect(vi.mocked(showError).mock.calls[0][0]).toContain('no room to keep your version of the scene "Main", or your menus and conversations');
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

  it('that each have a list from before get the first one\'s, and are offered the scenes of their own', async () => {
    const store = (ids: string[], names: string[]) => localStorage.setItem(`forge-project-scenes:v2:project:${id}`, JSON.stringify({
      version: '1.0', activeSceneId: ids[0],
      scenes: ids.map((sceneId, index) => ({
        id: sceneId, name: names[index], isStartScene: index === 0, createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z',
        data: { ...level(names[index], names[index]), ...(sceneId === 'y2' ? { gameUi: JSON.stringify({ version: 1, screens: [{ id: 'm', name: 'Cave menu', widgets: [] }], globalTheme: null }) } : {}) },
      })),
    }));
    store(['x1', 'x2'], ['Main', 'Tower']);
    await open();
    await save();
    leave();
    // The same first scene has another id here.
    store(['y1', 'y2'], ['Main', 'Cave']);
    await open();
    expect(list().scenes.map(({ id: sceneId }) => sceneId)).toEqual(['x1', 'x2']);
    expect(here()).toEqual(['Main: Main', 'Cave: Cave']);
    render(<SceneBrowser isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add as a scene: Cave' }));
    // It keeps its id, so the menu that it had can be added for it.
    expect(idOf('Cave')).toBe('y2');
    expect(offeredSets(editor())).toMatchObject([{ sceneName: 'Cave', names: ['Cave menu'], isGone: false }]);
  });

  it('offer a recovery copy that another tab of this browser kept with an older version of the project', async () => {
    await saveTwoLevels();
    edit('main 2');
    await save();
    // This browser is up to date. Only the copy says that its tab was not.
    const copy = { ...level('by the old tab'), sceneId: editor().activeSceneId };
    const load = vi.spyOn(autoSave, 'loadAutoSaveEntry');
    vi.spyOn(autoSave, 'deleteAutoSaveEntry').mockResolvedValue(undefined);
    const savedAt = new Date(Date.now() + 60_000).toISOString();
    load.mockResolvedValue({ projectId: id, sceneJson: JSON.stringify(copy), sceneName: 'Main', savedAt, basedOn: 1 });
    await open();
    render(<AutoSaveRecovery />);
    await waitFor(() => expect(here()).toEqual(['Main: by the old tab']));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(marks()).toMatchObject({ Main: 'main 2' });
    cleanup();
    // One of this version is restored as always, after asking.
    load.mockResolvedValue({ projectId: id, sceneJson: JSON.stringify(copy), sceneName: 'Main', savedAt, basedOn: 2 });
    render(<AutoSaveRecovery />);
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it.each(['earlier', 'later'])('keep a recovery copy that is %s than the other\'s save as an offer, and never restore it over that', async (when) => {
    await saveTwoLevels();
    const mine = leave();
    const { activeSceneId } = editor();
    const copy = {
      ...level('from the crash'), sceneId: activeSceneId,
      gameUi: JSON.stringify({ version: 1, screens: [{ id: 'm', name: 'Crash menu', widgets: [] }], globalTheme: null }),
    };
    await open();
    edit('newer');
    await save();
    leave();
    comeBack(mine);
    const savedAt = new Date(Date.now() + (when === 'later' ? 60_000 : -60_000)).toISOString();
    vi.spyOn(autoSave, 'loadAutoSaveEntry').mockResolvedValue({ projectId: id, sceneJson: JSON.stringify(copy), sceneName: 'Main', savedAt } as never);
    const deleted = vi.spyOn(autoSave, 'deleteAutoSaveEntry').mockResolvedValue(undefined as never);
    await open();
    render(<AutoSaveRecovery />);
    await waitFor(() => expect(deleted).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(marks()).toMatchObject({ Main: 'newer' });
    expect(here()).toEqual(['Main: from the crash']);
    expect(offeredSets(editor())).toMatchObject([{ names: ['Crash menu'] }]);
    expect(told()).toContain('They are kept in this browser');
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
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete: Main' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete: Main' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete for good: Main' }));
    expect(document.activeElement?.textContent).toBe('"Main" was deleted from this browser.');
    expect(here()).toEqual([]);
    expect(marks()).toMatchObject({ Main: 'main 1' });
  });

  it('does not let a scene go whose later version it has no room to keep apart', async () => {
    await saveTwoLevels();
    edit('main 2');
    await goTo('Level 2');
    const setItem = Storage.prototype.setItem;
    let full = true;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function store(this: Storage, key, value) {
      if (full && key.includes('only-here')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    expect(markOf(engine)).toBe('main 1');
    expect(failed()).toContain('This browser holds other versions, with changes that the cloud does not have, of: "Main"');
    await goTo('Level 2');
    expect(markOf(engine)).toBe('main 1');
    expect(marks()).toMatchObject({ Main: 'main 2' });
    expect(failed()).toContain('there is no room to keep both, so nothing was changed');
    // Saving is possible, and does not replace it either.
    edit('main 1b');
    await save();
    expect(await cloudMarks()).toEqual({ Main: 'main 1b', 'Level 2': 'level 1' });
    expect(marks()).toMatchObject({ Main: 'main 2' });
    expect(told()).toContain('not everything that this browser has. Left out: the other version, only in this browser, of "Main"');
    expect(editor().cloudModified).toBe(true);

    render(<SceneBrowser isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download that version: Main' }));
    expect(markOf(JSON.parse(vi.mocked(downloadSceneFile).mock.calls[0][0]))).toBe('main 2');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(showError).toHaveBeenCalledWith('There is still not enough room. Nothing was changed.');
    expect(here()).toEqual([]);
    full = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Kept in this browser. You can leave the open scene again.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    vi.mocked(showPersistentInfo).mockClear();
    await save();
    expect(told()).not.toContain('Left out');
    expect(marks()).toMatchObject({ Main: 'main 1b' });
    await goTo('Level 2');
    expect(here()).toEqual(['Main: main 2']);
    expect(marks()).toEqual({ Main: 'main 1b', 'Level 2': 'level 1' });
  });

  it('says which of its scenes are newer when there is no room for the project of the cloud', async () => {
    await saveTwoLevels();
    await goTo('Level 2');
    edit('level 2 here');
    await goTo('Main');
    await saveElsewhere('theirs');
    const before = localStorage.getItem(`forge-project-scenes:v2:project:${id}`);
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function store(this: Storage, key, value) {
      if (key.includes('scenes')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    expect(markOf(engine)).toBe('theirs');
    expect(failed()).toContain('so you can edit only the open one here');
    expect(failed()).toContain('with changes that the cloud does not have, of: "Level 2"');
    edit('main 3');
    await save();
    expect(told()).toContain('Only the open scene, "Main"');
    expect(told()).toContain('Left out: the other version, only in this browser, of "Level 2"');
    expect(await cloudMarks()).toEqual({ Main: 'main 3', 'Level 2': 'level 1' });
    expect(localStorage.getItem(`forge-project-scenes:v2:project:${id}`)).toBe(before);
  });

  it('without room, in a project that has no list in the cloud yet, says that its other scenes are not saved', async () => {
    localStorage.setItem(`forge-project-scenes:v2:project:${id}`, JSON.stringify({
      version: '1.0', activeSceneId: 'a',
      scenes: ['Main', 'Cave'].map((name, index) => ({
        id: 'ab'[index], name, isStartScene: index === 0, data: level(name, name), createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z',
      })),
    }));
    const before = localStorage.getItem(`forge-project-scenes:v2:project:${id}`);
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function store(this: Storage, key, value) {
      if (key.includes('scenes')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    expect(failed()).toContain('Saving stores only the open scene until then');
    edit('main 2');
    await save();
    expect(told()).toContain('Only the open scene');
    expect(editor().cloudModified).toBe(true);
    expect(localStorage.getItem(`forge-project-scenes:v2:project:${id}`)).toBe(before);
    expect((await cloud()).scenes).toBeNull();
    expect(markOf((await cloud()).scene_data)).toBe('main 2');
  });

  it('without room for all scenes keeps the ones in the cloud', async () => {
    await saveTwoLevels();
    leave();
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function store(this: Storage, key, value) {
      // As Firefox has called it.
      if (value.includes('level 1')) throw new DOMException('full', 'NS_ERROR_DOM_QUOTA_REACHED');
      setItem.call(this, key, value);
    });
    await open();
    expect(failed()).toContain('The other scenes in the cloud stay as they are');
    edit('main 2');
    await save();
    expect(told()).toContain('Only the open scene, "Main", and the menus and conversations were saved');
    act(() => editor().createNewScene('X'));
    expect(failed()).toContain('so you can edit only the open one here');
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
