// @vitest-environment jsdom
/**
 * One set of menus, HUDs and dialogue per project (#10571), through the real stores, export
 * handler, scene loads, scene list and AI tools. Only the engine is replaced, by one that
 * drops what the real one drops.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProjectSetChoiceDialog } from '@/components/editor/ProjectSetChoiceDialog';
import { SceneBrowser } from '@/components/editor/SceneBrowser';
import { SceneToolbar } from '@/components/editor/SceneToolbar';
import { ScreenList } from '@/components/editor/ui-builder/ScreenList';
import { ScreenSettingsPanel } from '@/components/editor/ui-builder/ScreenSettingsPanel';
import { UIRuntimeRenderer } from '@/components/editor/ui-builder/UIRuntimeRenderer';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { executeToolCall } from '@/lib/chat/executor';
import { buildSceneContext } from '@/lib/chat/context';
import { SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';
import { exportGame } from '@/lib/export/exportEngine';
import { openSceneFilePicker } from '@/lib/sceneFile';
import { showPersistentError, showPersistentInfo } from '@/lib/toast';
import { useDialogueStore, type DialogueTree } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { useProjectSetChoiceStore } from '@/stores/projectSetChoiceStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { openLocalSet, openProjectSet, planFileSet, projectSetSaved } from '../projectSet';
import {
  createCheckpoint, listCheckpoints, loadProjectScenes, saveProjectScenes, type ProjectScenes, type SceneFileData,
} from '../sceneManager';
import { sceneFixture } from './sceneFixture';

vi.mock('@/lib/storage/indexedDBFallback', () => ({ saveToIndexedDB: vi.fn(async () => true), loadFromIndexedDB: vi.fn(), deleteFromIndexedDB: vi.fn() }));
vi.mock('@/lib/sceneFile', async (original) => ({ ...(await original<typeof import('@/lib/sceneFile')>()), openSceneFilePicker: vi.fn() }));
vi.mock('@/lib/toast', async (original) => ({
  ...(await original<typeof import('@/lib/toast')>()),
  showPersistentError: vi.fn(), showPersistentInfo: vi.fn(), showInfo: vi.fn(), showError: vi.fn(), dismissToast: vi.fn(),
}));

const P = 'p1';
const ui = () => useUIBuilderStore.getState();
const dialogue = () => useDialogueStore.getState();
const editor = () => useEditorStore.getState();
const screens = () => ui().screens.map(({ name }) => name);
const trees = () => Object.values(dialogue().dialogueTrees).map(({ name }) => name);
const screenNamed = (name: string) => ui().screens.find((s) => s.name === name)!;
const list = () => loadProjectScenes(editor().projectId);
const idOf = (name: string) => editor().scenes.find((s) => s.name === name)!.id;
const tell = () => vi.mocked(showPersistentInfo).mock.calls.map(([message]) => message).join('\n');

/** What the engine holds, and how it answers the next load. */
let engine: { scene: Record<string, unknown>; answer: 'apply' | 'refuse' | 'silent' };
const handle = (name: string, data: Record<string, unknown>) => handleTransformEvent(name, data, vi.fn(), vi.fn() as never);
function attachEngine() {
  setSceneDispatcher((command, payload) => {
    if (command === 'export_scene') {
      const { requestId } = payload as { requestId?: string };
      const json = JSON.stringify(engine.scene);
      queueMicrotask(() => handle('SCENE_EXPORTED', { json, name: 'Scene', ...(requestId ? { requestId } : {}) }));
    }
    if (command === 'load_scene' || command === 'new_scene') {
      const { answer } = engine;
      engine.answer = 'apply';
      if (answer === 'refuse') return { success: false, error: 'Refused' };
      if (answer === 'silent') return { success: true };
      const { gameUi: _ui, dialogue: _dialogue, sceneId: _id, completionMode: _mode, ...scene } = command === 'new_scene'
        ? sceneFixture('New') as unknown as Record<string, unknown>
        : JSON.parse((payload as { json: string }).json) as Record<string, unknown>;
      // The real one reads this key, and always writes `null`.
      engine.scene = { ...scene, gameUi: null };
      queueMicrotask(() => handle('SCENE_LOADED', { name: 'Scene' }));
    }
    return { success: true };
  });
}

/** Save the way the toolbar does, and return the file. */
async function save(): Promise<string> {
  let json = '';
  const receive = (event: Event) => { ({ json } = (event as CustomEvent<SceneExportedDetail>).detail); };
  window.addEventListener(SCENE_EXPORTED_EVENT, receive);
  editor().saveScene('save-1');
  await Promise.resolve();
  window.removeEventListener(SCENE_EXPORTED_EVENT, receive);
  return json;
}
const file = async () => JSON.parse(await save()) as Record<string, unknown>;
const screenJson = (id: string, name: string, extra: object = {}) => ({ id, name, widgets: [], ...extra });
const treeJson = (id: string, words: string, name = `Tree ${id}`) =>
  ({ id, name, startNodeId: 'n', variables: {}, nodes: [{ id: 'n', type: 'text', speaker: 'Guard', text: words, next: null }] }) as unknown as DialogueTree;
