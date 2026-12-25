// @vitest-environment jsdom
/** Dialogue saved with the scene (#10562), through the real export handler and scene loads. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DialogueTreeEditor } from '@/components/editor/DialogueTreeEditor';
import { createConversationBox } from '@/lib/gameUi/conversationBox';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';
import { dialogueHandlers } from '@/lib/chat/handlers/dialogueHandlers';
import { createCheckpoint, saveProjectScenes } from '@/lib/scenes/sceneManager';
import { recoveryProjectOpening } from '@/lib/storage/autoSave';
import { dismissToast, showPersistentError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import {
  MAX_CONDITION_DEPTH, MAX_DIALOGUE_HOPS, MAX_DIALOGUE_LIST, MAX_DIALOGUE_WORK, setDialogueReporter, useDialogueStore, variablesOf, editorDialogue, type Condition, type DialogueNode, type DialogueTree,
} from '@/stores/dialogueStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { createSceneTestStore } from '@/stores/slices/__tests__/sceneSliceTestStore';
import { foldDialogueIntoSceneJson, readDialogueFromSceneData } from '../sceneDialogue';
import { attachCheckpointEngine, projectFixture, sceneFixture } from './sceneFixture';

const idb = vi.hoisted(() => vi.fn(async (_key: string, _value: string) => true));
vi.mock('@/lib/storage/indexedDBFallback', () => ({
  saveToIndexedDB: idb, loadFromIndexedDB: vi.fn(), deleteFromIndexedDB: vi.fn(),
}));
vi.mock('@/lib/toast', async (original) => ({
  ...(await original<typeof import('@/lib/toast')>()), showPersistentError: vi.fn(), dismissToast: vi.fn(),
}));

const OLD_KEY = 'forge_dialogue_trees';
const dialogue = () => useDialogueStore.getState();
const names = () => Object.values(dialogue().dialogueTrees).map((tree) => tree.name);
const treeOf = (id: string, nodes: unknown[], extra: object = {}) =>
  ({ id, name: `Tree ${id}`, startNodeId: 'n', variables: {}, nodes, ...extra }) as unknown as DialogueTree;
const line = (text: string) => ({ id: 'n', type: 'text', speaker: 'Guard', text, next: null });
/** A scene that holds `trees`, which need not be valid. */
const sceneWith = (trees: unknown) => ({ ...sceneFixture('Scene'), dialogue: JSON.stringify({ version: 1, trees }) });
const putInBrowser = (...trees: DialogueTree[]) =>
  localStorage.setItem(OLD_KEY, JSON.stringify(Object.fromEntries(trees.map((tree) => [tree.id, tree]))));

/** Send an engine export through the editor's handler and return what the savers receive. */
function save(name = 'Scene'): string {
  let json = '';
  const receive = (event: Event) => { json = (event as CustomEvent<SceneExportedDetail>).detail.json; };
  window.addEventListener(SCENE_EXPORTED_EVENT, receive);
  handleTransformEvent('SCENE_EXPORTED', { json: JSON.stringify(sceneFixture(name)), name }, vi.fn(), vi.fn() as never);
  window.removeEventListener(SCENE_EXPORTED_EVENT, receive);
  return json;
}
const loaded = () => handleTransformEvent('SCENE_LOADED', { name: 'Scene' }, vi.fn(), vi.fn() as never);
const load = (scene: unknown) => store.getState().loadScene(typeof scene === 'string' ? scene : JSON.stringify(scene));

