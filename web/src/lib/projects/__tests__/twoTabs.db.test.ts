// @vitest-environment jsdom
/**
 * Two tabs of one browser with the same project (#10600). They share the browser's storage and
 * nothing else: each loads the editor's modules anew, as a page does. The routes and the
 * database (PGlite) are real; the engine and the sign-in are not.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestHarness, seedUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';
import type { SceneFileData } from '@/lib/scenes/sceneManager';
import { sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';

vi.mock('server-only', () => ({}));
const state = vi.hoisted(() => ({ harness: null as unknown as TestHarness, userId: '', messages: [] as string[] }));
vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  getNeonSql: () => state.harness.neonSql,
  queryWithResilience: (run: () => Promise<unknown>) => run(),
}));
vi.mock('@/lib/auth/api-auth', () => ({
  authenticateRequest: async () => ({ ok: true, ctx: { clerkId: 'clerk', user: { id: state.userId, tier: 'pro' } } }),
}));
vi.mock('@/lib/rateLimit', async (original) => ({
  ...(await original<typeof import('@/lib/rateLimit')>()), rateLimit: async () => ({ allowed: true, remaining: 1, resetAt: 0 }),
}));
vi.mock('@/lib/toast', () => {
  const tell = (message: string) => { state.messages.push(message); };
  return { showError: tell, showInfo: tell, showSuccess: tell, showPersistentError: tell, showPersistentInfo: tell, dismissToast: () => {} };
});

import { GET, PUT } from '@/app/api/projects/[id]/route';
import { GET as GET_SCENE, PUT as PUT_SCENE } from '@/app/api/projects/[id]/scenes/[version]/route';

let id: string;
const sql = () => state.harness.neonSql;
const level = (mark: string) => ({
  ...sceneFixture('Scene'),
  entities: [{
    entityId: 'cube', entityType: 'cube', name: mark, visible: true, parentId: null,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  }],
}) as unknown as SceneFileData;
const markOf = (scene: unknown) => (scene as { entities?: Array<{ name: string }> } | null)?.entities?.[0]?.name;

/** Open the project in a new tab. */
async function openTab() {
  vi.resetModules();
  const [{ useEditorStore }, { setSceneDispatcher }, { handleTransformEvent }, cloudScenes, cloudSave, sceneManager, onlyHere, wire, projectSet, { executeToolCall }] = await Promise.all([
    import('@/stores/editorStore'), import('@/stores/slices/sceneSlice'), import('@/hooks/events/transformEvents'), import('../cloudScenes'), import('../cloudSave'),
    import('@/lib/scenes/sceneManager'), import('@/lib/scenes/scenesOnlyHere'), import('@/lib/engine/sceneExportWire'), import('@/lib/scenes/projectSet'),
    import('@/lib/chat/executor'),
  ]);
  const editor = () => useEditorStore.getState();
  let engine: Record<string, unknown> = {};
  let exports = 0;
  const handle = (name: string, data: Record<string, unknown>) => handleTransformEvent(name, data, vi.fn(), vi.fn() as never);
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
  const project = await (await fetch(`/api/projects/${id}`)).json() as import('../cloudScenes').CloudProject;
  const loaded = await cloudScenes.loadCloudScenes(id, project);
  editor().setProjectId(id);
  editor().loadScene(JSON.stringify(project.sceneData), { projectSet: 'own' });
  cloudScenes.openCloudScenes(loaded, editor().setScenes);
  await Promise.resolve();

  const list = () => sceneManager.loadProjectScenes(id);
  const idOf = (name: string) => editor().scenes.find((scene) => scene.name === name)!.id;
  const tab = {
    editor, idOf, list, cloudScenes,
    edit: (mark: string) => { engine = { ...engine, entities: level(mark).entities }; },
    shows: () => markOf(engine),
    marks: () => Object.fromEntries(list().scenes.map(({ name, data }) => [name, markOf(data)])),
    goTo: (name: string) => editor().switchScene(idOf(name)),
    tool: (name: string, args: Record<string, unknown>) => executeToolCall(name, args, editor()),
    here: () => { onlyHere.showScenesOnlyHere(id); return (JSON.parse(localStorage.getItem(`forge-scenes-only-here:v1:project:${id}`) ?? '[]') as Array<{ name: string; data: unknown }>).map(({ name, data }) => `${name}: ${markOf(data)}`); },
    save: async () => {
      const requestId = `save-${exports += 1}-${randomUUID()}`;
      let json = '';
      const listen = (event: Event) => {
        const { detail } = event as CustomEvent<{ json: string; requestId?: string }>;
        if (detail.requestId === requestId) ({ json } = detail);
      };
      window.addEventListener(wire.SCENE_EXPORTED_EVENT, listen);
      editor().saveToCloud(requestId);
      await vi.waitFor(() => expect(json).not.toBe(''));
      window.removeEventListener(wire.SCENE_EXPORTED_EVENT, listen);
      return cloudSave.saveSceneToCloud(id, 'Game', json);
    },
    /** What the dialog does, and then the reload. */
    openNewer: async (conflict: NonNullable<Awaited<ReturnType<typeof cloudSave.saveSceneToCloud>>['conflict']>) => {
      onlyHere.keepScenesHere(id, [conflict.mine]);
      projectSet.keepSetForLater(id);
      return openTab();
    },
    replace: (conflict: NonNullable<Awaited<ReturnType<typeof cloudSave.saveSceneToCloud>>['conflict']>) => cloudSave.replaceNewerSave(id, conflict.newest),
  };
  return tab;
}