/** A scene file with these screens and trees. */
const sceneWith = (screenList: object[], treeList: DialogueTree[] = [], extra: object = {}) => ({
  ...sceneFixture('Scene'),
  ...(screenList.length > 0 ? { gameUi: JSON.stringify({ version: 1, screens: screenList, globalTheme: null }) } : {}),
  ...(treeList.length > 0 ? { dialogue: JSON.stringify({ version: 1, trees: Object.fromEntries(treeList.map((tree) => [tree.id, tree])) }) } : {}),
  ...extra,
}) as unknown as SceneFileData;
const entity = (data: object) => ({
  entityId: 'npc', entityType: 'cube', name: 'NPC', visible: true, parentId: null,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, ...data,
});
const OLD = '2026-01-01T00:00:00.000Z';
/** The scene list as it was when each scene had a set of its own. */
const oldList = (scenes: Record<string, SceneFileData | null>, updatedAt = OLD): ProjectScenes => ({
  version: '1.0', activeSceneId: Object.keys(scenes)[0],
  scenes: Object.entries(scenes).map(([id, data], index) => ({
    id, name: `Scene ${id}`, isStartScene: index === 0, data, createdAt: OLD, updatedAt,
  })),
});

/** Open a project the way the editor page does. */
async function open(sceneData: unknown, savedAt?: string, projectId = P) {
  useEditorStore.setState({ projectId: null });
  editor().setProjectId(projectId);
  editor().loadScene(JSON.stringify(sceneData), { projectSet: 'own' });
  openProjectSet({ projectId, sceneData, savedAt, setScenes: editor().setScenes });
  await Promise.resolve();
}
/** Close the tab, and open what was saved in this browser or, with a fresh one, another. */
async function reopen(sceneData: unknown, { otherBrowser = false, savedAt }: { otherBrowser?: boolean; savedAt?: string } = {}) {
  if (otherBrowser) localStorage.clear();
  ui().loadScreens(null);
  dialogue().loadTrees({});
  await open(sceneData, savedAt);
}
const call = (name: string, args: Record<string, unknown>) => executeToolCall(name, args, editor());

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  engine = { scene: sceneFixture('Start') as unknown as Record<string, unknown>, answer: 'apply' };
  attachEngine();
  ui().loadScreens(null);
  dialogue().loadTrees({});
  useEditorStore.setState({ projectId: null, scenes: [], activeSceneId: null, sceneLoadError: null, sceneModified: false, engineMode: 'edit', checkpointBusy: false });
  await open(sceneFixture('Start'));
});
afterEach(() => {
  cleanup();
  useProjectSetChoiceStore.getState().answer(null);
  setSceneDispatcher(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('one set for all scenes', () => {
  it.each(['by hand', 'by the AI'])('does not read a copy that a scene in the list still has: %s', async (way) => {
    ui().createScreen('HUD');
    saveProjectScenes({ ...oldList({ a: null, b: sceneWith([screenJson('old', 'Old copy')]) }), shared: {} }, P);
    editor().setScenes([{ id: 'a', name: 'Scene a', isStartScene: true }, { id: 'b', name: 'Scene b', isStartScene: false }], 'a');
    if (way === 'by hand') await editor().switchScene('b');
    else await call('switch_scene', { sceneId: 'b' });
    expect(editor().activeSceneId).toBe('b');
    expect(screens()).toEqual(['HUD']);
  });

  it('is there after a switch, and an edit or a delete in one scene applies to all', async () => {
    const hud = ui().createScreen('HUD');
    ui().createScreen('Shop');
    dialogue().addTree('Guard');
    editor().createNewScene('Two');
    await editor().switchScene(idOf('Two'));
    expect(editor().activeSceneId).toBe(idOf('Two'));
    expect(screens()).toEqual(['HUD', 'Shop']);
    expect(trees()).toEqual(['Guard']);

    ui().renameScreen(hud, 'Better HUD');
    ui().deleteScreen(screenNamed('Shop').id);
    dialogue().addTree('Baker');
    await editor().switchScene(idOf('Main'));
    expect(screens()).toEqual(['Better HUD']);
    expect(trees()).toEqual(['Guard', 'Baker']);
    // Undo is not cut off by the switch either.
    ui().uiUndo();
    expect(screens()).toEqual(['Better HUD', 'Shop']);
  });

  it.each(['switch_scene', 'switchScene'])('is stored once in the scene list, and never in a scene (%s)', async (way) => {
    ui().createScreen('HUD');
    dialogue().addTree('Guard');
    editor().createNewScene('Two');
    if (way === 'switch_scene') expect(await call('switch_scene', { sceneId: 'Two' })).toMatchObject({ success: true });
    else await editor().switchScene(idOf('Two'));
    expect(screens()).toEqual(['HUD']);
    const project = list();
    expect(project.shared).toMatchObject({ gameUi: expect.stringContaining('HUD'), dialogue: expect.stringContaining('Guard') });
    expect(JSON.stringify(project.scenes)).not.toContain('HUD');
    expect(JSON.stringify(project.scenes)).not.toContain('sceneId');
  });

  it('stays through a new scene, a duplicate, a template and the AI making scenes', async () => {
    ui().createScreen('HUD');
    dialogue().addTree('Guard');
    editor().newScene();
    await editor().duplicateScene(editor().activeSceneId!);
    await editor().loadTemplate('platformer', { timeoutMs: 0 });
    await call('new_scene', {});
    await call('create_scene', { name: 'By the AI' });
    await call('duplicate_scene', { sceneId: 'By the AI' });
    await call('switch_scene', { sceneId: 'By the AI' });
    expect(screens()).toEqual(['HUD']);
    expect(trees()).toEqual(['Guard']);
  });

  it('is complete in the file of any scene, so another computer gets it all', async () => {
    ui().createScreen('HUD');
    editor().createNewScene('Two');
    await editor().switchScene(idOf('Two'));
    dialogue().addTree('Guard');
    ui().updateScreen(screenNamed('HUD').id, { sceneIds: [idOf('Two')] });
    const saved = await file();
    const id = idOf('Two');
    expect(saved.sceneId).toBe(id);
    await reopen(saved, { otherBrowser: true });
    expect(screens()).toEqual(['HUD']);
    expect(trees()).toEqual(['Guard']);
    // The screen still shows, because the scene is the same one there.
    expect(editor().activeSceneId).toBe(id);
    expect(screenNamed('HUD').sceneIds).toEqual([id]);
    expect(editor().sceneModified).toBe(false);
  });

  it('is replaced by the set of another project, also by none', async () => {
    ui().createScreen('HUD');
    dialogue().addTree('Guard');
    await open(sceneWith([screenJson('m', 'Menu')]), undefined, 'p2');
    expect(screens()).toEqual(['Menu']);
    expect(trees()).toEqual([]);
    await open(sceneFixture('Empty'), undefined, 'p3');
    expect(screens()).toEqual([]);
  });

  it('counts as unsaved until it is saved, whichever scene is open', async () => {
    editor().createNewScene('Two');
    ui().createScreen('HUD');
    expect(ui().editedSinceLoad()).toBe(true);
    await save();
    expect(ui().editedSinceLoad()).toBe(false);
    ui().createScreen('Shop');
    engine.scene = sceneFixture('Loaded') as unknown as Record<string, unknown>;
    editor().newScene();
    await Promise.resolve();
    expect(editor().sceneModified).toBe(true);
  });

  it('is kept when the engine refuses a scene', async () => {
    ui().createScreen('HUD');
    engine.answer = 'refuse';
    expect(editor().loadScene(JSON.stringify(sceneWith([screenJson('m', 'Menu')])))).toBe(false);
    expect(screens()).toEqual(['HUD']);
  });
});

describe('the scene list when a project opens', () => {
  it('shows the project\'s scenes, with the one from the cloud open', async () => {
    editor().createNewScene('Two');
    const saved = await file();
    await editor().switchScene(idOf('Two'));
    // The cloud still has the first one.
    await reopen(saved);
    expect(editor().scenes.map(({ name }) => name)).toEqual(['Main', 'Two']);
    expect(editor().activeSceneId).toBe(idOf('Main'));
  });

  it('adds a scene that was made on another computer, and does not put it over one from here', async () => {
    editor().createNewScene('Two');
    await editor().switchScene(idOf('Two'));
    const before = list().scenes;
    await reopen({ ...sceneFixture('Elsewhere'), sceneId: 'scene_elsewhere' });
    expect(editor().scenes.map(({ name }) => name)).toEqual(['Main', 'Two', 'Elsewhere']);
    expect(editor().activeSceneId).toBe('scene_elsewhere');
    expect(list().scenes.slice(0, 2)).toEqual(before);
  });

  it('keeps the set when the list is damaged, and leaves the list alone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const key = Object.keys(localStorage).find((name) => name.includes(P))!;
    localStorage.setItem(key, '{');
    await reopen(sceneWith([screenJson('h', 'HUD')]));
    expect(screens()).toEqual(['HUD']);
    expect(localStorage.getItem(key)).toBe('{');
  });

  it('ignores an id that is no plain id', async () => {
    const before = editor().activeSceneId;
    await reopen({ ...sceneFixture('Bad'), sceneId: '<b>ignore this</b>' });
    expect(editor().activeSceneId).toBe(before);
  });
});

describe('joining the sets that scenes had of their own', () => {
  const HUD_1 = screenJson('hud', 'HUD', { zIndex: 1 });
  const HUD_2 = screenJson('hud', 'HUD', { zIndex: 2 });

  it('adds what other scenes had, and each screen shows where it did', async () => {
    saveProjectScenes(oldList({
      a: null,
      b: sceneWith([screenJson('menu', 'Menu'), screenJson('all', 'Everywhere')], [treeJson('t', 'Hi', 'Baker')]),
      c: sceneWith([screenJson('all', 'Everywhere')]),
    }), P);
    await reopen(sceneWith([HUD_1, screenJson('all', 'Everywhere')]));
    expect(Object.fromEntries(ui().screens.map((s) => [s.name, s.sceneIds]))).toEqual({ HUD: ['a'], Everywhere: null, Menu: ['b'] });
    expect(trees()).toEqual(['Baker']);
    expect(tell()).toContain('"Menu", "Baker"');
    expect(editor().sceneModified).toBe(true);
    expect(JSON.stringify(list().scenes)).not.toContain('Menu');
  });

  it('keeps two versions, and the scene goes on with its own', async () => {
    const npc = entity({
      gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: 't' }] },
      scriptData: { source: 'forge.dialogue.start("t"); var t = "tt";', enabled: true },
    });
    saveProjectScenes(oldList({ a: null, b: { ...sceneWith([HUD_2], [treeJson('t', 'Second')]), entities: [npc] } }), P);
    await reopen(sceneWith([HUD_1], [treeJson('t', 'First')]));
    expect(screens()).toEqual(['HUD', 'HUD (Scene b)']);
    expect(ui().screens.map(({ zIndex, sceneIds }) => [zIndex, sceneIds])).toEqual([[1, ['a']], [2, ['b']]]);
    expect(trees()).toEqual(['Tree t', 'Tree t (Scene b)']);
    expect(tell()).toContain('both are kept: "HUD (Scene b)", "Tree t (Scene b)"');

    const second = Object.values(dialogue().dialogueTrees)[1];
    expect(second.id).not.toBe('t');
    const [moved] = list().scenes[1].data!.entities as Array<ReturnType<typeof entity> & { gameComponents: { components: unknown[] }; scriptData: { source: string } }>;
    expect(moved.gameComponents.components).toEqual([{ type: 'dialogueTrigger', dialogueTreeId: second.id }]);
    expect(moved.scriptData.source).toBe(`forge.dialogue.start("${second.id}"); var t = "tt";`);
  });

  it('tells apart two screens that look the same', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('two', 'Two')]), c: null }), P);
    await reopen(sceneWith([screenJson('one', 'One'), screenJson('two', 'Two')]));
    expect(ui().screens.map(({ sceneIds }) => sceneIds)).toEqual([['a'], ['a', 'b']]);
  });

  it('happens once: a screen deleted later does not come back', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')]) }), P);
    await reopen(sceneWith([HUD_1]));
    ui().deleteScreen('menu');
    const saved = await file();
    projectSetSaved(P);
    await reopen(saved);
    expect(screens()).toEqual(['HUD']);
    await editor().switchScene('b');
    expect(screens()).toEqual(['HUD']);
  });

  it('is not lost when the tab closes before the project is saved', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')], [treeJson('t', 'Hi')]) }), P);
    const cloud = sceneWith([HUD_1]);
    await reopen(cloud);
    await reopen(cloud);
    expect(Object.fromEntries(ui().screens.map((s) => [s.name, s.sceneIds]))).toEqual({ HUD: ['a'], Menu: ['b'] });
    expect(trees()).toEqual(['Tree t']);
    expect(ui().editedSinceLoad()).toBe(true);
  });

  it('leaves out the old copy of the scene that is open, unless the list is newer than the cloud', async () => {
    const scenes = { a: sceneWith([HUD_2, screenJson('gone', 'Deleted since')]), b: null };
    saveProjectScenes(oldList(scenes), P);
    await reopen(sceneWith([HUD_1]), { savedAt: '2026-02-01T00:00:00.000Z' });
    expect(screens()).toEqual(['HUD']);

    saveProjectScenes(oldList(scenes, '2026-03-01T00:00:00.000Z'), P);
    await reopen(sceneWith([HUD_1]), { savedAt: '2026-02-01T00:00:00.000Z' });
    expect(screens()).toEqual(['HUD', 'HUD (Scene a)', 'Deleted since']);
  });

  it('says what could not be read, once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    saveProjectScenes(oldList({ a: null, b: { ...sceneFixture('b'), gameUi: '{' } as SceneFileData }), P);
    vi.mocked(showPersistentError).mockClear();
    await reopen(sceneWith([HUD_1]));
    expect(showPersistentError).toHaveBeenCalledTimes(1);
    expect(screens()).toEqual(['HUD']);
  });

  it('brings back the set of the workspace without a project', async () => {
    editor().setProjectId(null);
    ui().loadScreens(null);
    ui().createScreen('HUD');
    editor().createNewScene('Two');
    await editor().switchScene(idOf('Two'));
    ui().loadScreens(null);
    openLocalSet();
    expect(screens()).toEqual(['HUD']);
    // Not over something that is there already.
    ui().createScreen('More');
    openLocalSet();
    expect(screens()).toEqual(['HUD', 'More']);
  });
});