let store: ReturnType<typeof createSceneTestStore>['store'];
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  store = createSceneTestStore().store;
  setSceneDispatcher(() => ({ success: true }));
  dialogue().loadTrees({});
});
afterEach(() => {
  cleanup();
  setSceneDispatcher(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('saving and reopening', () => {
  it('brings back every kind of node, in every copy of the scene', () => {
    const id = dialogue().addTree('Guard', 'Halt!');
    const nested: Condition = { type: 'and', conditions: [{ type: 'greater', variable: 'gold', value: 3 }, { type: 'or', conditions: [{ type: 'has_item', itemId: 'key' }] }] };
    const nodes: DialogueNode[] = [
      { id: 'pick', type: 'choice', speaker: 'Guard', text: 'Well?', choices: [{ id: 'c', text: 'Pay', nextNodeId: 'act', condition: nested }] },
      { id: 'if', type: 'condition', condition: nested, onTrue: 'act', onFalse: null },
      { id: 'act', type: 'action', actions: [{ type: 'set_state', key: 'met', value: { at: [1, 2] } }, { type: 'increment', key: 'gold', amount: -3 }], next: 'end' },
      { id: 'end', type: 'end', position: { x: 4, y: 5 } },
    ];
    for (const node of nodes) dialogue().addNode(id, node);
    dialogue().updateTree(id, { variables: { gold: 5, constructor: 'mine' } });
    dialogue().addTree('Second');
    const before = structuredClone(dialogue().dialogueTrees);

    const json = save();
    for (const copy of [localStorage.getItem('forge:autosave'), sessionStorage.getItem('forge:scene-last-json')]) {
      expect(copy).toBe(json);
    }
    dialogue().loadTrees({});
    expect(load(json)).toBe(true);

    expect(dialogue().dialogueTrees).toEqual(before);
    expect(names()).toEqual(['Guard', 'Second']);
    expect(localStorage.getItem(OLD_KEY)).toBeNull();
  });

  it('brings back a tree the AI made', async () => {
    const run = async (name: string, args: Record<string, unknown>) => {
      const result = await dialogueHandlers[name](args, {} as never);
      expect(result).toMatchObject({ success: true });
      return result.result as { treeId: string };
    };
    const { treeId } = await run('create_dialogue_tree', { name: 'By the AI', startNodeText: 'Hi' });
    await run('add_dialogue_node', { treeId, nodeType: 'choice', text: 'Which?' });
    const before = structuredClone(dialogue().dialogueTrees);
    load(save());
    expect(dialogue().dialogueTrees).toEqual(before);
    expect(before[treeId].nodes[0]).toMatchObject({ text: 'Hi' });
  });

  it('keeps the project\'s dialogue in a new scene and in a scene without any', () => {
    dialogue().addTree('Guard');
    load(sceneWith({}));
    store.getState().newScene();
    expect(names()).toEqual(['Guard']);
  });

  it('keeps the current dialogue when the engine refuses the new scene', () => {
    dialogue().addTree('Current');
    setSceneDispatcher(() => ({ success: false, error: 'Refused' }));
    expect(load(sceneWith({}))).toBe(false);
    expect(store.getState().newScene()).toBe(false);
    expect(names()).toEqual(['Current']);
  });

  it('opens a scene as unchanged, and keeps trees added while the engine was loading', () => {
    dialogue().addTree('Before');
    save();
    load(sceneFixture('Scene'));
    loaded();
    expect(useEditorStore.getState().sceneModified).toBe(false);

    setSceneDispatcher(null);
    store.getState().loadScene(JSON.stringify(sceneWith({})), { deferUntilEngineAttaches: true });
    dialogue().addTree('Added while loading');
    setSceneDispatcher(() => ({ success: true }));
    loaded();
    expect(names()).toContain('Added while loading');
    expect(useEditorStore.getState().sceneModified).toBe(true);
  });

  it('keeps edits made before the project has settled in the recovery copy', () => {
    recoveryProjectOpening();
    useEditorStore.setState({ projectId: 'p1', engineMode: 'edit', sceneModified: true });
    loaded();
    dialogue().addTree('Early');
    useEditorStore.setState({ sceneModified: true });
    const json = save();
    useEditorStore.setState({ projectId: null });
    expect(idb).toHaveBeenCalledTimes(1);
    expect(JSON.parse(idb.mock.calls[0][1]).sceneJson).toBe(json);
    expect(json).toContain('Early');
  });

  it('does not let the dialogue panel replace the scene\'s trees when it opens', () => {
    putInBrowser(treeOf('old', [line('Old')]));
    load(sceneWith({ mine: treeOf('mine', [line('Hi')]) }));
    render(<DialogueTreeEditor />);
    expect(names()).toEqual(['Tree mine']);
  });
});

describe('scenes without dialogue', () => {
  it('are saved exactly as the engine wrote them', () => {
    expect(save()).toBe(JSON.stringify(sceneFixture('Scene')));
    // Also after the last tree is deleted.
    dialogue().removeTree(dialogue().addTree('Gone'));
    expect(save()).toBe(JSON.stringify(sceneFixture('Scene')));
  });

  it('open with none, whatever the browser holds', async () => {
    putInBrowser(treeOf('a', [line('A')]));
    load(sceneFixture('Old'));
    loaded();
    expect(names()).toEqual([]);
    expect(useEditorStore.getState().sceneModified).toBe(false);

    await store.getState().loadTemplate('platformer', { timeoutMs: 0 });
    expect(names()).toEqual([]);
    expect(showPersistentError).not.toHaveBeenCalled();
  });
});

describe('dialogue this browser kept for all projects', () => {
  const offer = () => document.querySelector('details');
  const add = () => screen.getByRole('button', { name: 'Add to this project', hidden: true });
  const pick = (name: RegExp) => fireEvent.click(screen.getByRole('checkbox', { name, hidden: true }));
  const treeList = () => screen.getByRole('combobox', { name: 'Dialogue tree' });

  it('is added only when picked, under its own id, and never changed', () => {
    putInBrowser(treeOf('a', [line('A')]), treeOf('b', [line('B')]));
    const before = localStorage.getItem(OLD_KEY);
    load(sceneWith({ mine: treeOf('mine', [line('Hi')]) }));
    render(<DialogueTreeEditor />);
    const summary = screen.getByText('2 conversations from before are saved in this browser. Choose which to add to this project.');
    expect(names()).toEqual(['Tree mine']);
    expect(add()).toBeDisabled();
    expect(offer()!.open).toBe(false);
    fireEvent.click(summary);
    expect(offer()!.open).toBe(true);

    pick(/Tree b B 1 node$/);
    expect(names()).toEqual(['Tree mine']);
    fireEvent.click(add());
    expect(Object.keys(dialogue().dialogueTrees)).toEqual(['mine', 'b']);
    expect(dialogue().editedSinceLoad()).toBe(true);
    expect(save()).toContain('Tree b');
    expect(add()).toBeDisabled();
    expect(screen.getByRole('status').textContent).toBe('Added "Tree b" to this project.');
    expect(document.activeElement).toBe(summary);
    expect(summary.textContent).toMatch(/^1 conversation from before is saved/);

    // The offer goes once everything in it is in the scene.
    pick(/Tree a/);
    fireEvent.click(add());
    expect(offer()).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Added "Tree a" to this project.');
    expect(document.activeElement).toBe(treeList());
    expect(localStorage.getItem(OLD_KEY)).toBe(before);
  });

  it('is open in a scene without dialogue, and says what each conversation opens with', () => {
    const later = [{ id: 'n', type: 'choice', choices: [] }, { ...line('Later line'), id: 'm' }];
    putInBrowser(treeOf('a', [{ ...line('Other'), id: 'x' }, line('Opening line')]), treeOf('b', later));
    render(<DialogueTreeEditor />);
    expect(offer()!.open).toBe(true);
    pick(/Tree a Opening line 2 nodes$/);
    pick(/Tree b Later line 2 nodes$/);
    fireEvent.click(add());
    expect(screen.getByRole('status').textContent).toBe('Added 2 conversations to this project.');
  });

  it('is not offered again after it was added, whatever its id', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    putInBrowser(treeOf('my tree!', [line('A')]), treeOf('my tree?', [line('B')]));
    const view = render(<DialogueTreeEditor />);
    pick(/my tree!/);
    pick(/my tree\?/);
    fireEvent.click(add());
    expect(Object.keys(dialogue().dialogueTrees)).toHaveLength(2);
    load(save());
    view.unmount();
    render(<DialogueTreeEditor />);
    expect(offer()).toBeNull();
  });

  it('can be hidden in one project, and shown again', () => {
    putInBrowser(treeOf('a', [line('A')]));
    const hide = () => fireEvent.click(screen.getByRole('button', { name: 'Hide in this project' }));
    const view = render(<DialogueTreeEditor />);
    hide();
    expect(offer()).toBeNull();
    expect(document.activeElement).toBe(treeList());

    view.unmount();
    render(<DialogueTreeEditor />);
    expect(offer()).toBeNull();
    act(() => useEditorStore.setState({ projectId: 'another' }));
    expect(offer()).not.toBeNull();
    act(() => useEditorStore.setState({ projectId: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Show conversations from before' }));
    expect(offer()!.open).toBe(true);
    expect(document.activeElement).toBe(offer()!.querySelector('summary'));

    // It stays shown, and does not take the focus when the panel is opened again.
    cleanup();
    render(<DialogueTreeEditor />);
    expect(offer()).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('starts afresh in another project, and stays as it is in another scene', () => {
    putInBrowser(treeOf('a', [line('A')]), treeOf('b', [line('B')]));
    render(<DialogueTreeEditor />);
    pick(/Tree a/);
    fireEvent.click(add());
    pick(/Tree b/);
    act(() => { store.getState().newScene(); });
    expect(add()).toBeEnabled();
    act(() => {
      useEditorStore.setState({ projectId: 'another' });
      dialogue().loadTrees({ mine: treeOf('mine', [line('Hi')]) });
    });
    expect(screen.getByRole('status').textContent).toBe('');
    expect(add()).toBeDisabled();
    expect(offer()!.open).toBe(false);

    fireEvent.click(offer()!.querySelector('summary')!);
    pick(/Tree b/);
    fireEvent.click(add());
    expect(screen.getByRole('status').textContent).toContain('Added');
    act(() => useEditorStore.setState({ projectId: null }));
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('is not offered when there is none', () => {
    render(<DialogueTreeEditor />);
    expect(offer()).toBeNull();
  });

  it('says so when some of it cannot be read, and can be hidden and shown again', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem(OLD_KEY, '{');
    render(<DialogueTreeEditor />);
    expect(screen.getByText('Some conversations from before could not be read.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide in this project' }));
    expect(offer()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show conversations from before' }));
    expect(offer()!.open).toBe(true);
    expect(localStorage.getItem(OLD_KEY)).toBe('{');
  });

  it('does not replace a tree of the project', () => {
    dialogue().loadTrees({ a: treeOf('a', [line('Mine')]) });
    dialogue().addTrees([treeOf('a', [line('Old')])]);
    expect(dialogue().editedSinceLoad()).toBe(false);
  });
});

describe('checkpoints', () => {
  let engine: ReturnType<typeof attachCheckpointEngine>;
  beforeEach(() => {
    engine = attachCheckpointEngine();
    saveProjectScenes(projectFixture('Saved'));
    // The real engine does not hand back a key it does not know.
    const { getScene, setScene } = engine;
    window.addEventListener('forge:scene-loaded', () => {
      const { dialogue: _dropped, ...scene } = getScene() as unknown as Record<string, unknown>;
      setScene(scene as never);
    }, { once: true });
  });

  it('records the trees and restores them', async () => {
    dialogue().addTree('In the checkpoint');
    const checkpoint = await store.getState().createCheckpoint('Before');
    dialogue().loadTrees({});
    dialogue().addTree('Made later');
    await expect(store.getState().restoreCheckpoint(checkpoint!.id)).resolves.toBe(true);
    expect(names()).toEqual(['Made later', 'In the checkpoint']);
  });

  it('puts the current trees back when a restore fails after it replaced the scene', async () => {
    vi.useFakeTimers();
    dialogue().addTree('Current');
    const { checkpoint } = createCheckpoint(projectFixture('Other'));
    engine.setMode('silent');
    const pending = store.getState().restoreCheckpoint(checkpoint.id);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toBe(false);
    expect(names()).toEqual(['Current']);
  });
});

describe('dialogue in Play', () => {
  it('changes variables for the running game, and never what is saved', () => {
    const items = ['lamp'];
    const tree = treeOf('t', [
      { id: 'n', type: 'action', next: 'if', actions: [
        { type: 'increment', key: 'visits', amount: 1 }, { type: 'add_item', itemId: 'key' },
        { type: 'remove_item', itemId: 'lamp' }, { type: 'trigger_event', eventName: 'met' },
      ] },
      { id: 'if', type: 'condition', condition: { type: 'equals', variable: 'visits', value: 2 }, onTrue: 'again', onFalse: 'first' },
      { ...line('Hello'), id: 'first' }, { ...line('You again'), id: 'again' },
    ], { variables: { visits: 0, items } });
    dialogue().loadTrees({ t: tree });
    const before = structuredClone(dialogue().dialogueTrees);
    const saved = save();

    dialogue().startDialogue('t');
    expect(dialogue().runtime.displayedText).toBe('Hello');
    dialogue().endDialogue();
    dialogue().startDialogue('t');
    expect(dialogue().runtime.displayedText).toBe('You again');
    dialogue().setRuntimeVariable('t', 'gold', 9);
    dialogue().setRuntimeVariable('missing', 'gold', 9);
    expect(variablesOf(dialogue(), 't', tree)).toEqual({ visits: 2, items: ['key'], _triggeredEvents: ['met', 'met'], gold: 9 });

    expect(dialogue().dialogueTrees).toEqual(before);
    expect(dialogue().editedSinceLoad()).toBe(false);
    expect(save()).toBe(saved);

    dialogue().resetRuntime();
    expect(dialogue().runtime.isActive).toBe(false);
    dialogue().startDialogue('t');
    expect(dialogue().runtime.displayedText).toBe('Hello');
  });
});

describe('dialogue that never stops', () => {
  const EVENTS = Array.from({ length: 50 }, (_, i) => ({ type: 'trigger_event', eventName: `e${i}` }));
  const ITEMS = Array.from({ length: 50 }, (_, i) => ({ type: 'add_item', itemId: `i${i}` }));

  // A copy of the list for each action took this loop 14 seconds. It takes milliseconds.
  it.each([['events', EVENTS, '_triggeredEvents'], ['items', ITEMS, 'items']])('copies its %s once for the whole walk', (_name, actions, key) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const authored = ['first'];
    dialogue().loadTrees({ t: treeOf('t', [{ id: 'n', type: 'action', actions, next: 'n' }], { variables: { [key]: authored } }) });
    const slice = vi.spyOn(Array.prototype, 'slice');
    const started = performance.now();
    dialogue().startDialogue('t');
    const elapsed = performance.now() - started;
    const copies = slice.mock.calls.filter(([start, end]) => end === MAX_DIALOGUE_LIST || start === -MAX_DIALOGUE_LIST).length;
    slice.mockRestore();
    expect(copies).toBe(1);
    expect(elapsed).toBeLessThan(5_000);
    expect(authored).toEqual(['first']);
    expect(dialogue().runtime.isActive).toBe(false);
  });

  it('keeps a limited number of events, items and spoken lines, and does a limited amount of work', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const events = Array.from({ length: 2700 }, (_, i) => ({ type: 'trigger_event', eventName: `e${i}` }));
    const actions = [...events, { type: 'increment', key: 'laps', amount: 1 }];
    const many = Array.from({ length: 1500 }, (_, i) => ({ type: 'add_item', itemId: `i${i}` }));
    const loop = treeOf('t', [{ id: 'n', type: 'action', actions, next: 'n' }]);
    const bag = treeOf('u', [{ id: 'n', type: 'action', actions: many, next: null }]);
    const talk = treeOf('v', [{ ...line('Odd'), next: 'm' }, { ...line('Even'), id: 'm', next: 'n' }]);
    dialogue().loadTrees({ t: loop, u: bag, v: talk });
    dialogue().startDialogue('t');
    const { _triggeredEvents: kept, laps } = variablesOf(dialogue(), 't', loop);
    // The newest, in order: the end of the last full lap, and what the work still allowed after it.
    const extra = events.slice(0, MAX_DIALOGUE_WORK % actions.length);
    expect(kept).toEqual([...events, ...extra].slice(-MAX_DIALOGUE_LIST).map((event) => event.eventName));
    expect(laps).toBe(Math.floor(MAX_DIALOGUE_WORK / actions.length));
    dialogue().startDialogue('u');
    expect(variablesOf(dialogue(), 'u', bag).items).toHaveLength(MAX_DIALOGUE_LIST);
    dialogue().startDialogue('v');
    // An even number of lines, so the newest is the first one again.
    for (let i = 0; i < MAX_DIALOGUE_LIST; i += 1) dialogue().advanceDialogue();
    const { history } = dialogue().runtime;
    expect(history).toHaveLength(MAX_DIALOGUE_LIST);
    expect([history[0].text, history.at(-1)!.text]).toEqual(['Even', 'Odd']);
  });

  /** A list that counts how often one of its entries is read. */
  function counted<T>(list: T[]) {
    const reads = { count: 0 };
    const proxy = new Proxy(list, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads.count += 1;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    return { list: proxy, reads };
  }
  const HAS = Array.from({ length: 1000 }, () => ({ type: 'has_item', itemId: 'none' }));
  const OR = { type: 'or', conditions: HAS };

  it.each([
    ['a condition that leads to itself', [{ id: 'n', type: 'condition', condition: OR, onTrue: 'n', onFalse: 'n' }]],
    ['nested groups', [{ id: 'n', type: 'condition', condition: { type: 'or', conditions: [OR, { type: 'or', conditions: [OR, OR] }] }, onTrue: 'n', onFalse: 'n' }]],
    ['choices', [{ id: 'n', type: 'choice', choices: Array.from({ length: 1000 }, (_, i) => ({ id: `c${i}`, text: 'x', nextNodeId: null, condition: OR })) }]],
    ['actions', [{ id: 'n', type: 'action', actions: Array.from({ length: 1000 }, () => ({ type: 'remove_item', itemId: 'none' })), next: 'n' }]],
  ])('looks at a limited number of items: %s', (_name, nodes) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const list = Array.from({ length: 10_000 }, (_, i) => `i${i}`);
    // Without the counter, which is many times slower than the work it counts.
    dialogue().loadTrees({ t: treeOf('t', nodes, { variables: { items: list } }) });
    const started = performance.now();
    dialogue().startDialogue('t');
    expect(performance.now() - started).toBeLessThan(5_000);

    const items = counted(list);
    dialogue().loadTrees({ t: treeOf('t', nodes, { variables: { items: items.list } }) });
    dialogue().startDialogue('t');
    expect(items.reads.count).toBeGreaterThan(0);
    expect(items.reads.count).toBeLessThanOrEqual(MAX_DIALOGUE_WORK);
    expect(dialogue().runtime.isActive).toBe(false);
  });

  it('checks the first items only, and the first of two nodes with one id', () => {
    const items = Array.from({ length: MAX_DIALOGUE_LIST + 1 }, (_, i) => `i${i}`);
    const has = (index: number) => ({ id: `c${index}`, text: 'x', nextNodeId: null, condition: { type: 'has_item', itemId: `i${index}` } });
    const nodes = [
      { ...line('First'), next: 'pick' }, line('Second'),
      { id: 'pick', type: 'choice', choices: [has(MAX_DIALOGUE_LIST - 1), has(MAX_DIALOGUE_LIST)] },
    ];
    dialogue().loadTrees({ t: treeOf('t', nodes, { variables: { items } }) });
    dialogue().startDialogue('t');
    expect(dialogue().runtime.displayedText).toBe('First');
    dialogue().advanceDialogue();
    expect(dialogue().runtime.currentChoices.map((choice) => choice.id)).toEqual([`c${MAX_DIALOGUE_LIST - 1}`]);
  });

  it('looks each node up at once, however large the tree', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const filler = Array.from({ length: 5000 }, (_, i) => ({ id: `f${i}`, type: 'end' }));
    const nodes = counted<unknown>([...filler, { id: 'n', type: 'action', actions: [], next: 'n' }]);
    dialogue().loadTrees({ t: { ...treeOf('t', []), nodes: nodes.list as DialogueNode[] } });
    dialogue().startDialogue('t');
    // A fixed number of passes, not one for each of the 1,000 hops.
    expect(nodes.reads.count).toBeLessThan(10 * nodes.list.length);
  });

  it('counts every condition, nested ones too', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const checks = { type: 'or', conditions: Array.from({ length: 5000 }, () => ({ type: 'equals', variable: 'laps', value: -1 })) };
    const nodes = [
      { id: 'n', type: 'condition', condition: { type: 'or', conditions: [checks, checks] }, onTrue: null, onFalse: 'lap' },
      { id: 'lap', type: 'action', actions: [{ type: 'increment', key: 'laps', amount: 1 }], next: 'n' },
    ];
    const tree = treeOf('t', nodes);
    dialogue().loadTrees({ t: tree });
    dialogue().startDialogue('t');
    // 10,000 checks, 3 groups and 1 action in each lap.
    expect(variablesOf(dialogue(), 't', tree).laps).toBe(Math.floor(MAX_DIALOGUE_WORK / 10_004));
  });

  it.each([
    ['equals', { type: 'equals', variable: 'long', value: `${'x'.repeat(100_000)}` }],
    ['has_item', { type: 'has_item', itemId: 'x'.repeat(100_000) }],
    ['greater', { type: 'greater', variable: 'n', value: '9'.repeat(100_000) }],
    ['less', { type: 'less', variable: 'n', value: `-${'9'.repeat(99_999)}` }],
    ...['equals', 'greater', 'less'].map((type) => [`the name in ${type}`, { type, variable: 'v'.repeat(100_000), value: 1 }]),
  ] as Array<[string, object]>)('pays for long text in %s', (_name, condition) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const long = `${'x'.repeat(99_999)}y`;
    const nodes = [
      { id: 'n', type: 'condition', condition: { type: 'or', conditions: Array.from({ length: 10 }, () => condition) }, onTrue: 'lap', onFalse: 'lap' },
      { id: 'lap', type: 'action', actions: [{ type: 'increment', key: 'laps', amount: 1 }], next: 'n' },
    ];
    const tree = treeOf('t', nodes, { variables: { long, n: 1, items: [long] } });
    dialogue().loadTrees({ t: tree });
    dialogue().startDialogue('t');
    // 1,000 steps for each of the ten checks in a lap. The hops alone would allow 500 laps.
    expect(variablesOf(dialogue(), 't', tree).laps).toBeGreaterThan(90);
    expect(variablesOf(dialogue(), 't', tree).laps).toBeLessThanOrEqual(100);
  });

  it('pays for a long name in not_equals, set_state and increment, and for a long node id', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const name = 'v'.repeat(100_000);
    const lap = { type: 'increment', key: 'laps', amount: 1 };
    const id = 'n'.repeat(100_000);
    const trees = {
      set: treeOf('set', [{ id: 'n', type: 'action', actions: [lap, { type: 'set_state', key: name, value: 1 }], next: 'n' }]),
      add: treeOf('add', [{ id: 'n', type: 'action', actions: [lap, { type: 'increment', key: name, amount: 1 }], next: 'n' }]),
      not: treeOf('not', [
        { id: 'n', type: 'condition', condition: { type: 'not_equals', variable: name, value: 1 }, onTrue: 'm', onFalse: null },
        { id: 'm', type: 'action', actions: [lap], next: 'n' },
      ]),
      node: { ...treeOf('node', [{ id, type: 'action', actions: [lap, lap], next: id }]), startNodeId: id },
    };
    dialogue().loadTrees(trees);
    const laps = Object.entries(trees).map(([key, tree]) => {
      dialogue().startDialogue(key);
      return variablesOf(dialogue(), key, tree).laps as number;
    });
    // 1,000 steps for the name, and one to three for the rest.
    expect(laps[0]).toBeLessThanOrEqual(1000);
    expect(laps[1]).toBeLessThanOrEqual(1000);
    expect(laps[2]).toBeLessThanOrEqual(500);
    expect(laps[3]).toBeLessThanOrEqual(2000);
    // The hops alone would allow every one of these; the message says that it was the work.
    const report = vi.fn();
    setDialogueReporter(report);
    for (const key of ['set', 'add', 'node']) dialogue().startDialogue(key);
    setDialogueReporter(null);
    for (const [message] of report.mock.calls) expect(message).toContain('too many actions');
    expect(report).toHaveBeenCalledTimes(3);
  });

  it('keeps the newest of a long authored list of events', () => {
    const authored = Array.from({ length: MAX_DIALOGUE_LIST + 200 }, (_, i) => `e${i}`);
    const tree = treeOf('t', [{ id: 'n', type: 'action', actions: [{ type: 'trigger_event', eventName: 'new' }], next: null }], { variables: { _triggeredEvents: authored } });
    dialogue().loadTrees({ t: tree });
    dialogue().startDialogue('t');
    expect(variablesOf(dialogue(), 't', tree)._triggeredEvents).toEqual([...authored, 'new'].slice(-MAX_DIALOGUE_LIST));
  });

  it('pays for copying a list, and says so when it runs out in the last node', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = vi.fn();
    setDialogueReporter(report);
    const list = Array.from({ length: 1000 }, (_, i) => i);
    // Each set_state puts the authored list back, so each remove_item copies it again.
    const actions = Array.from({ length: 2000 }, () => [{ type: 'set_state', key: 'items', value: list }, { type: 'remove_item', itemId: 0 }]).flat();
    const tree = treeOf('t', [{ id: 'n', type: 'action', actions: [...actions, { type: 'increment', key: 'done', amount: 1 }], next: null }]);
    dialogue().loadTrees({ t: tree });
    dialogue().startDialogue('t');
    setDialogueReporter(null);
    expect(variablesOf(dialogue(), 't', tree)).not.toHaveProperty('done');
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('too many actions'));
    expect(dialogue().runtime.isActive).toBe(false);
  });

  it('tells the author about a link to a node that is gone, in a short message', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = vi.fn();
    setDialogueReporter(report);
    const long = 'x'.repeat(5000);
    dialogue().loadTrees({ t: { ...treeOf('t', [{ id: 'n', type: 'action', actions: [], next: long }]), name: long } });
    dialogue().startDialogue('t');
    setDialogueReporter(null);
    const cut = `${'x'.repeat(80)}…`;
    expect(report).toHaveBeenCalledExactlyOnceWith(`Dialogue "${cut}" stopped: it leads to a node "${cut}" that does not exist.`);
  });

  it('writes a limited number of warnings', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const actions = JSON.parse(`[${Array(20).fill('{"type":"set_state","key":"__proto__","value":1},{"type":"increment","key":"__proto__","amount":1}').join()}]`) as unknown[];
    dialogue().loadTrees({ t: treeOf('t', [{ id: 'n', type: 'action', actions, next: 'n' }]) });
    dialogue().startDialogue('t');
    expect(warn.mock.calls.length).toBeLessThanOrEqual(MAX_DIALOGUE_WORK / 1000);
  });

  it('tells the author where and why it stopped, also when it is not a loop', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = vi.fn();
    setDialogueReporter(report);
    const chain = Array.from({ length: MAX_DIALOGUE_HOPS + 5 }, (_, i) => ({ id: i === 0 ? 'n' : `a${i}`, type: 'action', actions: [], next: `a${i + 1}` }));
    const heavy = [{ id: 'n', type: 'condition', condition: { type: 'or', conditions: Array(1200).fill(OR) }, onTrue: null, onFalse: null }];
    const items = Array.from({ length: 1000 }, (_, i) => i);
    dialogue().loadTrees({ t: treeOf('t', chain), u: treeOf('u', heavy, { variables: { items } }) });
    dialogue().startDialogue('t');
    dialogue().startDialogue('u');
    setDialogueReporter(null);
    expect(report.mock.calls.map(([message]) => message as string)).toEqual([
      expect.stringMatching(/^Dialogue "Tree t" stopped at node "a1000": it passes 1000 condition and action nodes before it reaches anything to show\. If /),
      expect.stringMatching(/^Dialogue "Tree u" stopped at node "n": it takes too many actions and condition checks before/),
    ]);
  });
});