const cloudMarks = async () => {
  const [{ scenes }] = await sql()`SELECT scenes FROM projects WHERE id = ${id}` as Array<{ scenes: { items: Array<{ name: string; version: string }> } }>;
  const rows = await sql()`SELECT version, data FROM project_scenes WHERE project_id = ${id}`;
  return Object.fromEntries(scenes.items.map(({ name, version }) => [name, markOf(rows.find((row) => row.version === version)?.data)]));
};
const stored = () => localStorage.getItem(`forge-project-scenes:v2:project:${id}`);

beforeAll(async () => { state.harness = await createTestHarness(); });
afterAll(async () => { await state.harness.close(); });
beforeEach(async () => {
  localStorage.clear();
  state.messages = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const [, , , projectId, , version] = url.split('/');
    const isPut = init.method === 'PUT';
    const request = new NextRequest(`http://localhost${url}`, { method: init.method ?? 'GET', ...(init.body ? { body: init.body as string } : {}) });
    return version === undefined
      ? (isPut ? PUT : GET)(request, { params: Promise.resolve({ id: projectId }) })
      : (isPut ? PUT_SCENE : GET_SCENE)(request, { params: Promise.resolve({ id: projectId, version }) });
  });
  await state.harness.truncateAll();
  state.userId = (await seedUser(sql(), { clerkId: 'clerk' })).id;
  id = randomUUID();
  await sql()`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${id}, ${state.userId}, 'Game', ${JSON.stringify(sceneFixture('Main'))}::jsonb)`;
  const tab = await openTab();
  tab.edit('main 1');
  tab.editor().createNewScene('Level 2');
  await tab.goTo('Level 2');
  tab.edit('level 1');
  expect(await tab.save()).toMatchObject({ ok: true });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Both have Level 2 open. B reworks it, goes to Main and saves. */
async function bothOnLevel2() {
  const b = await openTab();
  // Last, because the AI's tools import modules when they run, and get those of the tab that was opened last.
  const a = await openTab();
  b.edit('by B');
  await b.goTo('Main');
  expect(await b.save()).toMatchObject({ ok: true });
  expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'by B' });
  return { a, b };
}

describe('an older tab', () => {
  it('that is refused and opens the newer version finds its own scene as an offer', async () => {
    const { a } = await bothOnLevel2();
    a.edit('by A');
    const { conflict } = await a.save();
    expect(conflict).toBeDefined();
    const again = await a.openNewer(conflict!);
    expect(again.marks()).toEqual({ Main: 'main 1', 'Level 2': 'by B' });
    expect(again.here()).toEqual(['Level 2: by A']);
    expect(await again.save()).toMatchObject({ ok: true });
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'by B' });
  });

  it('that is refused and cancels leaves nothing for the other tab to save', async () => {
    const { a, b } = await bothOnLevel2();
    const before = stored();
    a.edit('by A');
    expect((await a.save()).conflict).toBeDefined();
    expect(stored()).toBe(before);
    expect(await b.save()).toMatchObject({ ok: true });
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'by B' });
  });

  it('cannot leave its scene, and keeps it', async () => {
    const { a, b } = await bothOnLevel2();
    const before = stored();
    a.edit('by A');
    await a.goTo('Main');
    expect(a.shows()).toBe('by A');
    expect(state.messages.join()).toContain('saved in another tab since you opened it here');
    expect(await a.tool('switch_scene', { sceneId: 'Main' })).toMatchObject({ success: false, error: expect.stringContaining('saved in another tab') });
    expect(a.shows()).toBe('by A');
    expect(stored()).toBe(before);
    await b.save();
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'by B' });
  });

  it.each([
    ['create a scene', (a: Tab) => a.editor().createNewScene('X'), 'create_scene', { name: 'X' }],
    ['delete a scene', (a: Tab) => a.editor().deleteScene(a.idOf('Main')), 'delete_scene', { sceneId: 'Main' }],
    ['copy a scene', (a: Tab) => a.editor().duplicateScene(a.idOf('Main')), 'duplicate_scene', { sceneId: 'Main' }],
    ['choose the start scene', (a: Tab) => a.editor().setStartScene(a.idOf('Level 2')), 'set_start_scene', { sceneId: 'Level 2' }],
    ['rename a scene', undefined, 'rename_scene', { sceneId: 'Main', name: 'X' }],
  ] as const)('cannot %s, by hand or through the AI, and says why', async (_what, byHand, tool, args) => {
    const { a } = await bothOnLevel2();
    const before = stored();
    if (byHand) {
      await byHand(a);
      expect(state.messages.join()).toContain('saved in another tab');
    }
    expect(await a.tool(tool, args)).toMatchObject({ success: false, error: expect.stringContaining('saved in another tab') });
    expect(stored()).toBe(before);
  });

  it('can replace the newer version when the author says so, and is up to date then', async () => {
    const { a, b } = await bothOnLevel2();
    a.edit('by A');
    a.replace((await a.save()).conflict!);
    expect(await a.save()).toMatchObject({ ok: true });
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'by A' });
    await a.goTo('Main');
    expect(a.shows()).toBe('main 1');
    // Now the other one is the older tab.
    expect((await b.save()).conflict).toBeDefined();
  });
});