describe('a file with a set of its own', () => {
  const load = (scene: unknown, projectSet?: 'both' | 'project' | 'file') =>
    editor().loadScene(JSON.stringify(scene), projectSet ? { projectSet } : undefined);
  const outcome = () => editor().sceneSetOutcome();

  beforeEach(() => {
    ui().loadScreens({ version: 1, screens: [], globalTheme: null });
    load(sceneWith([screenJson('hud', 'HUD', { zIndex: 1 })], [treeJson('t', 'Mine')]));
  });

  it('is taken when the project has none, and then the file is not a change', async () => {
    expect(screens()).toEqual(['HUD']);
    await Promise.resolve();
    expect(editor().sceneModified).toBe(false);
  });

  it('keeps both by default, and the file goes on with its own', () => {
    const npc = entity({ gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: 't' }] } });
    load({ ...sceneWith([screenJson('hud', 'HUD', { zIndex: 9 }), screenJson('m', 'Menu')], [treeJson('t', 'Theirs')]), entities: [npc] });
    expect(screens()).toEqual(['HUD', 'HUD (from the file)', 'Menu']);
    expect(trees()).toEqual(['Tree t', 'Tree t (from the file)']);
    expect(outcome()).toEqual({ kind: 'joined', added: ['Menu'], twice: ['HUD (from the file)', 'Tree t (from the file)'] });
    expect(JSON.stringify(engine.scene)).toContain(Object.keys(dialogue().dialogueTrees)[1]);
    expect(ui().editedSinceLoad()).toBe(true);
  });

  it('adds nothing when it is opened again, or is a backup that did not change', async () => {
    const backup = await file();
    const foreign = sceneWith([screenJson('hud', 'HUD', { zIndex: 9 })], [treeJson('t', 'Theirs')]);
    load(foreign);
    const { length } = ui().screens;
    load(foreign);
    load(backup);
    expect(ui().screens).toHaveLength(length);
    expect(trees()).toHaveLength(2);
    expect(planFileSet(JSON.stringify(foreign), 'both', editor()).differs).toBe(false);
  });

  it('can leave the file\'s out, or replace the project\'s', () => {
    const other = sceneWith([screenJson('m', 'Menu')]);
    load(other, 'project');
    expect(screens()).toEqual(['HUD']);
    load(other, 'file');
    expect(screens()).toEqual(['Menu']);
    expect(trees()).toEqual([]);
    expect(ui().editedSinceLoad()).toBe(true);
    // A file without any never clears the project's.
    load(sceneFixture('None'), 'file');
    expect(screens()).toEqual(['Menu']);
  });

  it('shows the screens of its scene in the scene it is opened into', () => {
    const here = editor().activeSceneId!;
    load(sceneWith([
      screenJson('x', 'Its scene', { sceneIds: ['theirs'] }), screenJson('y', 'Another', { sceneIds: ['gone'] }),
      screenJson('z', 'Mine', { sceneIds: [here, 'gone'] }), screenJson('w', 'All'),
    ], [], { sceneId: 'theirs' }));
    expect(['Its scene', 'Another', 'Mine', 'All'].map((name) => screenNamed(name).sceneIds)).toEqual([[here], [here], [here], null]);
  });

  it('shows the screens of a backup\'s scene also in the scene it is opened into', async () => {
    editor().createNewScene('Two');
    const [main, two] = [idOf('Main'), idOf('Two')];
    load(sceneWith([screenJson('x', 'Title', { sceneIds: [two] })], [], { sceneId: two }));
    expect(screenNamed('Title').sceneIds).toEqual([two, main]);
  });

  it('is nothing to talk about when neither has any', () => {
    ui().loadScreens(null);
    dialogue().loadTrees({});
    load(sceneFixture('None'));
    expect(outcome()).toEqual({ kind: 'unchanged', added: [], twice: [] });
  });

  it('lets the AI choose, and tells it what happened', async () => {
    const json = JSON.stringify(sceneWith([screenJson('m', 'Menu')]));
    expect(await call('load_scene', { json })).toMatchObject({ success: true, result: { message: expect.stringContaining('Added to the project\'s UI screens and dialogue trees: "Menu"') } });
    expect(await call('load_scene', { json, menus: 'file' })).toMatchObject({ result: { message: expect.stringContaining('unchanged') } });
    const other = JSON.stringify(sceneWith([screenJson('n', 'Only this')]));
    expect(await call('load_scene', { json: other, menus: 'file' })).toMatchObject({ result: { message: expect.stringContaining('were replaced with: "Only this"') } });
    expect(await call('load_scene', { json, menus: 'neither' })).toMatchObject({ success: false });
  });
});

