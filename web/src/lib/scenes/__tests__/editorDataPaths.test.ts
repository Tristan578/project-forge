// @vitest-environment jsdom
/**
 * Every way in and out of a scene uses the one list of editor data (#10572), through the real
 * stores and the real event handler. Only the engine is replaced.
 *
 * Each path runs once with the whole list, and once for each kind it concerns with that kind
 * taken out of the list. Without that entry the path must lose the data. Otherwise the path has
 * wiring of its own, and the next kind of data would need it, too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { ARRANGEMENT_SCENE_DATA_KEY } from '@/lib/music/arrangementTypes';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { getBuiltInPrefabs, loadPrefabInstances } from '@/lib/prefabs/prefabStore';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { EDITOR_DATA } from '../editorData';
import { sceneFixture } from './sceneFixture';

vi.mock('@/lib/storage/indexedDBFallback', () => ({ saveToIndexedDB: vi.fn(async () => true), loadFromIndexedDB: vi.fn(), deleteFromIndexedDB: vi.fn() }));

const editor = () => useEditorStore.getState();
const event = (type: string, data: Record<string, unknown>) => { handleTransformEvent(type, data, vi.fn(), vi.fn() as never); };

/** An engine that opens what it is asked to open. Nothing of the editor's data comes back from it. */
function attachEngine() {
  setSceneDispatcher((command) => {
    if (command === 'load_scene' || command === 'new_scene') queueMicrotask(() => event('SCENE_LOADED', { name: 'Scene' }));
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
const all = (name: string, completionMode: string) =>
  ({ prefabs: [name], completionMode, music: [name], gameUi: [name], dialogue: [name] });

interface Path {
  name: string;
  /** Run it with a scene "Old" open. @returns What came out, by kind. */
  run: () => Promise<Record<string, unknown>>;
  /** What must come out, for the kinds that the path concerns. */
  expected: Record<string, unknown>;
}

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

describe.each(PATHS)('$name', ({ run, expected }) => {
  it('takes every kind of data along', async () => {
    expect(await run()).toMatchObject(expected);
  });

  it.each(Object.keys(expected))('loses %s without its entry in the list', async (kind) => {
    const entry = EDITOR_DATA[kind];
    delete EDITOR_DATA[kind];
    try {
      expect((await run())[kind]).not.toEqual(expected[kind]);
    } finally {
      EDITOR_DATA[kind] = entry;
    }
  });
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
