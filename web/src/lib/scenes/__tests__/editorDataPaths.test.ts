// @vitest-environment jsdom
/**
 * Every way in and out of a scene uses the one list of editor data (#10572), through the real
 * stores and the real event handler. Only the engine is replaced, by one that drops what the
 * real one drops.
 *
 * Each path runs once with the whole list, and once for each kind it concerns with that kind
 * taken out of the list. Without that entry the path must lose the data. Otherwise the path has
 * wiring of its own, and the next kind of data would need it, too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';
import { ARRANGEMENT_SCENE_DATA_KEY } from '@/lib/music/arrangementTypes';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { getBuiltInPrefabs, loadPrefabInstances } from '@/lib/prefabs/prefabStore';
import { saveToIndexedDB } from '@/lib/storage/indexedDBFallback';
import { recoveryProjectOpening } from '@/lib/storage/autoSave';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { cancelDeferredSceneLoad, setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { EDITOR_DATA, onEditorDataEdit, openEditorData } from '../editorData';
import { openProjectSet } from '../projectSet';
import { sceneFixture } from './sceneFixture';

vi.mock('@/lib/storage/indexedDBFallback', () => ({ saveToIndexedDB: vi.fn(async () => true), loadFromIndexedDB: vi.fn(), deleteFromIndexedDB: vi.fn() }));

const editor = () => useEditorStore.getState();
const event = (type: string, data: Record<string, unknown>) => { handleTransformEvent(type, data, vi.fn(), vi.fn() as never); };

/** What the engine has. It drops the keys it does not know, and always writes `gameUi: null`. */
let engine: { scene: Record<string, unknown>; opensAnother: boolean };
function attachEngine() {
  engine = { scene: {}, opensAnother: false };
  setSceneDispatcher((command, payload) => {
    const { json, requestId } = payload as { json?: string; requestId?: string };
    if (command === 'export_scene') {
      const exported = JSON.stringify(engine.scene);
      queueMicrotask(() => event('SCENE_EXPORTED', { json: exported, name: 'Scene', ...(requestId ? { requestId } : {}) }));
    }
    if (command === 'load_scene' || command === 'new_scene') {
      const asked = json && !engine.opensAnother ? json : JSON.stringify(sceneFixture('Another'));
      engine.opensAnother = false;
      const { gameUi: _ui, dialogue: _dialogue, completionMode: _mode, prefabInstances: _instances, prefabDefinitions: _definitions,
        [ARRANGEMENT_SCENE_DATA_KEY]: _music, ...known } = JSON.parse(asked) as Record<string, unknown>;
      engine.scene = { ...known, gameUi: null };
      queueMicrotask(() => event('SCENE_LOADED', { name: 'Scene' }));
    }
    return { success: true };
  });
}

/** Do what makes the engine open a scene, and wait until it has. */
async function opens(action: () => unknown): Promise<void> {
  const { sceneLoadCount } = editor();
  const done = action();
  await vi.waitFor(() => { expect(editor().sceneLoadCount).toBe(sceneLoadCount + 1); });
  await done;
}

/** A scene with one of everything, all of it recognisable by `name`. */
const sceneWith = (name: string, completionMode: string) => JSON.stringify({
  ...sceneFixture(name),
  prefabInstances: [{ instanceId: name, prefabId: getBuiltInPrefabs()[0].id, overrides: {} }],
  completionMode,
  [ARRANGEMENT_SCENE_DATA_KEY]: { version: 1, tempoBpm: 120, tracks: [{ id: 't', name, muted: false }], clips: [] },
  gameUi: JSON.stringify({ version: 1, screens: [{ id: 's', name, widgets: [] }], globalTheme: null }),
  dialogue: JSON.stringify({ version: 1, trees: { d: { id: 'd', name, startNodeId: 'n', variables: {}, nodes: [{ id: 'n', type: 'text', speaker: 'A', text: 'Hi', next: null }] } } }),
});
const NEW = sceneWith('New', 'narrative');