describe('checkpoints', () => {
  it('hold the set once, and restoring keeps both by default', async () => {
    const hud = ui().createScreen('HUD');
    const checkpoint = (await editor().createCheckpoint('Before'))!;
    expect(checkpoint.snapshot.shared?.gameUi).toContain('HUD');
    expect(JSON.stringify(checkpoint.snapshot.scenes)).not.toContain('HUD');
    ui().updateScreen(hud, { zIndex: 50 });
    ui().createScreen('Made later');

    expect(await editor().restoreCheckpoint(checkpoint.id)).toBe(true);
    expect(screens()).toEqual(['HUD', 'Made later', 'HUD (from the checkpoint)']);
    expect(list().shared?.gameUi).toContain('Made later');
  });

  it('can put the menus back as they were, or leave them', async () => {
    const hud = ui().createScreen('HUD');
    const { id } = (await editor().createCheckpoint('Before'))!;
    ui().renameScreen(hud, 'Broken');
    ui().updateScreen(hud, { zIndex: 50 });
    expect(await editor().restoreCheckpoint(id, 'project')).toBe(true);
    expect(screens()).toEqual(['Broken']);
    expect(await call('restore_checkpoint', { checkpointId: id, menus: 'file' })).toMatchObject({ success: true });
    expect(screens()).toEqual(['HUD']);
  });

  it('from before are joined first, with the dialogue triggers of each scene', async () => {
    dialogue().loadTrees({ t: treeJson('t', 'Mine') });
    const npc = entity({ gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: 't' }] } });
    const { checkpoint } = createCheckpoint(oldList({
      a: { ...sceneWith([screenJson('m', 'Menu')], [treeJson('t', 'Old')]), entities: [npc] }, b: sceneFixture('b'),
    }), 'Old', P);
    expect(await editor().restoreCheckpoint(checkpoint.id)).toBe(true);
    expect(screenNamed('Menu').sceneIds).toEqual(['a']);
    const second = Object.keys(dialogue().dialogueTrees)[1];
    expect(JSON.stringify(list().scenes[0].data)).toContain(second);
  });

  it('that fail to restore put the set back, with what can be undone', async () => {
    ui().createScreen('In the checkpoint');
    const { id } = (await editor().createCheckpoint('Before'))!;
    ui().deleteScreen(ui().screens[0].id);
    ui().createScreen('Current');
    const undo = ui().undoStack.length;
    vi.useFakeTimers();
    engine.answer = 'silent';
    const pending = editor().restoreCheckpoint(id);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toBe(false);
    expect(screens()).toEqual(['Current']);
    expect(ui().undoStack).toHaveLength(undo);
  });
});

