// @vitest-environment jsdom
/**
 * One set of menus, HUDs and dialogue per project (#10571), through the real stores, export
 * handler, scene loads, scene list and AI tools. Only the engine is replaced, by one that
 * drops what the real one drops.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AutoSaveRecovery } from '@/components/editor/AutoSaveRecovery';
import { DialogueTreeEditor } from '@/components/editor/DialogueTreeEditor';
import { EarlierSetsOffer } from '@/components/editor/EarlierSetsOffer';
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
import { showError, showPersistentError, showPersistentInfo } from '@/lib/toast';
import { useDialogueStore, type DialogueTree } from '@/stores/dialogueStore';
import { recoveryProjectOpening } from '@/lib/storage/autoSave';
import { useEditorStore } from '@/stores/editorStore';
import { useProjectSetChoiceStore } from '@/stores/projectSetChoiceStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { openLocalSet, openProjectSet, planCheckpointSet, planFileSet, rememberAddedSets } from '../projectSet';
import { withOwnScreensOnly } from '../sceneSetKeys';
import {
  createCheckpoint, listCheckpoints, loadProjectScenes, saveCurrentSceneData, saveProjectScenes, type ProjectScenes, type SceneFileData,
} from '../sceneManager';
import { sceneFixture } from './sceneFixture';

const idb = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/storage/indexedDBFallback', () => ({
  saveToIndexedDB: vi.fn(async (key: string, value: string) => { idb.set(key, value); return true; }),
  loadFromIndexedDB: vi.fn(async (key: string) => idb.get(key) ?? null),
  deleteFromIndexedDB: vi.fn(async (key: string) => { idb.delete(key); }),
}));
vi.mock('@/hooks/useEngine', async (original) => ({ ...(await original<typeof import('@/hooks/useEngine')>()), getWasmModule: () => ({}) }));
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
async function open(sceneData: unknown, projectId = P) {
  useEditorStore.setState({ projectId: null });
  recoveryProjectOpening();
  editor().setProjectId(projectId);
  editor().loadScene(JSON.stringify(sceneData), { deferUntilEngineAttaches: true, projectSet: 'own' });
  openProjectSet({ projectId, sceneData, setScenes: editor().setScenes });
  await Promise.resolve();
}
/** Close the tab, and open what was saved in this browser or, with a fresh one, another. */
async function reopen(sceneData: unknown, { otherBrowser = false }: { otherBrowser?: boolean } = {}) {
  if (otherBrowser) localStorage.clear();
  ui().loadScreens(null);
  dialogue().loadTrees({});
  await open(sceneData);
}
const call = (name: string, args: Record<string, unknown>) => executeToolCall(name, args, editor());

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  idb.clear();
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
    await open(sceneWith([screenJson('m', 'Menu')]), 'p2');
    expect(screens()).toEqual(['Menu']);
    expect(trees()).toEqual([]);
    await open(sceneFixture('Empty'), 'p3');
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