/** What the editor has now, by kind. */
const live = (): Record<string, unknown> => ({
  prefabs: loadPrefabInstances().map(({ instanceId }) => instanceId),
  completionMode: editor().sceneGraph.completionMode,
  music: useMusicArrangementStore.getState().arrangement.tracks.map(({ name }) => name),
  gameUi: useUIBuilderStore.getState().screens.map(({ name }) => name),
  dialogue: Object.values(useDialogueStore.getState().dialogueTrees).map(({ name }) => name),
});
/** What a scene file has, by kind. */
const inFile = (file: object): Record<string, unknown> => {
  const scene = file as Record<string, never>;
  const { screens = [] } = JSON.parse(scene.gameUi ?? '{}') as { screens?: Array<{ name: string }> };
  const { trees = {} } = JSON.parse(scene.dialogue ?? '{}') as { trees?: Record<string, { name: string }> };
  return {
    prefabs: ((scene.prefabInstances ?? []) as Array<{ instanceId: string }>).map(({ instanceId }) => instanceId),
    completionMode: scene.completionMode,
    music: ((scene[ARRANGEMENT_SCENE_DATA_KEY] ?? { tracks: [] }) as { tracks: Array<{ name: string }> }).tracks.map(({ name }) => name),
    gameUi: screens.map(({ name }) => name),
    dialogue: Object.values(trees).map(({ name }) => name),
  };
};
const all = (name: string, completionMode: string) =>
  ({ prefabs: [name], completionMode, music: [name], gameUi: [name], dialogue: [name] });

interface Path {
  name: string;
  /** Done first, and always with the whole list. */
  prepare?: () => Promise<void>;
  /** Run it with a scene "Old" open. @returns What came out, by kind. */
  run: () => Promise<Record<string, unknown>>;
  /** What must come out, for the kinds that the path concerns. */
  expected: Record<string, unknown>;
  /** Take out only what is remembered: without the whole entry, the path would leave the data alone. */
  keepsRest?: true;
}

const exported = () => new Promise<string>((resolve) => {
  window.addEventListener(SCENE_EXPORTED_EVENT, (answer) => { resolve((answer as CustomEvent<SceneExportedDetail>).detail.json); }, { once: true });
  editor().saveScene();
});
const EDITS = {
  music: () => useMusicArrangementStore.getState().addTrack('More'),
  gameUi: () => useUIBuilderStore.getState().createScreen('More'),
  dialogue: () => useDialogueStore.getState().addTree('More'),
};

const makeCheckpoint = async () => {
  const checkpoint = await editor().createCheckpoint('Before');
  expect(editor().checkpointError).toBeNull();
  return checkpoint!;
};
const restoreCheckpoint = () => editor().restoreCheckpoint(editor().listCheckpoints()[0].id, 'incoming');

const PATHS: Path[] = [
  {
    name: 'opening the scene of a project',
    run: async () => { await opens(() => editor().loadScene(NEW, { projectSet: 'own' })); return live(); },
    expected: all('New', 'narrative'),
  },
  {
    name: 'opening another scene of the same project',
    run: async () => { await opens(() => editor().loadScene(NEW, { projectSet: 'ignore' })); return live(); },
    expected: { prefabs: ['New'], completionMode: 'narrative', music: ['New'] },
  },
  {
    name: 'a new scene',
    run: async () => { await opens(() => editor().newScene({ completionMode: 'sandbox' })); return live(); },
    expected: { prefabs: [], completionMode: 'sandbox', music: [] },
  },
  {
    name: 'a template',
    run: async () => { await opens(() => editor().loadTemplate('explorer', { timeoutMs: 1 })); return live(); },
    expected: { prefabs: [], completionMode: 'narrative', music: [] },
  },
  {
    // The download, the cloud save, the recovery copy and the panic backup all get this text.
    name: 'a save',
    run: async () => inFile(JSON.parse(await exported()) as object),
    expected: all('Old', 'endless'),
  },
  {
    name: 'making a checkpoint',
    run: async () => {
      const { snapshot: project } = await makeCheckpoint();
      const scene = project.scenes.find(({ id }) => id === project.activeSceneId)!.data;
      return inFile({ ...scene, ...project.shared });
    },
    expected: all('Old', 'endless'),
  },
  {
    name: 'restoring a checkpoint',
    prepare: async () => { await makeCheckpoint(); await opens(() => editor().loadScene(NEW, { projectSet: 'own' })); },
    run: async () => { await restoreCheckpoint(); return live(); },
    expected: { prefabs: ['Old'], completionMode: 'endless', music: ['Old'] },
  },
  {
    name: 'a restore that fails',
    prepare: async () => { await makeCheckpoint(); await opens(() => editor().loadScene(NEW, { projectSet: 'own' })); },
    run: async () => {
      engine.opensAnother = true;
      expect(await restoreCheckpoint()).toBe(false);
      expect(editor().checkpointError).not.toContain('could not be recovered');
      return live();
    },
    keepsRest: true,
    expected: { completionMode: 'narrative', music: ['New'], gameUi: ['New'], dialogue: ['New'] },
  },
  {
    // What the editor page does before the engine is there.
    name: 'opening a project before the engine is there',
    run: async () => {
      setSceneDispatcher(null);
      const sceneData = JSON.parse(NEW) as unknown;
      editor().loadScene(NEW, { projectSet: 'own', deferUntilEngineAttaches: true });
      openProjectSet({ projectId: 'p1', sceneData, setScenes: editor().setScenes });
      openEditorData(sceneData, 'scene', editor());
      cancelDeferredSceneLoad();
      return live();
    },
    expected: { completionMode: 'narrative', music: ['New'], gameUi: ['New'], dialogue: ['New'] },
  },
  {
    // The scene is marked as unsaved, and the next export goes into the recovery copy, although a
    // project that has only just opened looks edited to the engine anyway.
    name: 'an edit while a project opens',
    run: async () => {
      const kept: Record<string, unknown> = {};
      for (const [kind, edit] of Object.entries(EDITS)) {
        useEditorStore.setState({ projectId: 'p1' });
        recoveryProjectOpening();
        await opens(() => editor().loadScene(NEW, { projectSet: 'own', deferUntilEngineAttaches: true }));
        const stop = onEditorDataEdit(() => editor().setSceneModified(true));
        edit();
        stop();
        const wasMarked = editor().sceneModified;
        vi.mocked(saveToIndexedDB).mockClear();
        await exported();
        kept[kind] = [wasMarked, vi.mocked(saveToIndexedDB).mock.calls.length > 0];
      }
      return kept;
    },
    expected: { music: [true, true], gameUi: [true, true], dialogue: [true, true] },
  },
];

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  attachEngine();
  useEditorStore.setState({ projectId: null, scenes: [], activeSceneId: null, sceneLoadError: null, sceneModified: false, engineMode: 'edit', checkpointBusy: false });
  await opens(() => editor().loadScene(sceneWith('Old', 'endless'), { projectSet: 'own' }));
  expect(live()).toEqual(all('Old', 'endless'));
});
afterEach(() => { setSceneDispatcher(null); });