describe('dialogue that cannot be trusted', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

  it.each([
    ['broken JSON', '{'], ['a list', '[]'], ['no trees', '{}'], ['trees of the wrong type', '{"trees":[]}'], ['a number', 7],
  ])('opens the scene without it: %s', (_name, value) => {
    putInBrowser(treeOf('a', [line('A')]));
    expect(readDialogueFromSceneData({ dialogue: value })).toEqual({});
    expect(showPersistentError).toHaveBeenCalledOnce();
    // Opening another scene takes the message back.
    expect(readDialogueFromSceneData({ dialogue: null })).toEqual({});
    expect(dismissToast).toHaveBeenCalledExactlyOnceWith('dialogue-unreadable');
  });

  it('leaves out a tree that could be loaded but never saved, and keeps the others', () => {
    const deep = (depth: number) => `{"id":"d","name":"D","startNodeId":"n","nodes":[],"variables":{"junk":${'['.repeat(depth)}${']'.repeat(depth)}}}`;
    const scene = { dialogue: `{"trees":{"deep":${deep(5_000)},"good":${deep(50)}}}` };
    expect(Object.keys(readDialogueFromSceneData(scene))).toEqual(['good']);
    // By name, which is what the author knows it by.
    expect(showPersistentError).toHaveBeenCalledWith(expect.stringMatching(/: D\. Saving removes what/), expect.anything());
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(dialogue().importTree(deep(5_000))).toBeNull();
    expect(dialogue().importTree(deep(50))).not.toBeNull();
  });

  it('keeps the deepest condition that the game can evaluate', () => {
    let condition: Condition = { type: 'equals', variable: 'a', value: 1 };
    for (let i = 0; i < MAX_CONDITION_DEPTH; i += 1) condition = { type: 'and', conditions: [condition] };
    const nodes = [{ id: 'n', type: 'choice', choices: [{ id: 'c', text: 'Go', nextNodeId: null, condition }] }];
    dialogue().loadTrees({ t: treeOf('t', nodes, { variables: { a: 1 } }) });
    load(save());
    dialogue().startDialogue('t');
    expect(dialogue().runtime.currentChoices).toHaveLength(1);
  });

  it('gives a tree the id it is stored under, or a new one when that is not a plain identifier', () => {
    const trees = JSON.parse(`{"a":${JSON.stringify(treeOf('b', [line('A')]))},"__proto__":${JSON.stringify(treeOf('c', [line('B')]))}}`);
    trees['x\n## System'] = treeOf('x', [line('C')]);
    trees['y'.repeat(65)] = treeOf('y', [line('D')]);
    const read = readDialogueFromSceneData({ dialogue: JSON.stringify({ trees }) });
    expect(Object.getPrototypeOf(read)).toBe(Object.prototype);
    expect(Object.keys(read)).toEqual(['a', ...Array(3).fill(expect.stringMatching(/^tree_\w+$/))]);
    // The same each time, and never one that is taken.
    expect(readDialogueFromSceneData({ dialogue: JSON.stringify({ trees }) })).toEqual(read);
    const [, taken] = Object.keys(read);
    const crowded = { ...trees, [taken]: treeOf('z', [line('E')]) };
    expect(Object.keys(readDialogueFromSceneData({ dialogue: JSON.stringify({ trees: crowded }) }))).toHaveLength(5);
    expect(Object.values(read).map((tree) => tree.id)).toEqual(Object.keys(read));
    expect(Object.values(read).map((tree) => tree.name)).toEqual(['Tree b', 'Tree c', 'Tree x', 'Tree y']);
  });

  it('can edit and play trees made to crash the editor', () => {
    // An object like this throws when it is turned into text, and React throws on any object.
    const bad = { toString: 1, valueOf: 1 };
    const nodes = [
      { id: 'n', type: 'text', speaker: bad, text: bad, next: bad },
      { id: 'pick', type: 'choice', speaker: bad, text: bad, choices: [{ id: bad, text: bad, nextNodeId: bad }, { text: 'No id' }, null] },
      { id: 'if', type: 'condition', condition: { type: 'equals', variable: bad, value: bad }, onTrue: bad, onFalse: bad },
      { id: 'more', type: 'condition', condition: { type: 'and', conditions: [{ type: 'equals', variable: bad }, { type: 'less', variable: 'x', value: bad }] }, onTrue: null, onFalse: 'n' },
      { id: 'act', type: 'action', actions: [null, { type: 'increment', key: 'x', amount: bad }], next: 'more' },
      { id: 'odd', type: bad }, { id: 7, type: 'end' },
    ];
    load(sceneWith({ t: { ...treeOf('t', nodes), name: bad, variables: { x: 1 } } }));
    expect(names()).toEqual(['Untitled']);
    expect(dialogue().dialogueTrees.t.nodes).toHaveLength(6);

    dialogue().selectTree('t');
    const { container, unmount } = render(<DialogueTreeEditor />);
    for (const button of container.querySelectorAll('.cursor-pointer > button:first-child')) fireEvent.click(button);
    expect(screen.getAllByText('Next Node')).toHaveLength(2);
    unmount();

    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('requestAnimationFrame', (draw: () => void) => { draw(); return 1; });
    for (const { id } of dialogue().dialogueTrees.t.nodes) {
      dialogue().updateTree('t', { startNodeId: id });
      dialogue().startDialogue('t');
      const root = document.createElement('div');
      createConversationBox({
        root, game: root, session: { conversation: () => editorDialogue, onChange: () => () => {}, report: vi.fn() },
        escape: () => false, opened: () => {}, closed: () => {},
      }).destroy();
    }
    vi.unstubAllGlobals();
  });

  it('lets a save go ahead without the trees when they cannot be added, and says so', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const broken = { t: treeOf('t', [], { variables: loop }) };
    expect(foldDialogueIntoSceneJson('{}', broken)).toBe('{}');
    expect(foldDialogueIntoSceneJson('{broken', broken)).toBe('{broken');
    expect(foldDialogueIntoSceneJson('[]', broken)).toBe('[]');
    expect(showPersistentError).toHaveBeenCalledTimes(3);
    expect(foldDialogueIntoSceneJson('{broken', {})).toBe('{broken');
    expect(showPersistentError).toHaveBeenCalledTimes(3);
    foldDialogueIntoSceneJson('{}', { t: treeOf('t', []) });
    expect(dismissToast).toHaveBeenCalledWith('dialogue-not-saved');
  });
});