describe('what scenes had of their own before', () => {
  const HUD_1 = screenJson('hud', 'HUD', { zIndex: 1 });
  const HUD_2 = screenJson('hud', 'HUD', { zIndex: 2 });
  const add = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Add to this project: ${name}` }));
  const offered = () => screen.queryAllByRole('listitem').map((item) => item.textContent);

  it('is never added by opening the project, and is offered with its scene', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')], [treeJson('t', 'Hi', 'Baker')]), c: sceneWith([HUD_1]) }), P);
    await reopen(sceneWith([HUD_1]));
    expect(screens()).toEqual(['HUD']);
    expect(trees()).toEqual([]);
    expect(ui().editedSinceLoad()).toBe(false);
    expect(tell()).toContain('"Menu", "Baker"');

    render(<EarlierSetsOffer />);
    expect(offered()).toEqual(['Scene b Menu, BakerAdd to this project']);
    add('Scene b');
    expect(screenNamed('Menu').sceneIds).toEqual(['b']);
    expect(trees()).toEqual(['Baker']);
    expect(offered()).toEqual([]);
    expect(screen.getByRole('status').textContent).toBe('Added. Screens show in "Scene b".');
    expect(ui().editedSinceOpen()).toBe(true);
    // What scene c had is what the project has, so it is not kept a second time.
    expect(list().earlierSets?.map(({ sceneId }) => sceneId)).toEqual(['b']);
  });

  it('is offered again when the tab was closed before the project was saved, and not after a save', async () => {
    const npc = entity({ gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: 't' }] } });
    saveProjectScenes(oldList({ a: null, b: { ...sceneWith([HUD_2], [treeJson('t', 'Second')]), entities: [npc] } }), P);
    const cloud = sceneWith([HUD_1], [treeJson('t', 'First')], { sceneId: 'a' });
    await reopen(cloud);
    const view = render(<EarlierSetsOffer />);
    add('Scene b');
    expect(offered()).toEqual([]);

    // The scene names the second conversation from now on, so it has to come back under the same id.
    await reopen(cloud);
    expect(screens()).toEqual(['HUD']);
    expect(offered()).toHaveLength(1);
    add('Scene b');
    expect(screens()).toEqual(['HUD', 'HUD (Scene b)']);
    expect(screenNamed('HUD (Scene b)').standsFor).toEqual([{ sceneId: 'b', id: 'hud', name: 'HUD' }]);
    const second = Object.keys(dialogue().dialogueTrees)[1];
    expect(JSON.stringify(list().scenes[1].data)).toContain(second);

    view.unmount();
    const saved = await file();
    const stored = rememberAddedSets(P);
    expect(list().earlierSets).toHaveLength(1);
    stored();
    expect(list().earlierSets).toEqual([]);
    ui().deleteScreen(screenNamed('HUD (Scene b)').id);
    render(<EarlierSetsOffer />);
    expect(offered()).toEqual([]);
    await reopen(saved);
    expect(screens()).toEqual(['HUD', 'HUD (Scene b)']);
    expect(offered()).toEqual([]);
  });

  it('stays in the browser when it was added after the save had begun', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')]), c: sceneWith([screenJson('shop', 'Shop')]) }), P);
    await reopen(sceneWith([HUD_1], [], { sceneId: 'a' }));
    render(<EarlierSetsOffer />);
    add('Scene b');
    const stored = rememberAddedSets(P);
    add('Scene c');
    stored();
    expect(list().earlierSets?.map(({ sceneId }) => sceneId)).toEqual(['c']);
    // The author does not want it after all. It is not offered at once again.
    act(() => ui().deleteScreen('shop'));
    expect(offered()).toEqual([]);
  });

  it('leaves the open scene with the project\'s version, and warns that both can show', async () => {
    saveProjectScenes(oldList({ a: sceneWith([HUD_2]), b: null }), P);
    await reopen(sceneWith([HUD_1], [], { sceneId: 'a' }));
    render(<EarlierSetsOffer />);
    expect(offered()[0]).toContain('Both can show on top of each other');
    add('Scene a');
    expect(screenNamed('HUD (Scene a)')).toMatchObject({ sceneIds: ['a'], standsFor: [] });
  });

  it('leaves the scene that the project was opened in alone, also when another one is open by now', async () => {
    const npc = entity({ gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: 't' }] } });
    const old = { ...sceneWith([HUD_2], [treeJson('t', 'Old')]), entities: [npc] };
    const cloud = { ...sceneWith([HUD_1], [treeJson('t', 'Now')], { sceneId: 'a' }), entities: [npc] };
    saveProjectScenes(oldList({ a: old, b: null }), P);
    await reopen(cloud);
    await editor().switchScene('b');
    render(<EarlierSetsOffer />);
    add('Scene a');
    expect(screenNamed('HUD (Scene a)')).toMatchObject({ sceneIds: ['a'], standsFor: [] });
    expect(JSON.stringify(list().scenes[0].data)).toContain('"dialogueTreeId":"t"');
    // Also when the project is opened in another scene the next time.
    await reopen({ ...cloud, sceneId: 'b' });
    add('Scene a');
    expect(screenNamed('HUD (Scene a)').standsFor).toEqual([]);
    expect(JSON.stringify(list().scenes[0].data)).toContain('"dialogueTreeId":"t"');
    await editor().switchScene('a');
    act(() => ui().handleRuntimeScreenAction('show', 'HUD', 'a'));
    expect(ui().runtimeScreens?.filter(({ visible }) => visible).map(({ name }) => name)).toEqual(['HUD']);
  });

  it('gives every scene that had the same conversation its new id, also after a closed tab', async () => {
    const npc = entity({ gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: 't' }] } });
    const scene = (words: string, ...more: DialogueTree[]) => ({ ...sceneWith([], [treeJson('t', words), ...more]), entities: [npc] });
    const cloud = sceneWith([HUD_1], [treeJson('t', 'Project')], { sceneId: 'a' });
    saveProjectScenes(oldList({ a: null, b: scene('Theirs'), c: scene('Theirs', treeJson('u', 'Only c')), d: scene('Another') }), P);
    await reopen(cloud);
    render(<EarlierSetsOffer />);
    add('Scene b');
    const trigger = (index: number) => /"dialogueTreeId":"([^"]+)"/.exec(JSON.stringify(list().scenes[index].data))![1];
    expect(Object.keys(dialogue().dialogueTrees)).toEqual(['t', trigger(1)]);
    expect([trigger(2), trigger(3)]).toEqual([trigger(1), 't']);

    // Whichever is added after that, and whether or not the other is, the trigger finds it.
    for (const names of [['Scene c'], ['Scene b'], ['Scene b', 'Scene c']]) {
      await reopen(cloud);
      expect(trees()).toEqual(['Tree t']);
      names.forEach(add);
      expect(dialogue().dialogueTrees[trigger(1)]).toMatchObject({ name: 'Tree t (Scene b)' });
      expect(trees().filter((name) => name.startsWith('Tree t'))).toHaveLength(2);
    }
  });

  it('shows in every scene that had the same screen, and is offered once', async () => {
    const menu = sceneWith([screenJson('menu', 'Menu')]);
    saveProjectScenes(oldList({ a: null, b: menu, c: menu }), P);
    await reopen(sceneWith([HUD_1], [], { sceneId: 'a' }));
    render(<EarlierSetsOffer />);
    add('Scene b');
    expect(screenNamed('Menu').sceneIds).toEqual(['b', 'c']);
    expect(offered()).toEqual([]);
  });

  it('shows in every scene when its own was deleted, and says so before', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')]) }), P);
    await reopen(sceneWith([HUD_1], [], { sceneId: 'a' }));
    editor().deleteScene('b');
    render(<EarlierSetsOffer />);
    expect(offered()[0]).toContain('This scene is not in the project, so its screens will show in every scene');
    add('Scene b');
    expect(screenNamed('Menu').sceneIds).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Added. Screens show in every scene.');
  });

  it('is not offered later for having matched when the project was opened', async () => {
    saveProjectScenes(oldList({ a: sceneWith([HUD_1]), b: null }), P);
    await reopen(sceneWith([HUD_1], [], { sceneId: 'a' }));
    ui().updateScreen('hud', { zIndex: 7 });
    render(<EarlierSetsOffer />);
    expect(offered()).toEqual([]);
  });

  it('that cannot be read is kept, and reported once', async () => {
    saveProjectScenes(oldList({ a: null, b: { ...sceneFixture('B'), gameUi: '{broken' } as unknown as SceneFileData }), P);
    await reopen(sceneWith([HUD_1], [], { sceneId: 'a' }));
    expect(tell()).toContain('cannot be read, so they are not offered: "Scene b"');
    vi.mocked(showPersistentInfo).mockClear();
    await reopen(sceneWith([HUD_1], [], { sceneId: 'a' }));
    expect(tell()).toBe('');
    expect(list().earlierSets).toMatchObject([{ gameUi: '{broken' }]);
  });

  it('keeps the focus in the offer', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('m', 'M')]), c: sceneWith([screenJson('n', 'N')]) }), P);
    await reopen(sceneWith([HUD_1], [], { sceneId: 'a' }));
    render(<EarlierSetsOffer />);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    const link = screen.getByRole('button', { name: 'Show menus and conversations from other scenes' });
    expect(document.activeElement).toBe(link);
    fireEvent.click(link);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add to this project: Scene b' }));
    add('Scene b');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add to this project: Scene c' }));
    add('Scene c');
    expect(document.activeElement).toBe(screen.getByRole('status'));
  });

  it('is offered in the UI Builder\'s neighbour, the Dialogue Editor, too, and can wait', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')]) }), P);
    await reopen(sceneWith([HUD_1]));
    render(<DialogueTreeEditor />);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(offered()).toEqual([]);
    vi.mocked(showPersistentInfo).mockClear();
    await reopen(sceneWith([HUD_1]));
    expect(showPersistentInfo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show menus and conversations from other scenes' }));
    expect(offered()).toEqual(['Scene b MenuAdd to this project']);
  });

  it('is not lost when the author leaves the scene before deciding', async () => {
    saveProjectScenes(oldList({ a: sceneWith([HUD_2]), b: null }), P);
    await reopen({ ...sceneWith([HUD_1]), sceneId: 'a' });
    await editor().switchScene('b');
    await editor().switchScene('a');
    render(<EarlierSetsOffer />);
    expect(offered()).toEqual([expect.stringMatching(/^Scene a HUD \(Scene a\)/)]);
  });

  it('is kept apart by any save, and through the restore of a checkpoint', async () => {
    const old = oldList({ a: sceneWith([screenJson('menu', 'Menu')]), b: null });
    expect(saveCurrentSceneData(old, sceneFixture('Now')).earlierSets).toMatchObject([{ sceneId: 'a', gameUi: expect.stringContaining('Menu') }]);
    const { id } = (await editor().createCheckpoint('Before'))!;
    saveProjectScenes({ ...list(), earlierSets: [{ sceneId: 'a', sceneName: 'Scene a', gameUi: (old.scenes[0].data as unknown as { gameUi: string }).gameUi }] }, P);
    expect(await editor().restoreCheckpoint(id)).toBe(true);
    render(<EarlierSetsOffer />);
    expect(offered()).toEqual([expect.stringMatching(/^Scene a Menu/)]);
  });

  it('keeps two versions, and the scene goes on with its own', async () => {
    const npc = entity({
      gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: 't' }] },
      scriptData: { source: 'forge.dialogue.start("t"); var t = "tt"; other("t");', enabled: true },
    });
    saveProjectScenes(oldList({ a: null, b: { ...sceneWith([HUD_2], [treeJson('t', 'Second')]), entities: [npc] } }), P);
    await reopen(sceneWith([HUD_1], [treeJson('t', 'First')], { sceneId: 'a' }));
    render(<EarlierSetsOffer />);
    add('Scene b');
    expect(screens()).toEqual(['HUD', 'HUD (Scene b)']);
    expect(trees()).toEqual(['Tree t', 'Tree t (Scene b)']);
    // One word in the script could be anything, so it is left alone, and the author is told.
    expect(screen.getByRole('status').textContent).toContain('Check the scripts of that scene');
    const second = Object.values(dialogue().dialogueTrees)[1];
    const [moved] = list().scenes[1].data!.entities as Array<{ gameComponents: { components: unknown[] }; scriptData: { source: string } }>;
    expect(moved.gameComponents.components).toEqual([{ type: 'dialogueTrigger', dialogueTreeId: second.id }]);
    expect(moved.scriptData.source).toBe(`forge.dialogue.start("${second.id}"); var t = "tt"; other("t");`);
  });

  it('changes nothing when the browser cannot store it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')]) }), P);
    await reopen(sceneWith([HUD_1]));
    render(<EarlierSetsOffer />);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    add('Scene b');
    full.mockRestore();
    expect(screens()).toEqual(['HUD']);
    expect(offered()).toHaveLength(1);
    expect(showError).toHaveBeenCalledTimes(1);
  });

  // The second computer still has a list from before. The first has deleted a screen since.
  it('does not bring back a screen that was deleted on another computer', async () => {
    ui().loadScreens(null);
    ui().createScreen('Kept');
    const cloud = await file();
    localStorage.clear();
    saveProjectScenes(oldList({ a: sceneWith([screenJson('gone', 'Deleted there')]), b: null }), P);
    await reopen(cloud);
    expect(screens()).toEqual(['Kept']);
    expect(await save()).not.toContain('Deleted there');
  });

  it('brings back the set of the workspace without a project, and not another project\'s', async () => {
    editor().setProjectId(null);
    ui().loadScreens(null);
    ui().createScreen('HUD');
    editor().createNewScene('Two');
    await editor().switchScene(idOf('Two'));
    await open(sceneWith([screenJson('m', 'Menu')]), 'p2');
    editor().setProjectId(null);
    openLocalSet(editor().setScenes);
    expect(screens()).toEqual(['HUD']);
    expect(editor().activeSceneId).toBe(idOf('Two'));
    localStorage.clear();
    openLocalSet(editor().setScenes);
    expect(screens()).toEqual([]);
  });
});

describe('a cloud file from before, without a scene id', () => {
  const cube = (name: string) => ({ ...sceneFixture('Game'), entities: [entity({ name })] }) as unknown as SceneFileData;

  it('is the scene with the same content', async () => {
    saveProjectScenes({ ...oldList({ a: cube('One'), b: cube('Two') }), activeSceneId: 'b' }, P);
    await reopen(cube('One'));
    expect(editor().activeSceneId).toBe('a');
  });

  it('is the scene that was open last when only that one has its name', async () => {
    const list_ = oldList({ a: cube('One'), b: { ...cube('Two'), metadata: { name: 'Level 2' } } as SceneFileData });
    saveProjectScenes({ ...list_, activeSceneId: 'a' }, P);
    await reopen(cube('Edited since'));
    expect(editor().activeSceneId).toBe('a');
  });

  it('is not another scene that has its name, nor one with the engine\'s default name', async () => {
    const level = { ...cube('Two'), metadata: { name: 'Level 2' } } as SceneFileData;
    saveProjectScenes({ ...oldList({ a: cube('One'), b: level }), activeSceneId: 'b' }, P);
    await reopen(cube('Edited since'));
    expect(editor().scenes.map(({ name }) => name)).toEqual(['Scene a', 'Scene b', 'Game']);

    const untitled = (name: string) => ({ ...cube(name), metadata: { name: 'Untitled' } }) as unknown as SceneFileData;
    for (const main of [untitled('One'), null]) {
      const before = { ...oldList({ a: main, b: level }), activeSceneId: 'a' };
      saveProjectScenes(before, P);
      await reopen(untitled('Of scene b, edited since'));
      expect(editor().activeSceneId).not.toBe('a');
      await editor().switchScene('b');
      expect(list().scenes.slice(0, 2).map(({ data }) => data)).toEqual([main, level]);
    }
  });

  it('is the only scene when that was never stored', async () => {
    saveProjectScenes(oldList({ a: null }), P);
    await reopen(cube('One'));
    expect(editor().activeSceneId).toBe('a');
  });

  it.each([['with objects', cube('Neither')], ['empty', sceneFixture('Scene a') as SceneFileData]])('is one more scene only once, and has a name of its own: %s', async (_what, cloud) => {
    saveProjectScenes({ ...oldList({ a: cube('One'), b: cube('Two') }), activeSceneId: 'b' }, P);
    await reopen(cloud);
    const names = editor().scenes.map(({ name }) => name);
    expect(names).toHaveLength(3);
    expect(new Set(names).size).toBe(3);
    if (_what === 'empty') expect(names[2]).toBe('Scene a (from the cloud)');
    expect(tell()).toContain(`it was added to the list as "${names[2]}"`);
    vi.mocked(showPersistentInfo).mockClear();
    const id = editor().activeSceneId;
    await reopen(cloud);
    await editor().switchScene('b');
    await reopen(cloud);
    expect(editor().scenes).toHaveLength(3);
    expect(editor().activeSceneId).toBe(id);
    expect(tell()).toBe('');
  });

  it('becomes one more scene when that is not certain, and writes over none', async () => {
    const before = oldList({ a: cube('One'), b: cube('Two') });
    saveProjectScenes(before, P);
    await reopen(cube('Neither'));
    expect(editor().scenes).toHaveLength(3);
    expect(['a', 'b']).not.toContain(editor().activeSceneId);
    await editor().switchScene('b');
    expect(list().scenes.slice(0, 2).map(({ data }) => data)).toEqual(before.scenes.map(({ data }) => data));
  });
});

describe('a file with a set of its own', () => {
  const load = (scene: unknown, projectSet?: 'both' | 'project' | 'incoming') =>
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
    expect(outcome()).toEqual({ kind: 'joined', added: ['Menu'], twice: ['HUD (from the file)', 'Tree t (from the file)'], shown: [], checkScripts: false });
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
    expect(planFileSet(JSON.stringify(foreign), 'both', editor())!.differs).toBe(false);
  });

  it('can leave the file\'s out, or replace the project\'s', () => {
    const other = sceneWith([screenJson('m', 'Menu')]);
    load(other, 'project');
    expect(screens()).toEqual(['HUD']);
    load(other, 'incoming');
    expect(screens()).toEqual(['Menu']);
    expect(trees()).toEqual([]);
    expect(ui().editedSinceLoad()).toBe(true);
    // A file without any never clears the project's.
    load(sceneFixture('None'), 'incoming');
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

  it('can be left out also when the project has none', () => {
    ui().loadScreens(null);
    dialogue().loadTrees({});
    load(sceneWith([screenJson('m', 'Menu')]), 'project');
    expect(screens()).toEqual([]);
  });

  it('cannot say that a screen stands for one of the project\'s, unless the project says so already', async () => {
    const here = editor().activeSceneId!;
    const claims = [{ sceneId: here, id: 'hud', name: 'HUD' }];
    load(sceneWith([screenJson('evil', 'Theirs', { standsFor: claims })]));
    expect(screenNamed('Theirs').standsFor).toBeUndefined();
    load(sceneWith([screenJson('evil', 'Theirs', { standsFor: claims })]), 'incoming');
    expect(screenNamed('Theirs').standsFor).toBeUndefined();

    ui().loadScreens({ version: 1, screens: [], globalTheme: null });
    load(sceneWith([screenJson('hud', 'HUD', { zIndex: 1 })]));
    load(sceneWith([screenJson('hud', 'HUD', { zIndex: 9 })]));
    const second = screenNamed('HUD (from the file)');
    expect(second.standsFor).toEqual(claims);
    const backup = await file();
    load(backup, 'incoming');
    expect(screenNamed('HUD (from the file)').standsFor).toEqual(claims);
  });

  it('shows a screen that the project has in the scene it is opened into, too', () => {
    editor().createNewScene('Two');
    const [main, two] = [idOf('Main'), idOf('Two')];
    ui().updateScreen('hud', { sceneIds: [two] });
    const hud = sceneWith([screenJson('hud', 'HUD', { zIndex: 1 })], [treeJson('t', 'Mine')]);
    load(hud, 'project');
    expect(screenNamed('HUD').sceneIds).toEqual([two]);
    load(hud);
    expect(screenNamed('HUD').sceneIds).toEqual([two, main]);
    expect(outcome()).toMatchObject({ kind: 'joined', added: [], twice: [], shown: ['HUD'] });
  });

  it('is nothing to talk about when neither has any', () => {
    ui().loadScreens(null);
    dialogue().loadTrees({});
    load(sceneFixture('None'));
    expect(outcome()).toEqual({ kind: 'unchanged', added: [], twice: [], shown: [], checkScripts: false });
  });

  it('lets the AI choose, and tells it what happened', async () => {
    const json = JSON.stringify(sceneWith([screenJson('m', 'Menu')]));
    expect(await call('load_scene', { json })).toMatchObject({ success: true, result: { message: expect.stringContaining('Added to the project\'s UI screens and dialogue trees: "Menu"') } });
    expect(await call('load_scene', { json })).toMatchObject({ result: { message: expect.stringContaining('unchanged') } });
    const other = JSON.stringify(sceneWith([screenJson('n', 'Only this')]));
    expect(await call('load_scene', { json: other, menus: 'incoming' })).toMatchObject({ result: { message: expect.stringContaining('were replaced with: "Only this"') } });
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
    expect(await call('restore_checkpoint', { checkpointId: id, menus: 'incoming' })).toMatchObject({ success: true });
    expect(screens()).toEqual(['HUD']);
  });

  it('from before have the set of their open scene, and the others are offered', async () => {
    dialogue().loadTrees({ t: treeJson('t', 'Mine') });
    const npc = entity({ gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: 't' }] } });
    const { checkpoint } = createCheckpoint(oldList({
      a: { ...sceneWith([screenJson('m', 'Menu')], [treeJson('t', 'Old')]), entities: [npc] }, b: sceneWith([screenJson('x', 'Of b')]),
    }), 'Old', P);
    expect(await editor().restoreCheckpoint(checkpoint.id)).toBe(true);
    expect(screens()).toEqual(['Menu']);
    const second = Object.keys(dialogue().dialogueTrees)[1];
    expect(JSON.stringify(list().scenes[0].data)).toContain(second);
    render(<EarlierSetsOffer />);
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Scene b Of bAdd to this project']);
  });

  it('with fewer screens can remove the later ones', async () => {
    ui().createScreen('HUD');
    const { id, snapshot } = (await editor().createCheckpoint('Before'))!;
    ui().createScreen('Later');
    expect(planCheckpointSet(snapshot, 'both').differs).toBe(true);
    expect(await editor().restoreCheckpoint(id, 'incoming')).toBe(true);
    expect(screens()).toEqual(['HUD']);
    expect(editor().sceneSetOutcome().kind).toBe('replaced');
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
  const question = { source: 'file' as const, names: ['HUD (from the file)', 'Menu'], overlaps: true, otherTheme: true };

  it('says what would be added, starts with keeping both, and can be cancelled', async () => {
    render(<><button type="button">Before</button><ProjectSetChoiceDialog /></>);
    screen.getByText('Before').focus();
    expect(screen.queryByRole('dialog')).toBeNull();
    let answer = useProjectSetChoiceStore.getState().ask(question);
    await act(async () => {});
    expect(screen.getByRole('radio', { name: /^Keep both Adds 2: "HUD \(from the file\)", "Menu".*keeps its own theme/ })).toBeChecked();
    expect(screen.getByText(/can show on top of each other/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open the file' }));
    expect(await answer).toBe('both');
    await act(async () => {});
    expect(document.activeElement).toBe(screen.getByText('Before'));

    answer = useProjectSetChoiceStore.getState().ask({ ...question, source: 'checkpoint', overlaps: false, otherTheme: false });
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: /^Use only the checkpoint's .*cannot be undone.*go back/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore the checkpoint' }));
    expect(await answer).toBe('incoming');

    // The next question starts with the safe answer again.
    answer = useProjectSetChoiceStore.getState().ask(question);
    await act(async () => {});
    expect(screen.getByRole('radio', { name: /^Keep both/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await answer).toBeNull();
  });

  it.each(['Cancel', 'Restore the checkpoint'])('is asked before a checkpoint is restored: %s', async (reply) => {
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
    expect(screen.getByText('This checkpoint has other menus or conversations')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /^Use only the checkpoint's/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: reply })); });
    await vi.waitFor(() => expect(ui().screens[0].zIndex).toBe(reply === 'Cancel' ? 50 : 0));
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

  it('remembers the chosen scenes, and suggests one for a main menu', () => {
    editor().createNewScene('Two');
    ui().createScreen('Main Menu', 'main_menu');
    render(<ScreenSettingsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Show it only in this scene' }));
    expect(ui().screens[0].sceneIds).toEqual([idOf('Main')]);
    fireEvent.click(chosen('Two'));
    fireEvent.click(screen.getByRole('radio', { name: 'Every scene' }));
    expect(ui().screens[0].sceneIds).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Chosen scenes' }));
    expect(ui().screens[0].sceneIds).toEqual([idOf('Main'), idOf('Two')]);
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

  it('gives the scene\'s scripts and buttons the version that came with it', () => {
    make('HUD', 'Project', { zIndex: 1 });
    const { id } = screenNamed('HUD');
    const button = { id: 'b', type: 'button', config: { action: { type: 'show_screen', screenId: id } } };
    const text = { id: 'w', type: 'text', config: { content: 'File' } };
    const incoming = sceneWith([{ ...screenJson(id, 'HUD'), widgets: [text] }, { ...screenJson('menu', 'Menu'), widgets: [button] }]);
    editor().loadScene(JSON.stringify(incoming));
    const second = screenNamed('HUD (from the file)');
    expect(JSON.stringify(screenNamed('Menu').widgets)).toContain(second.id);
    render(<UIRuntimeRenderer />);
    act(() => ui().handleRuntimeScreenAction('show', 'HUD', editor().activeSceneId));
    expect([shown('File'), shown('Project')]).toEqual([true, false]);
    act(() => ui().handleRuntimeScreenAction('show', 'HUD', 'another'));
    expect(shown('Project')).toBe(true);
    // The author moves the second version to another scene. Here the scripts get the first again.
    act(() => {
      ui().resetRuntimeScreens();
      ui().updateScreen(second.id, { sceneIds: ['another'] });
      ui().handleRuntimeScreenAction('show', 'HUD', editor().activeSceneId);
    });
    expect([shown('File'), shown('Project')]).toEqual([false, true]);
    act(() => ui().updateScreen(second.id, { sceneIds: null }));
    // Opening it again adds nothing, although the button has another target now.
    editor().loadScene(JSON.stringify(incoming));
    expect(ui().screens).toHaveLength(3);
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

  it('a cloud save lets go of added menus only when it succeeded', async () => {
    saveProjectScenes(oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')]) }), P);
    await reopen({ ...sceneFixture('Start'), sceneId: 'a' });
    render(<><SceneToolbar /><EarlierSetsOffer /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Add to this project: Scene b' }));
    for (const ok of [false, true]) {
      const send = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: ok ? 200 : 500 }));
      vi.stubGlobal('fetch', send);
      await act(async () => { fireEvent.keyDown(window, { key: 's', ctrlKey: true }); });
      await vi.waitFor(() => expect(editor().cloudSaveStatus).toBe(ok ? 'saved' : 'error'));
      expect(send.mock.calls[0][1]!.body).toContain('Menu');
      expect(list().earlierSets).toHaveLength(ok ? 0 : 1);
    }
    vi.unstubAllGlobals();
  });

  describe('a recovery copy', () => {
    /** Scene Two with a HUD, kept as the crash left it. The cloud has scene Main without one. */
    async function crash() {
      editor().createNewScene('Two');
      const cloud = await file();
      await editor().switchScene(idOf('Two'));
      ui().createScreen('HUD');
      useEditorStore.setState({ sceneModified: true });
      await save();
      const key = [...idb.keys()][0];
      idb.set(key, JSON.stringify({ ...JSON.parse(idb.get(key)!), savedAt: new Date().toISOString() }));
      useEditorStore.setState({ lastCloudSave: null });
      await reopen(cloud);
      return cloud;
    }
    const recover = async () => {
      render(<><AutoSaveRecovery /><ProjectSetChoiceDialog /></>);
      const button = await screen.findByRole('button', { name: /restore/i });
      await act(async () => { fireEvent.click(button); });
    };

    it.each(['before', 'after'])('replaces the set and opens its own scene, %s an automatic export', async (when) => {
      await crash();
      expect(screens()).toEqual([]);
      if (when === 'after') await save();
      await recover();
      expect(screens()).toEqual(['HUD']);
      expect(editor().activeSceneId).toBe(idOf('Two'));
      expect(list().activeSceneId).toBe(idOf('Two'));
    });

    it.each(['before', 'after'])('asks when the author has edited since opening, %s an automatic export', async (when) => {
      await crash();
      ui().createScreen('Made since');
      if (when === 'after') await save();
      await recover();
      expect(screen.getByText('This recovered copy has other menus or conversations')).toBeInTheDocument();
      expect(screens()).toEqual(['Made since']);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Recover' })); });
      expect(screens()).toEqual(['Made since', 'HUD']);
      expect(editor().activeSceneId).toBe(idOf('Two'));
    });

    it('keeps the copy when the author cancels', async () => {
      await crash();
      ui().createScreen('Made since');
      await recover();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
      expect(screens()).toEqual(['Made since']);
      expect(idb.size).toBe(1);
    });

    it('does not lose menus that were added from other scenes', async () => {
      saveProjectScenes({ ...oldList({ a: null, b: sceneWith([screenJson('menu', 'Menu')]) }) }, P);
      await reopen({ ...sceneFixture('Start'), sceneId: 'a' });
      render(<EarlierSetsOffer />);
      fireEvent.click(screen.getByRole('button', { name: /^Add to this project/ }));
      useEditorStore.setState({ sceneModified: true });
      await save();
      cleanup();
      const key = [...idb.keys()][0];
      idb.set(key, JSON.stringify({ ...JSON.parse(idb.get(key)!), savedAt: new Date().toISOString() }));
      useEditorStore.setState({ lastCloudSave: null });
      await reopen({ ...sceneFixture('Start'), sceneId: 'a' });
      expect(screens()).toEqual([]);
      await recover();
      expect(screens()).toEqual(['Menu']);
    });

    it('leaves its scene alone when the older menus of that scene are added from another one', async () => {
      const npc = entity({ scriptData: { source: "forge.dialogue.start('t')", enabled: true } });
      const hud = (zIndex: number) => screenJson('hud', 'HUD', { zIndex });
      const cloud = sceneWith([hud(1)], [treeJson('t', 'Now')], { sceneId: 'a' });
      saveProjectScenes(oldList({ a: null, b: { ...sceneWith([hud(2)], [treeJson('t', 'Old')]), entities: [npc] }, c: null }), P);
      await reopen(cloud);
      await editor().switchScene('b');
      useEditorStore.setState({ sceneModified: true });
      await save();
      const key = [...idb.keys()][0];
      idb.set(key, JSON.stringify({ ...JSON.parse(idb.get(key)!), savedAt: new Date().toISOString() }));
      useEditorStore.setState({ lastCloudSave: null });
      await reopen(cloud);
      await recover();
      expect(editor().activeSceneId).toBe('b');
      cleanup();

      await editor().switchScene('c');
      render(<EarlierSetsOffer />);
      fireEvent.click(screen.getByRole('button', { name: 'Add to this project: Scene b' }));
      expect(trees()).toEqual(['Tree t', 'Tree t (Scene b)']);
      // It takes the place of no screen of the project, so `show('HUD')` in the scene shows the same as before.
      expect(screenNamed('HUD (Scene b)').standsFor).toEqual([]);
      await editor().switchScene('b');
      expect(JSON.stringify(engine.scene)).toContain("forge.dialogue.start('t')");
    });

    it('from before, without a scene id, writes over no other scene', async () => {
      const cloud = await crash();
      const key = [...idb.keys()][0];
      const stored = JSON.parse(idb.get(key)!) as { sceneJson: string };
      const { sceneId: _id, ...scene } = { ...JSON.parse(stored.sceneJson), entities: [entity({ name: 'Recovered' })] } as Record<string, unknown>;
      idb.set(key, JSON.stringify({ ...stored, sceneJson: JSON.stringify(scene) }));
      await reopen(cloud);
      const before = list().scenes;
      await recover();
      expect(before.map(({ id }) => id)).not.toContain(editor().activeSceneId);
      expect(list().scenes.slice(0, -1)).toEqual(before);
    });

    it('is not deleted by Escape on the question, nor by the key that closed it', async () => {
      await crash();
      ui().createScreen('Made since');
      await recover();
      expect(screen.getByText('This recovered copy has other menus or conversations')).toBeInTheDocument();
      await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
      expect(screen.queryByText('This recovered copy has other menus or conversations')).toBeNull();
      expect(screen.getByRole('button', { name: /restore/i })).toBeInTheDocument();
      expect(idb.size).toBe(1);
      // Now the prompt is on top, and Escape is its own again.
      await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
      expect(idb.size).toBe(0);
    });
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

describe('files made to do harm, or by accident', () => {
  it('many screens with one id, and many changed conversations, take no time', () => {
    const many = Array.from({ length: 800 }, (_, i) => screenJson('one', `S${i}`));
    ui().loadScreens(null);
    const talks = (words: string) => Array.from({ length: 1000 }, (_, i) => treeJson(`t${i}`, words));
    editor().loadScene(JSON.stringify(sceneWith([screenJson('one', 'Mine', { zIndex: 5 })], talks('Mine'))));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stringify = vi.spyOn(JSON, 'stringify');
    const plan = planFileSet(JSON.stringify(sceneWith(many, talks('Theirs'))), 'both', editor())!;
    // Once for each item on both sides, with a few for the whole.
    expect(stringify.mock.calls.length).toBeLessThan(4 * 1000 + 100);
    expect(plan.names).toHaveLength(1001);
  });

  it('one nested too deeply is refused, with a message, and nothing is lost', async () => {
    ui().createScreen('HUD');
    // Not in `entities`, where a list is left out with the scripts it can hold (`fileScripts.ts`).
    const deep = `{"entities":[],"x":${'['.repeat(50_000)}${']'.repeat(50_000)}}`;
    render(<SceneToolbar />);
    vi.mocked(openSceneFilePicker).mockResolvedValue(deep);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /load scene/i })); });
    expect(vi.mocked(showPersistentError).mock.calls.flat().join()).toContain('The file could not be read. It is damaged');
    expect(editor().sceneLoadError).toBeNull();
    expect(screens()).toEqual(['HUD']);
  });
});

describe('what a game takes with it', () => {
  it('is the screens of its scene, and every conversation', () => {
    const scene = sceneWith([
      screenJson('a', 'All'), screenJson('b', 'Here', { sceneIds: ['s'] }), screenJson('c', 'Secret', { sceneIds: ['other'] }),
    ], [treeJson('t', 'Hi')], { sceneId: 's' }) as unknown as { gameUi: string; dialogue: string };
    const game = withOwnScreensOnly(scene);
    expect(JSON.parse(game.gameUi).screens.map(({ name }: { name: string }) => name)).toEqual(['All', 'Here']);
    expect(game.dialogue).toBe(scene.dialogue);
    // Without an id nothing shows that it is limited to this scene.
    expect(withOwnScreensOnly({ gameUi: scene.gameUi }).gameUi).not.toContain('Here');
    for (const odd of [null, 'x', { gameUi: '{' }, { gameUi: 'null' }, { gameUi: null }]) expect(withOwnScreensOnly(odd)).toBe(odd);
  });
});