describe.each(PATHS)('$name', ({ prepare, run, expected, keepsRest }) => {
  it('takes every kind of data along', async () => {
    await prepare?.();
    expect(await run()).toMatchObject(expected);
  });

  it.each(Object.keys(expected))('loses %s without its entry in the list', async (kind) => {
    await prepare?.();
    const entry = EDITOR_DATA[kind];
    delete EDITOR_DATA[kind];
    if (keepsRest) EDITOR_DATA[kind] = Object.fromEntries(Object.entries(entry).filter(([part]) => part !== 'keep' && part !== 'store')) as typeof entry;
    try {
      expect((await run())[kind]).not.toEqual(expected[kind]);
    } finally {
      EDITOR_DATA[kind] = entry;
    }
  });
});

it('takes the menus, HUDs and dialogue of a checkpoint, and puts the prefabs back when it does not open', async () => {
  await makeCheckpoint();
  await opens(() => editor().loadScene(NEW, { projectSet: 'own' }));
  engine.opensAnother = true;
  await restoreCheckpoint();
  expect(live()).toEqual(all('New', 'narrative'));
  expect(await restoreCheckpoint()).toBe(true);
  expect(live()).toEqual(all('Old', 'endless'));
});

it('leaves the menus, HUDs and dialogue of the project alone when another of its scenes opens', async () => {
  await opens(() => editor().loadScene(NEW, { projectSet: 'ignore' }));
  expect(live()).toMatchObject({ gameUi: ['Old'], dialogue: ['Old'] });
});

it('keeps everything of the open scene when the engine refuses another', () => {
  setSceneDispatcher(() => ({ success: false, error: 'Refused' }));
  expect(editor().loadScene(NEW, { projectSet: 'own' })).toBe(false);
  expect(editor().newScene()).toBe(false);
  expect(live()).toEqual(all('Old', 'endless'));
});

it('knows the kinds of this test, so that a new one gets its row here', () => {
  expect(Object.keys(EDITOR_DATA).sort()).toEqual(Object.keys(live()).sort());
});

it('marks music that was made before the engine had the scene of the project as unsaved', async () => {
  setSceneDispatcher(null);
  editor().loadScene(NEW, { projectSet: 'own', deferUntilEngineAttaches: true });
  openEditorData(JSON.parse(NEW), 'scene', editor());
  EDITS.music();
  await opens(attachEngine);
  expect(live()).toMatchObject({ music: ['New', 'More'] });
  expect(editor().sceneModified).toBe(true);
  await exported();
  expect(editor().sceneModified).toBe(false);
});