describe('two tabs that are based on the same save', () => {
  it('each keep the scene that they have open, and nothing of the other is lost', async () => {
    const a = await openTab();
    const b = await openTab();
    b.edit('by B');
    await b.goTo('Main');
    a.edit('by A');
    // B's version is newer than what A has opened, so it is kept apart before A's takes its place.
    await a.goTo('Main');
    expect(a.marks()).toEqual({ Main: 'main 1', 'Level 2': 'by A' });
    expect(a.here()).toEqual(['Level 2: by B']);
    // B has Main open, although A went there last. It is Main that B stores.
    b.edit('main by B');
    await b.goTo('Level 2');
    expect(b.marks()).toEqual({ Main: 'main by B', 'Level 2': 'by A' });
  });

  it('one that has only looked at a scene does not put its old version back', async () => {
    const a = await openTab();
    const b = await openTab();
    b.edit('by B');
    await b.goTo('Main');
    await a.goTo('Main');
    expect(a.marks()).toEqual({ Main: 'main 1', 'Level 2': 'by B' });
    expect(a.here()).toEqual([]);
    expect(await b.save()).toMatchObject({ ok: true });
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'by B' });
  });

  it('one does not take its own version for the other\'s after storing it without a change', async () => {
    const a = await openTab();
    // This stores the open scene again, without a change, and stays in it.
    await a.editor().duplicateScene(a.idOf('Level 2'));
    a.edit('changed');
    await a.goTo('Main');
    expect(a.marks()).toMatchObject({ 'Level 2': 'changed' });
    expect(a.here()).toEqual([]);
  });

  it('a late answer does not take the list from the tab that has saved since', async () => {
    const a = await openTab();
    const b = await openTab();
    const real = globalThis.fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let isStored = () => {};
    const reached = new Promise<void>((resolve) => { isStored = resolve; });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const answer = await real(url, init);
      isStored();
      await held;
      return answer;
    });
    a.edit('by A');
    const late = a.save();
    await reached;
    vi.stubGlobal('fetch', real);
    b.edit('by B');
    b.replace((await b.save()).conflict!);
    expect(await b.save()).toMatchObject({ ok: true });
    release();
    expect(await late).toMatchObject({ ok: true });
    // B is up to date, and A is the older tab.
    await b.goTo('Main');
    expect(b.shows()).toBe('main 1');
    a.edit('later');
    expect((await a.save()).conflict).toBeDefined();
  });

  it('the number of the save never goes down', async () => {
    const a = await openTab();
    const session = a.cloudScenes.cloudSession(id)!;
    const { revision } = session;
    const before = stored();
    a.cloudScenes.rebaseOn(session, { revision: revision - 1, updatedAt: 0 });
    expect(session.revision).toBe(revision);
    expect(stored()).toBe(before);
  });

  it('a scene that the other one deleted comes back with what was open', async () => {
    const a = await openTab();
    const b = await openTab();
    await b.goTo('Main');
    b.editor().deleteScene(b.idOf('Level 2'));
    a.edit('by A');
    await a.goTo('Main');
    expect(a.marks()).toEqual({ Main: 'main 1', 'Level 2': 'by A' });
  });

  it('do not take the browser\'s list for the project when it was cleared', async () => {
    const a = await openTab();
    localStorage.clear();
    await a.goTo('Main');
    expect(state.messages.join()).toContain('no longer in this browser\'s storage');
    a.edit('later');
    expect(await a.save()).toMatchObject({ ok: true, message: expect.stringContaining('Only the open scene, "Level 2"') });
    expect(await cloudMarks()).toEqual({ Main: 'main 1', 'Level 2': 'later' });
  });
});

type Tab = Awaited<ReturnType<typeof openTab>>;