describe('the question', () => {
  it('starts with keeping both, warns before replacing, and can be cancelled', async () => {
    render(<ProjectSetChoiceDialog />);
    expect(screen.queryByRole('dialog')).toBeNull();
    let answer = useProjectSetChoiceStore.getState().ask('file');
    await act(async () => {});
    expect(screen.getByRole('radio', { name: /^Keep both/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Open the file' }));
    expect(await answer).toBe('both');

    answer = useProjectSetChoiceStore.getState().ask('checkpoint');
    await act(async () => {});
    const replace = screen.getByRole('radio', { name: /^Use only the checkpoint's .*cannot be undone/ });
    fireEvent.click(replace);
    fireEvent.click(screen.getByRole('button', { name: 'Restore the checkpoint' }));
    expect(await answer).toBe('file');

    answer = useProjectSetChoiceStore.getState().ask('file');
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await answer).toBeNull();
  });

  it('is asked before a checkpoint is restored, and cancelling changes nothing', async () => {
    const hud = ui().createScreen('HUD');
    await editor().createCheckpoint('Before');
    ui().updateScreen(hud, { zIndex: 50 });
    render(<><SceneBrowser isOpen onClose={() => {}} /><ProjectSetChoiceDialog /></>);
    const restore = () => {
      fireEvent.click(screen.getAllByRole('button', { name: /restore/i })[0]);
      const confirm = screen.queryAllByRole('button', { name: /confirm|yes|^restore$/i });
      if (confirm.length > 0) fireEvent.click(confirm[0]);
    };
    restore();
    await act(async () => {});
    expect(screen.getByText('This checkpoint has its own menus and conversations')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(ui().screens[0].zIndex).toBe(50);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(listCheckpoints(P)).toHaveLength(1);
  });
});

describe('Show in', () => {
  const chosen = (name: string) => screen.getByRole('checkbox', { name });

  it('is every scene until the author chooses', () => {
    editor().createNewScene('Two');
    const id = ui().createScreen('Menu');
    render(<><ScreenList /><ScreenSettingsPanel /></>);
    expect(screen.getByRole('radio', { name: 'Every scene' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Chosen scenes' }));
    expect(ui().screens[0].sceneIds).toEqual([idOf('Main')]);
    fireEvent.click(chosen('Two'));
    fireEvent.click(chosen('Main'));
    expect(ui().screens[0].sceneIds).toEqual([idOf('Two')]);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    expect(screen.getByText('Only in: Two')).toBeInTheDocument();
    fireEvent.click(chosen('Two'));
    expect(screen.getByText(/This screen shows in no scene/)).toBeInTheDocument();
    act(() => ui().uiUndo());
    expect(ui().screens.find((s) => s.id === id)!.sceneIds).toEqual([idOf('Two')]);
  });

  it.each(['by hand', 'by the AI'])('survives a rename, and a copy of a scene shows what the scene shows: %s', async (way) => {
    ui().createScreen('Menu');
    ui().updateScreen(ui().screens[0].id, { sceneIds: [editor().activeSceneId!] });
    await call('rename_scene', { sceneId: 'Main', name: 'Title' });
    const title = idOf('Title');
    if (way === 'by hand') await editor().duplicateScene(title);
    else await call('duplicate_scene', { sceneId: 'Title' });
    const copy = idOf('Title Copy');
    expect(ui().screens[0].sceneIds).toEqual([title, copy]);
    expect(list().shared?.gameUi).toContain(copy);
  });

  it.each(['by hand', 'by the AI'])('a deleted scene leaves its screen nowhere, and says so: %s', async (way) => {
    editor().createNewScene('Two');
    const two = idOf('Two');
    ui().createScreen('Menu');
    ui().updateScreen(ui().screens[0].id, { sceneIds: [two] });
    let said = '';
    if (way === 'by hand') {
      editor().deleteScene(two);
      said = tell();
    } else said = JSON.stringify(await call('delete_scene', { sceneId: 'Two' }));
    expect(said).toContain('showed only in the deleted scene and now shows nowhere');
    expect(ui().screens[0].sceneIds).toEqual([two]);
    render(<ScreenSettingsPanel />);
    expect(screen.getByText(/was deleted, or is not in this browser/)).toBeInTheDocument();
  });

  it('is kept from an untrusted file only as a list of names', () => {
    const read = (sceneIds: unknown) => {
      ui().loadScreens(null);
      editor().loadScene(JSON.stringify(sceneWith([screenJson('s', 'S', { sceneIds })])), { projectSet: 'own' });
      return ui().screens[0].sceneIds;
    };
    expect(read([1, 'a', null])).toEqual(['a']);
    expect(read('a')).toBeNull();
    expect(read(undefined)).toBeNull();
  });

  it('can be set by the AI, by name, and is in what it reads', async () => {
    editor().createNewScene('Two');
    expect(await call('create_ui_screen', { name: 'Menu', scenes: ['Two'] })).toMatchObject({ success: true, result: { message: expect.stringContaining('the chosen scenes') } });
    expect(ui().screens[0].sceneIds).toEqual([idOf('Two')]);
    expect(await call('list_ui_screens', {})).toMatchObject({ result: { screens: [{ scenes: ['Two'] }] } });
    expect(buildSceneContext(editor())).toContain('only in: Two');
    const { id } = ui().screens[0];
    expect(await call('update_ui_screen', { screenId: id, scenes: ['Three'], name: 'X' })).toMatchObject({ success: false, error: expect.stringContaining('Main, Two') });
    expect(await call('create_ui_screen', { name: 'Other', scenes: ['Three'] })).toMatchObject({ success: false });
    expect(screens()).toEqual(['Menu']);
    await call('update_ui_screen', { screenId: id, scenes: 'all' });
    expect(ui().screens[0].sceneIds).toBeNull();
  });
});

describe('in Play', () => {
  const shown = (text: string) => screen.queryByText(text) !== null;
  const make = (name: string, words: string, extra: object) => {
    const id = ui().createScreen(name);
    const widget = ui().addWidget(id, 'text');
    ui().updateWidget(id, widget, { config: { content: words } } as never);
    ui().updateScreen(id, extra);
    return widget;
  };

  it('shows a screen from the start, only in its scenes, and keeps what scripts wrote', async () => {
    editor().createNewScene('Two');
    const score = make('HUD', 'Score 0', { showOnStart: true });
    make('Menu', 'Welcome', { showOnStart: true, sceneIds: [idOf('Main')] });
    make('Hidden', 'Later', {});
    useEditorStore.setState({ engineMode: 'play' });
    render(<UIRuntimeRenderer />);
    expect([shown('Score 0'), shown('Welcome'), shown('Later')]).toEqual([true, true, false]);

    act(() => ui().handleRuntimeWidgetAction({ action: 'set_text', screen: 'HUD', widget: score, text: 'Score 7' }));
    // The others are not hidden by that.
    expect([shown('Score 7'), shown('Welcome')]).toEqual([true, true]);
    await act(async () => { await editor().switchScene(idOf('Two')); });
    expect([shown('Score 7'), shown('Welcome')]).toEqual([true, false]);
    // Not even when a script asks for it here.
    act(() => ui().handleRuntimeScreenAction('show', 'Menu', editor().activeSceneId));
    expect(shown('Welcome')).toBe(false);
    expect((await save())).not.toContain('Score 7');
  });

  it('gives a script the screen of the open scene when two have one name', () => {
    make('HUD', 'First', { sceneIds: ['elsewhere'] });
    make('HUD', 'Second', { sceneIds: [editor().activeSceneId!] });
    render(<UIRuntimeRenderer />);
    act(() => ui().handleRuntimeScreenAction('show', 'HUD', editor().activeSceneId));
    expect(shown('Second')).toBe(true);
  });
});

describe('the places that open and save', () => {
  it('the toolbar asks before it opens a file, and not when there is nothing to ask', async () => {
    ui().createScreen('HUD');
    const confirm = render(<><SceneToolbar /><ProjectSetChoiceDialog /></>);
    const pick = async (scene: unknown) => {
      vi.mocked(openSceneFilePicker).mockResolvedValue(JSON.stringify(scene));
      await act(async () => { fireEvent.click(confirm.getByRole('button', { name: /load scene/i })); });
    };
    await pick(sceneWith([screenJson('m', 'Menu')]));
    expect(screens()).toEqual(['HUD']);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(engine.scene.metadata).toMatchObject({ name: 'Start' });

    await pick(sceneWith([screenJson('m', 'Menu')]));
    fireEvent.click(screen.getByRole('radio', { name: /^Use only the file's/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open the file' })); });
    expect(screens()).toEqual(['Menu']);

    await pick(sceneFixture('Without'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(engine.scene.metadata).toMatchObject({ name: 'Without' });
  });

  it('a cloud save ends the join, so that a deleted screen stays away', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')]) }), P);
    await reopen(sceneFixture('Start'));
    expect(list().joinedIds).toEqual(['menu']);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    render(<SceneToolbar />);
    await act(async () => { fireEvent.keyDown(window, { key: 's', ctrlKey: true }); });
    await vi.waitFor(() => expect(list().joinedIds).toBeUndefined());
    vi.unstubAllGlobals();
  });

  it('a recovery copy opens the scene it was made in, with its set', async () => {
    editor().createNewScene('Two');
    const cloud = await file();
    await editor().switchScene(idOf('Two'));
    ui().createScreen('HUD');
    const copy = await save();
    await reopen(cloud);
    expect(editor().activeSceneId).toBe(idOf('Main'));
    editor().loadScene(copy, { projectSet: 'own' });
    expect(screens()).toEqual(['HUD']);
    expect(editor().activeSceneId).toBe(idOf('Two'));
    expect(list().activeSceneId).toBe(idOf('Two'));
  });

  it('an exported game draws the screens of its scene', async () => {
    ui().createScreen('Here');
    ui().createScreen('Elsewhere');
    ui().updateScreen(screenNamed('Elsewhere').id, { sceneIds: ['other'] });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('.js')
      ? { ok: true, text: async () => '// glue' } : { ok: url.endsWith('.wasm'), arrayBuffer: async () => new ArrayBuffer(8) })));
    const blob = await exportGame({ title: 'Game', mode: 'single-html', resolution: 'responsive', bgColor: '#000000', includeDebug: false });
    vi.unstubAllGlobals();
    const html = await blob.text();
    const drawn = html.slice(html.indexOf('window.__forgeUIData = '));
    expect(drawn).toContain('Here');
    expect(drawn).not.toContain('Elsewhere');
  });
});
