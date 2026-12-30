// @vitest-environment jsdom
/**
 * Dialogue in Play (#10570): the engine's events, the stores, the script runner and the
 * script worker, all real. Only the thread between the last two is replaced, by a queue
 * that copies each message as a real worker does.
 */
import * as toasts from '@/lib/toast';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { handleGameEvent } from '@/hooks/events/gameEvents';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { getScriptCollisionCallback, useScriptRunner } from '../useScriptRunner';
import { MAX_COMMANDS_PER_FRAME, MAX_DIALOGUE_MESSAGES_PER_FRAME, MAX_DIALOGUE_STARTS_PER_FRAME } from '../scriptLimits';
import { editorDialogue, MAX_VARIABLES_SIZE, MAX_WAITING_DIALOGUES, onDialogueEvent, takeDialogueWork, useDialogueStore, type DialogueTree } from '@/stores/dialogueStore';
import { connectDialogue, MAX_CORRECTIONS } from '../dialogueBridge';
import { audioManager } from '@/lib/audio/audioManager';
import { useEditorStore } from '@/stores/editorStore';

type Message = Record<string, unknown>;

let queue: Array<() => void> = [];
/** Deliver every message, and those that they lead to. */
const deliver = () => { while (queue.length > 0) queue.shift()!(); };

class RealWorker {
  /** The one that was made last. */
  static worker: RealWorker | null = null;
  /** Sent before the scripts, because the loop limit is built into them. */
  static limits: Message = {};
  onmessage: ((event: { data: Message }) => void) | null = null;
  private stopped = false;
  scope: { onmessage?: (event: { data: Message }) => void; postMessage: (data: unknown) => void };
  constructor() {
    RealWorker.worker = this;
    this.scope = {
      postMessage: (data) => {
        const copy = structuredClone(data) as Message;
        queue.push(() => { if (!this.stopped) this.onmessage?.({ data: copy }); });
      },
    };
    const { scope } = this;
    // Each worker is a fresh copy of the module, with its own globals.
    vi.stubGlobal('self', scope);
    loadWorker();
    vi.stubGlobal('self', window);
    this.postMessage({ type: 'set_limits', ...RealWorker.limits });
  }
  postMessage(data: unknown) {
    const copy = structuredClone(data) as Message;
    queue.push(() => {
      if (this.stopped) return;
      vi.stubGlobal('self', this.scope);
      this.scope.onmessage?.({ data: copy });
      vi.stubGlobal('self', window);
    });
  }
  terminate() { this.stopped = true; }
}
/** Puts the worker's handler on the current `self`. Set before each test, because a module loads asynchronously. */
let loadWorker: () => void;

const send = (name: string, data: Message) => act(() => {
  const handled = handleGameEvent(name, data, vi.fn() as never, vi.fn() as never)
    || handleTransformEvent(name, data, vi.fn() as never, vi.fn() as never);
  expect(handled).toBe(true);
  deliver();
});
const mode = (value: string) => { send('ENGINE_MODE_CHANGED', { mode: value }); act(deliver); };
const enterTrigger = (treeId: string) =>
  send('GAME_EVENT', { eventName: 'dialogue_trigger', sourceEntityId: 'npc', targetEntityId: treeId });
const TICK = { entities: {}, entityInfos: {}, inputState: { pressed: {}, justPressed: {}, justReleased: {}, axes: {} } };
const tick = () => send('PLAY_TICK', TICK);
const dialogue = (act_: () => void) => act(() => { act_(); deliver(); });

const text = (id: string, words: string, next: string | null = null) => ({ id, type: 'text', speaker: 'Guard', text: words, next });
const tree = (id: string, nodes: unknown[], variables = {}): DialogueTree =>
  ({ id, name: id, startNodeId: (nodes[0] as { id: string }).id, variables, nodes }) as DialogueTree;
const GATE = tree('gate', [
  text('hello', 'Halt!', 'count'),
  { id: 'count', type: 'action', actions: [{ type: 'increment', key: 'visits', amount: 1 }], next: 'ask' },
  { id: 'ask', type: 'choice', text: 'Well?', choices: [
    { id: 'pay', text: 'Pay', nextNodeId: 'thanks' }, { id: 'leave', text: 'Leave', nextNodeId: null },
  ] },
  text('thanks', 'Go on.'),
], { visits: 0, gold: 5 });

const LOGGER = `
  function onStart() {
    forge.dialogue.onStart(function (id) { forge.log("start " + id + " active=" + forge.dialogue.isActive()); });
    forge.dialogue.onEnd(function () { forge.log("end active=" + forge.dialogue.isActive() + " visits=" + forge.dialogue.getVariable("gate", "visits")); });
    forge.dialogue.onChoice(function (id, words) { forge.log("choice " + id + " " + words); });
  }`;
const setScripts = (...sources: string[]) => useEditorStore.setState({
  primaryId: null, primaryScript: null,
  allScripts: Object.fromEntries(sources.map((source, index) => [`e${index}`, { source, enabled: true }])),
});
const logs = () => useEditorStore.getState().scriptLogs.map((entry) => entry.message);
const runtime = () => useDialogueStore.getState().runtime;
const engine = vi.fn((_command: string, _payload: unknown) => ({ success: true }));

beforeEach(async () => {
  vi.clearAllMocks();
  queue = [];
  vi.resetModules();
  // The handler closes over its module's state, so one module is one worker. Load a few.
  const handlers: Array<(event: { data: Message }) => void> = [];
  for (let i = 0; i < 3; i += 1) {
    const scope = {} as { onmessage?: (event: { data: Message }) => void };
    vi.stubGlobal('self', scope);
    vi.resetModules();
    await import('../scriptWorker');
    handlers.push(scope.onmessage!);
  }
  vi.stubGlobal('self', window);
  loadWorker = () => { (self as unknown as { onmessage: unknown }).onmessage = handlers.shift(); };
  vi.stubGlobal('Worker', RealWorker);
  RealWorker.limits = {};
  useEditorStore.setState({ engineMode: 'edit', gameWon: false });
  useEditorStore.getState().clearScriptLogs();
  useDialogueStore.getState().loadTrees({ gate: GATE, other: tree('other', [text('o', 'Other')]) });
  // Without a script there is no worker.
  setScripts('');
  renderHook(() => useScriptRunner({ wasmModule: { handle_command: engine } }));
});
afterEach(() => {
  mode('edit');
  cleanup();
  vi.unstubAllGlobals();
});

describe('Dialogue Trigger', () => {
  it('starts its dialogue in Play', () => {
    mode('play');
    enterTrigger('gate');
    expect(runtime()).toMatchObject({ isActive: true, activeTreeId: 'gate', displayedText: 'Halt!' });
  });

  it('starts it even when the engine fires before the scripts have started', () => {
    // The player can stand on the trigger when Play starts, and it fires only once.
    act(() => {
      handleTransformEvent('ENGINE_MODE_CHANGED', { mode: 'play' }, vi.fn() as never, vi.fn() as never);
      handleGameEvent('GAME_EVENT', { eventName: 'dialogue_trigger', sourceEntityId: 'npc', targetEntityId: 'gate' }, vi.fn() as never, vi.fn() as never);
    });
    setScripts(LOGGER);
    act(deliver);
    expect(runtime().isActive).toBe(true);
  });

  it('tells a script about a dialogue that started before it did', () => {
    setScripts(LOGGER);
    act(() => {
      handleTransformEvent('ENGINE_MODE_CHANGED', { mode: 'play' }, vi.fn() as never, vi.fn() as never);
      handleGameEvent('GAME_EVENT', { eventName: 'dialogue_trigger', sourceEntityId: 'npc', targetEntityId: 'gate' }, vi.fn() as never, vi.fn() as never);
    });
    act(deliver);
    expect(logs()).toEqual(['start gate active=true']);
  });

  it('does not interrupt a dialogue: its own runs next, once', () => {
    mode('play');
    enterTrigger('gate');
    enterTrigger('gate');
    enterTrigger('other');
    enterTrigger('other');
    expect(runtime().activeTreeId).toBe('gate');
    dialogue(() => useDialogueStore.getState().endDialogue());
    tick();
    tick();
    expect(runtime().activeTreeId).toBe('other');
    dialogue(() => useDialogueStore.getState().endDialogue());
    tick();
    tick();
    expect(runtime().isActive).toBe(false);
  });

  it('starts at most one dialogue in a frame, however many triggers fire', () => {
    const ids = Array.from({ length: 5000 }, (_, i) => `t${i}`);
    useDialogueStore.getState().loadTrees(Object.fromEntries(ids.map((id) => [id, tree(id, [{ id: 'e', type: 'end' }])])));
    mode('play');
    let starts = 0;
    const stop = onDialogueEvent((event) => { if (event.type === 'start') starts += 1; });
    act(() => {
      for (const id of ids) {
        handleGameEvent('GAME_EVENT', { eventName: 'dialogue_trigger', sourceEntityId: 'npc', targetEntityId: id }, vi.fn() as never, vi.fn() as never);
      }
    });
    expect(starts).toBe(1);
    expect(useDialogueStore.getState().waitingTreeIds).toHaveLength(MAX_WAITING_DIALOGUES);
    expect(logs().filter((line) => line.includes('are waiting'))).toHaveLength(1);
    let most = 0;
    for (let i = 0; i < 2 * MAX_WAITING_DIALOGUES + 2; i += 1) {
      const before = starts;
      // The other form of the same event.
      send('PLAY_TICK_DELTA', { entities: {}, removed: [], inputState: TICK.inputState });
      enterTrigger('t0');
      most = Math.max(most, starts - before);
    }
    expect(most).toBe(1);
    expect(starts).toBeGreaterThan(MAX_WAITING_DIALOGUES);
    stop();
  });

  it('says in the script console, once, why a dialogue did not start', () => {
    useDialogueStore.getState().loadTrees({
      lost: { ...tree('lost', [text('a', 'Hi')]), startNodeId: 'gone' },
      broken: { id: 'broken' } as unknown as DialogueTree,
    });
    setScripts('function onUpdate() { forge.dialogue.start("scripted"); }');
    mode('play');
    for (const id of ['missing', 'missing', 'lost', 'broken']) { enterTrigger(id); tick(); tick(); }
    const about = (words: string) => logs().filter((line) => line.includes(words));
    expect(about('Dialogue "missing" did not start: this scene has no dialogue with that ID')).toHaveLength(1);
    expect(about('Dialogue "scripted" did not start')).toHaveLength(1);
    expect(about('Dialogue "lost" did not start: its first node does not exist')).toHaveLength(1);
    expect(about('Dialogue "broken" did not start: it could not be read')).toHaveLength(1);
    // Again in the next session, now with the name of the object, even behind another dialogue.
    mode('edit');
    const { sceneGraph } = useEditorStore.getState();
    useEditorStore.setState({ sceneGraph: { ...sceneGraph, nodes: { npc: { entityId: 'npc', name: 'Guard', parentId: null, children: [], components: [], visible: true } } } });
    mode('play');
    enterTrigger('missing');
    useEditorStore.setState({ sceneGraph });
    expect(about('Dialogue "missing" from the Dialogue Trigger on "Guard" did not start')).toHaveLength(1);
  });

  it('does not fill the console with names that a script makes up', () => {
    setScripts('var n = 0; function onUpdate() { forge.dialogue.start("made-up-" + n); n += 1; }');
    mode('play');
    for (let i = 0; i < 40; i += 1) tick();
    expect(logs().filter((line) => line.includes('did not start'))).toHaveLength(20);
  });

  it('does nothing after Stop, or for a tree that is gone', () => {
    enterTrigger('gate');
    expect(runtime().isActive).toBe(false);
    mode('play');
    enterTrigger('missing');
    enterTrigger('__proto__');
    expect(runtime().isActive).toBe(false);
  });
});

describe('Play and pause', () => {
  it('drops what a preview in the editor left open, and keeps the dialogue through a pause', () => {
    dialogue(() => {
      useDialogueStore.getState().startDialogue('other');
      useDialogueStore.getState().setRuntimeVariable('gate', 'visits', 9);
    });
    mode('play');
    expect(runtime().isActive).toBe(false);
    expect(useDialogueStore.getState().runtimeVariables).toEqual({});

    enterTrigger('gate');
    mode('paused');
    mode('play');
    expect(runtime().activeTreeId).toBe('gate');
  });

  it('does not count a pause as time in the game', () => {
    setScripts('function onUpdate(dt) { forge.log(dt < 1 ? "short" : "long " + dt); }');
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    mode('play');
    now.mockReturnValue(1016);
    tick();
    mode('paused');
    now.mockReturnValue(61_000);
    mode('play');
    tick();
    now.mockRestore();
    expect(logs()).toEqual(['short', 'short']);
  });

  it('still tells the scripts what the engine reports as the game pauses', () => {
    setScripts(`function onStart() {
      forge.game.onWin(function () { forge.log("won"); });
      forge.physics.onCollisionExit(entityId, function () { forge.log("apart"); });
    }`);
    mode('play');
    mode('paused');
    send('GAME_EVENT', { eventName: 'game_win', sourceEntityId: null, targetEntityId: null });
    act(() => { getScriptCollisionCallback()!({ entityA: 'e0', entityB: 'wall', started: false }); deliver(); });
    expect(logs()).toEqual(['won', 'apart']);
    mode('edit');
    expect(getScriptCollisionCallback()).toBeNull();
  });

  it('stops talking to the scripts after Stop', () => {
    mode('play');
    mode('edit');
    const post = vi.spyOn(RealWorker.prototype, 'postMessage');
    dialogue(() => {
      useDialogueStore.getState().startDialogue('gate');
      useDialogueStore.getState().setRuntimeVariable('gate', 'visits', 9);
    });
    expect(post).not.toHaveBeenCalled();
    post.mockRestore();
  });
});

describe('dialogue functions in scripts', () => {
  it('calls each callback once per event, in every script, with the right values', () => {
    setScripts(LOGGER, LOGGER);
    mode('play');
    const twice = (line: string) => [line, line];
    enterTrigger('gate');
    expect(logs()).toEqual(twice('start gate active=true'));
    dialogue(() => useDialogueStore.getState().advanceDialogue());
    dialogue(() => useDialogueStore.getState().selectChoice('pay'));
    dialogue(() => useDialogueStore.getState().advanceDialogue());
    expect(logs().slice(2)).toEqual([...twice('choice pay Pay'), ...twice('end active=false visits=1')]);
    dialogue(() => useDialogueStore.getState().endDialogue());
    expect(logs()).toHaveLength(6);
  });

  it('ends the dialogue at a choice that leads nowhere, which the editor calls (End)', () => {
    setScripts(LOGGER);
    mode('play');
    enterTrigger('gate');
    dialogue(() => useDialogueStore.getState().advanceDialogue());
    dialogue(() => useDialogueStore.getState().selectChoice('leave'));
    expect(runtime().isActive).toBe(false);
    expect(logs().slice(1)).toEqual(['choice leave Leave', 'end active=false visits=1']);
  });

  it('reports the end of a dialogue that another one replaces', () => {
    setScripts(LOGGER);
    mode('play');
    enterTrigger('gate');
    dialogue(() => useDialogueStore.getState().startDialogue('other'));
    expect(logs()).toEqual(['start gate active=true', 'end active=false visits=0', 'start other active=true']);
  });

  it('reads authored values, its own changes at once, and those the dialogue makes', () => {
    setScripts(`function onStart() {
      var get = function (tree, key) { return forge.dialogue.getVariable(tree, key); };
      forge.log([get("gate", "gold"), get("gate", "none"), get("missing", "x"), get("gate", "toString"), get("__proto__", "x")].join());
      forge.dialogue.setVariable("gate", "gold", 7);
      forge.dialogue.setVariable("missing", "x", 1);
      forge.log(get("gate", "gold") + " " + get("missing", "x"));
      forge.dialogue.onChoice(function () { forge.log(get("gate", "gold") + " " + get("gate", "visits")); });
    }`);
    mode('play');
    expect(logs()).toEqual(['5,,,,', '7 undefined']);
    enterTrigger('gate');
    dialogue(() => useDialogueStore.getState().advanceDialogue());
    dialogue(() => useDialogueStore.getState().selectChoice('pay'));
    expect(logs().at(-1)).toBe('7 1');
    expect(useDialogueStore.getState().dialogueTrees.gate.variables).toEqual({ visits: 0, gold: 5 });
  });

  it('carries out what a callback asks for, and survives one that throws', () => {
    setScripts(
      'function onStart() { forge.dialogue.onStart(function () { throw new Error("oops"); }); }',
      'function onStart() { forge.dialogue.onStart(function () { forge.setPosition("door", 1, 2, 3); }); }',
    );
    mode('play');
    engine.mockClear();
    // Not by a trigger, whose own message would also carry the command.
    dialogue(() => useDialogueStore.getState().startDialogue('gate'));
    expect(engine).toHaveBeenCalledWith('update_transform', expect.objectContaining({ entityId: 'door', position: [1, 2, 3] }));
    expect(logs().join()).toContain('oops');
  });

  it('leaves nothing behind after Stop', () => {
    setScripts(LOGGER);
    mode('play');
    enterTrigger('gate');
    enterTrigger('other');
    dialogue(() => useDialogueStore.getState().setRuntimeVariable('gate', 'visits', 9));
    mode('edit');
    expect(runtime().isActive).toBe(false);

    useEditorStore.getState().clearScriptLogs();
    setScripts('function onStart() { forge.log(forge.dialogue.isActive() + " " + forge.dialogue.getVariable("gate", "visits")); }');
    mode('play');
    expect(runtime().isActive).toBe(false);
    enterTrigger('gate');
    dialogue(() => useDialogueStore.getState().endDialogue());
    expect(runtime().isActive).toBe(false);
    expect(logs()).toEqual(['false 0']);
  });
});

describe('commands from the other callbacks', () => {
  it('reach the engine, though they run between two ticks', () => {
    setScripts(`function onStart() {
      forge.game.onWin(function () { forge.setPosition("flag", 0, 1, 0); });
      forge.physics.onCollisionEnter(entityId, function () { forge.setPosition("hit", 0, 1, 0); });
    }`);
    mode('play');
    engine.mockClear();
    send('GAME_EVENT', { eventName: 'game_win', sourceEntityId: null, targetEntityId: null });
    expect(engine).toHaveBeenCalledWith('update_transform', expect.objectContaining({ entityId: 'flag' }));
    act(() => { getScriptCollisionCallback()!({ entityA: 'e0', entityB: 'wall', started: true }); deliver(); });
    expect(engine).toHaveBeenCalledWith('update_transform', expect.objectContaining({ entityId: 'hit' }));
  });
});

describe('limits on scripts', () => {
  const commandsSent = () => engine.mock.calls.filter(([command]) => command === 'update_transform').length;
  const MOVE = 'function move(n) { for (var i = 0; i < n; i++) forge.setPosition("e" + i, 0, 0, 0); }';
  const collide = (entityA = 'e0') => act(() => { getScriptCollisionCallback()!({ entityA, entityB: 'wall', started: true }); deliver(); });
  const win = () => {
    // The scripts hear of a win once per game (#10704), and one test needs the callback more often.
    useEditorStore.setState({ gameWon: false });
    send('GAME_EVENT', { eventName: 'game_win', sourceEntityId: null, targetEntityId: null });
  };

  it('share one command budget between the hooks and the callbacks of a tick', () => {
    setScripts(`${MOVE}
      function onStart() {
        forge.dialogue.onStart(function () { move(40); });
        forge.game.onWin(function () { move(40); });
        forge.physics.onCollisionEnter(entityId, function () { move(40); });
      }
      function onUpdate() { move(50); }`);
    mode('play');
    engine.mockClear();
    tick();
    expect(commandsSent()).toBe(50);
    dialogue(() => useDialogueStore.getState().startDialogue('gate'));
    win();
    collide();
    expect(commandsSent()).toBe(100);
    expect(logs().join()).toContain('Command limit exceeded');
    tick();
    expect(commandsSent()).toBe(150);
  });

  it('let scripts start a limited number of dialogues in a frame', () => {
    setScripts('function onStart() { forge.dialogue.onEnd(function () { forge.dialogue.start("gone"); }); forge.dialogue.start("gone"); }');
    // Ends at once, so each end starts the next.
    useDialogueStore.getState().loadTrees({ gone: tree('gone', [{ id: 'e', type: 'end' }]) });
    const starts = vi.fn();
    const stop = onDialogueEvent((event) => { if (event.type === 'start') starts(); });
    mode('play');
    expect(starts).toHaveBeenCalledTimes(MAX_DIALOGUE_STARTS_PER_FRAME);
    expect(logs().filter((line) => line.includes('forge.dialogue too often'))).toHaveLength(1);
    // A trigger is not a script, and still works.
    enterTrigger('gone');
    expect(starts).toHaveBeenCalledTimes(MAX_DIALOGUE_STARTS_PER_FRAME + 1);
    stop();
  });

  it.each([
    ['walks', tree('big', [
      text('n', 'Hi', 'a'),
      { id: 'a', type: 'condition', condition: { type: 'or', conditions: Array.from({ length: 900 }, () => ({ type: 'has_item', itemId: 'none' })) }, onTrue: 'n', onFalse: 'n' },
    ], { items: Array.from({ length: 1000 }, (_, i) => i) })],
    ['nodes', tree('big', [text('n', 'Hi', 'n'), ...Array.from({ length: 25_000 }, (_, i) => ({ id: `${i}`, type: 'end' }))])],
    ['variables', tree('big', [text('n', 'Hi', 'a'), { id: 'a', type: 'action', actions: [], next: 'n' }],
      Object.fromEntries(Array.from({ length: 25_000 }, (_, i) => [`k${i}`, i])))],
  ])('let all dialogue calls of a frame do the work of about one walk: %s', (_name, big) => {
    useDialogueStore.getState().loadTrees({ big });
    mode('play');
    const lines = vi.fn();
    const stop = useDialogueStore.subscribe((now, before) => { if (now.runtime.history.length > before.runtime.history.length) lines(); });
    const flood = () => act(() => {
      RealWorker.worker!.onmessage!({ data: { type: 'dialogue_start', treeId: 'big' } });
      for (let i = 0; i < 60; i += 1) RealWorker.worker!.onmessage!({ data: { type: 'dialogue_advance' } });
      for (let i = 0; i < 30; i += 1) RealWorker.worker!.onmessage!({ data: { type: 'dialogue_set_variable', treeId: 'big', key: `new${i}`, value: i } });
    });
    flood();
    const first = lines.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThanOrEqual(3);
    expect(logs().filter((line) => line.includes('forge.dialogue too often'))).toHaveLength(1);
    // A script can still end it, and the next frame has a budget of its own.
    act(() => { RealWorker.worker!.onmessage!({ data: { type: 'dialogue_end' } }); });
    expect(runtime().isActive).toBe(false);
    tick();
    flood();
    expect(lines.mock.calls.length).toBeGreaterThan(first);
    stop();
  });

  it('count the copy that each set variable makes', () => {
    const variables = Object.fromEntries(Array.from({ length: 25_000 }, (_, i) => [`k${i}`, i]));
    useDialogueStore.getState().loadTrees({ big: tree('big', [text('n', 'Hi')], variables) });
    mode('play');
    act(() => {
      for (let i = 0; i < 90; i += 1) RealWorker.worker!.onmessage!({ data: { type: 'dialogue_set_variable', treeId: 'big', key: `new${i}`, value: i } });
    });
    expect(Object.keys(useDialogueStore.getState().runtimeVariables.big)).toHaveLength(25_001);
  });

  it('send the worker only the variables that changed, once for a tick', () => {
    mode('play');
    const post = vi.spyOn(RealWorker.prototype, 'postMessage');
    const sent = () => post.mock.calls.map(([message]) => message as Message).filter((message) => message.type === 'DIALOGUE_VARIABLES');
    dialogue(() => {
      for (let i = 1; i <= 20; i += 1) useDialogueStore.getState().setRuntimeVariable('gate', 'gold', i);
      useDialogueStore.getState().setRuntimeVariable('gate', 'visits', 0);
    });
    expect(sent()).toEqual([]);
    tick();
    tick();
    expect(sent()).toEqual([{ type: 'DIALOGUE_VARIABLES', changed: { gate: { gold: 20 } }, replace: false, seen: 0 }]);
    // Another scene has other trees, and none of the old variables.
    dialogue(() => useDialogueStore.getState().loadTrees({ other: tree('other', [text('o', 'Other')], { a: 1 }) }));
    tick();
    expect(sent().at(-1)).toEqual({ type: 'DIALOGUE_VARIABLES', changed: { other: { a: 1 } }, replace: true, seen: 0 });
    // Also when nothing was changed in the last one.
    dialogue(() => useDialogueStore.getState().loadTrees({ third: tree('third', [text('o', 'Third')], { b: 2 }) }));
    tick();
    expect(sent().at(-1)).toEqual({ type: 'DIALOGUE_VARIABLES', changed: { third: { b: 2 } }, replace: true, seen: 0 });
    post.mockRestore();
  });

  it('let a script see a variable that something else changed, from the next tick', () => {
    setScripts('function onUpdate() { forge.log("gold " + forge.dialogue.getVariable("gate", "gold") + " " + forge.dialogue.getVariable("gate", "visits")); }');
    mode('play');
    dialogue(() => useDialogueStore.getState().setRuntimeVariable('gate', 'gold', 8));
    tick();
    expect(logs()).toEqual(['gold 8 0']);
  });

  it('never give a script back an older value of its own', () => {
    setScripts(`var n = 0;
      function onUpdate() { forge.log("has " + forge.dialogue.getVariable("gate", "gold")); n += 1; forge.dialogue.setVariable("gate", "gold", n); }`);
    mode('play');
    const post = vi.spyOn(RealWorker.prototype, 'postMessage');
    // The worker is slow, and its answers wait for the main thread.
    act(() => {
      for (let i = 0; i < 3; i += 1) handleGameEvent('PLAY_TICK', TICK, vi.fn() as never, vi.fn() as never);
      queue.shift()!();
      queue.splice(2, queue.length - 2).forEach((step) => step());
      handleGameEvent('PLAY_TICK', TICK, vi.fn() as never, vi.fn() as never);
      deliver();
    });
    tick();
    expect(logs()).toEqual(['has 5', 'has 1', 'has 2']);
    expect(post.mock.calls.map(([message]) => (message as Message).type)).not.toContain('DIALOGUE_VARIABLES');
    post.mockRestore();
  });

  it('keep what a script set after the main thread sent something newer than it knew', () => {
    setScripts(`function onStart() { forge.game.onWin(function () { forge.dialogue.setVariable("gate", "gold", 3); }); }
      function onUpdate() { forge.log("has " + forge.dialogue.getVariable("gate", "gold")); }`);
    mode('play');
    act(() => {
      // Sent to the worker, which sets the variable before it arrives.
      useDialogueStore.getState().setRuntimeVariable('gate', 'gold', 2);
      handleGameEvent('GAME_EVENT', { eventName: 'game_win', sourceEntityId: null, targetEntityId: null }, vi.fn() as never, vi.fn() as never);
      handleGameEvent('PLAY_TICK', TICK, vi.fn() as never, vi.fn() as never);
      deliver();
    });
    tick();
    expect(logs()).toEqual(['has 3', 'has 3']);
    expect(useDialogueStore.getState().runtimeVariables.gate.gold).toBe(3);
  });

  it('send the script a value that something else set after its own', () => {
    setScripts(`function onStart() { forge.dialogue.setVariable("gate", "gold", 7); }
      function onUpdate() { forge.log("has " + forge.dialogue.getVariable("gate", "gold")); }`);
    mode('play');
    // Back to the value of before, so that nothing seems to have changed.
    dialogue(() => useDialogueStore.getState().setRuntimeVariable('gate', 'gold', 5));
    tick();
    expect(logs()).toEqual(['has 5']);
  });

  it('correct a script whose variable was refused', () => {
    setScripts(`function onStart() {
        for (var i = 0; i < ${MAX_DIALOGUE_MESSAGES_PER_FRAME}; i++) forge.dialogue.setVariable("gate", "visits", i);
        forge.dialogue.setVariable("gate", "gold", 100);
        forge.dialogue.setVariable("gate", "new", 1);
      }
      function onUpdate() { forge.log(["gold", "new", "visits"].map(function (key) { return forge.dialogue.getVariable("gate", key); }).join()); }`);
    mode('play');
    tick();
    expect(logs().at(-1)).toBe(`5,,${MAX_DIALOGUE_MESSAGES_PER_FRAME - 1}`);
  });

  it('correct only a few of a flood of refused variables, and never send everything again', () => {
    const variables = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i]));
    useDialogueStore.getState().loadTrees({ big: tree('big', [text('n', 'Hi')], variables), gate: GATE });
    mode('play');
    const { worker } = RealWorker;
    const post = vi.spyOn(RealWorker.prototype, 'postMessage');
    const sent = () => post.mock.calls.map(([message]) => message as Message).filter((message) => message.type === 'DIALOGUE_VARIABLES');
    let count = 0;
    const flood = (names: number) => act(() => {
      for (let i = 0; i < names; i += 1) {
        worker!.onmessage!({ data: { type: 'dialogue_set_variable', treeId: 'big', key: `k${i}`, value: 'x'.repeat(500), count: count += 1 } });
      }
    });
    for (let frame = 0; frame < 5; frame += 1) {
      flood(2500);
      post.mockClear();
      tick();
      expect(sent()).toHaveLength(1);
      expect(sent()[0].replace).toBe(false);
      expect(Object.keys((sent()[0].changed as Record<string, object>).big).length).toBeLessThanOrEqual(MAX_CORRECTIONS);
    }
    // Once it stops, the rest of what is remembered is corrected, and then it is quiet.
    for (let frame = 0; frame < 20; frame += 1) tick();
    post.mockClear();
    tick();
    expect(sent()).toEqual([]);
    post.mockRestore();
  });

  describe('with a variable of 10 MB that its author wrote (#10604)', () => {
    const huge = 'x'.repeat(10_000_000);
    const sent = (post: { mock: { calls: unknown[][] } }) => post.mock.calls.map(([message]) => message as { type: string; changed: Record<string, object> })
      .filter(({ type }) => type === 'DIALOGUE_VARIABLES').map(({ changed }) => changed);

    it('a script that floods refused changes never gets a copy of it, and is corrected for the others', () => {
      useDialogueStore.getState().loadTrees({ big: tree('big', [text('n', 'Hi')], { huge, small: 1 }) });
      setScripts(`function onUpdate() {
        for (var i = 0; i < 50; i++) forge.dialogue.setVariable("big", "huge", "y".repeat(1000001));
        forge.dialogue.setVariable("big", "small", "y".repeat(1000001));
      }`);
      mode('play');
      const post = vi.spyOn(RealWorker.prototype, 'postMessage');
      for (let frame = 0; frame < 6; frame += 1) tick();
      expect(sent(post).length).toBeGreaterThan(1);
      expect(new Set(sent(post).flatMap(({ big }) => Object.keys(big)))).toEqual(new Set(['small']));
      post.mockRestore();
    });

    it('sending it is paid for in full', () => {
      useDialogueStore.getState().loadTrees({ big: tree('big', [{ id: 'a', type: 'action', actions: [{ type: 'set_state', key: 'now', value: huge }], next: null }]) });
      mode('play');
      const connection = connectDialogue(editorDialogue, () => {});
      dialogue(() => useDialogueStore.getState().startDialogue('big'));
      takeDialogueWork();
      connection.stop();
      const second = connectDialogue(editorDialogue, () => {});
      second.scriptSet({ treeId: 'big', key: 'now', value: 'mine', count: 1 });
      second.sendVariables();
      expect(takeDialogueWork()).toBeGreaterThanOrEqual(huge.length / 100);
      second.stop();
    });
  });

  it('share the corrections of a tick with the dialogue events before it (#10604)', () => {
    const variables = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`k${i}`, i]));
    useDialogueStore.getState().loadTrees({ big: tree('big', [text('n', 'Hi')], variables), gate: GATE });
    mode('play');
    const corrected: string[] = [];
    const connection = connectDialogue(editorDialogue, (message) => {
      if (message.type === 'DIALOGUE_VARIABLES') corrected.push(...Object.keys(message.changed.big ?? {}));
    });
    for (let i = 0; i < 1000; i += 1) connection.scriptRefused({ treeId: 'big', key: `k${i}`, count: i + 1 });
    connection.sendVariables();
    dialogue(() => { for (let i = 0; i < 5; i += 1) useDialogueStore.getState().startDialogue(i % 2 ? 'big' : 'gate'); });
    expect(corrected).toHaveLength(MAX_CORRECTIONS);
    connection.sendVariables();
    expect(corrected).toHaveLength(2 * MAX_CORRECTIONS);
    connection.stop();
  });

  it('pay for each changed tree that setting a variable looks at (#10604)', () => {
    const trees = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`t${i}`, tree(`t${i}`, [text('n', 'Hi')], { a: 1 })]));
    useDialogueStore.getState().loadTrees(trees);
    mode('play');
    const { setRuntimeVariable } = useDialogueStore.getState();
    for (const id of Object.keys(trees)) setRuntimeVariable(id, 'a', 2);
    takeDialogueWork();
    setRuntimeVariable('t0', 'a', 3);
    expect(takeDialogueWork()).toBeGreaterThanOrEqual(1000);
  });

  it('correct a script whose variable was refused for its size (#10604)', () => {
    setScripts(`function onStart() { forge.dialogue.setVariable("gate", "gold", "x".repeat(1000001)); }
      function onUpdate() { forge.log("has " + String(forge.dialogue.getVariable("gate", "gold")).slice(0, 9)); }`);
    mode('play');
    tick();
    expect(useDialogueStore.getState().runtimeVariables.gate).toBeUndefined();
    expect(logs().at(-1)).toBe('has 5');
  });

  it('pay for the variables that are sent to scripts', () => {
    useDialogueStore.getState().loadTrees({ gate: GATE });
    mode('play');
    takeDialogueWork();
    const connection = connectDialogue(editorDialogue, () => {});
    dialogue(() => useDialogueStore.getState().setRuntimeVariable('gate', 'gold', Array(5000).fill(1)));
    takeDialogueWork();
    connection.sendVariables();
    expect(takeDialogueWork()).toBeGreaterThanOrEqual(5000);
    connection.stop();
  });

  it('stop variables from growing without end, text included, and correct the script', () => {
    mode('play');
    const { setRuntimeVariable } = useDialogueStore.getState();
    const megabyte = 'x'.repeat(900_000);
    const accepted = Array.from({ length: 30 }, (_, i) => setRuntimeVariable('gate', `text${i}`, megabyte));
    expect(accepted.filter(Boolean)).toHaveLength(Math.floor(MAX_VARIABLES_SIZE / 9001));
    expect(accepted.at(-1)).toBe(false);
    // Smaller is always possible, and makes room.
    expect(setRuntimeVariable('gate', 'text0', '')).toBe(true);
    expect(setRuntimeVariable('gate', 'text0', megabyte)).toBe(true);
    // Neither one value nor a name can be huge.
    expect(setRuntimeVariable('other', 'one', 'x'.repeat(2_000_000))).toBe(false);
    expect(setRuntimeVariable('other', 'x'.repeat(201), 1)).toBe(false);
    expect(logs().filter((line) => line.includes('have become too large'))).toHaveLength(1);
  });

  it('count the search that each skip makes', () => {
    useDialogueStore.getState().loadTrees({ big: tree('big', [text('n', 'Hi'), ...Array.from({ length: 25_000 }, (_, i) => ({ id: `${i}`, type: 'end' }))]) });
    mode('play');
    dialogue(() => useDialogueStore.getState().startDialogue('big'));
    const skip = vi.fn();
    const stop = useDialogueStore.subscribe(skip);
    act(() => { for (let i = 0; i < 90; i += 1) RealWorker.worker!.onmessage!({ data: { type: 'dialogue_skip' } }); });
    expect(skip).toHaveBeenCalledTimes(1);
    stop();
  });

  it('are enforced on the main thread too', () => {
    mode('play');
    engine.mockClear();
    const { worker } = RealWorker;
    const flood = (count: number) => Array.from({ length: count }, (_, i) => ({ cmd: 'update_transform', entityId: `e${i}` }));
    act(() => {
      worker!.onmessage!({ data: { type: 'commands', commands: flood(80) } });
      worker!.onmessage!({ data: { type: 'commands', commands: flood(80) } });
      // Saying that a tick is done earns nothing.
      for (let i = 0; i < 5; i += 1) worker!.onmessage!({ data: { type: 'tick_done' } });
      worker!.onmessage!({ data: { type: 'commands', commands: flood(80) } });
      for (let i = 0; i < 150; i += 1) worker!.onmessage!({ data: { type: 'dialogue_set_variable', treeId: 'gate', key: `k${i}`, value: 1 } });
    });
    expect(commandsSent()).toBe(MAX_COMMANDS_PER_FRAME);
    expect(Object.keys(useDialogueStore.getState().runtimeVariables.gate)).toHaveLength(2 + MAX_DIALOGUE_MESSAGES_PER_FRAME);
    expect(logs().filter((line) => line.includes('too many commands'))).toHaveLength(1);
  });

  it.each([
    ['never ends', 'while (true) {}', 'Infinite loop detected'],
  ])('stop a script whose callback %s, with all its callbacks', (_name, body, reason) => {
    const toast = vi.spyOn(toasts, 'showPersistentError').mockReturnValue(undefined as never);
    RealWorker.limits = { loopIterationLimit: 1000 };
    setScripts(`function onStart() {
      forge.dialogue.onStart(function () { ${body} });
      forge.dialogue.onEnd(function () { forge.log("still here"); });
      forge.game.onWin(function () { forge.log("still here"); });
      forge.physics.onCollisionEnter("door", function () { forge.log("still here"); });
      forge.physics2d.onCollisionEnter(function () { forge.log("still here"); });
    }
    function onUpdate() { forge.log("still here"); }`, LOGGER);
    mode('play');
    enterTrigger('gate');
    dialogue(() => useDialogueStore.getState().endDialogue());
    win();
    collide('door');
    tick();
    expect(logs().join()).toContain(reason);
    expect(logs()).not.toContain('still here');
    // Also outside the script console, which shows it only while the object is selected.
    expect(toast).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('The script of "e0" was too slow or never ended, and was stopped.'), { id: 'stopped-scripts' });
    toast.mockRestore();
    // The other script goes on.
    expect(logs()).toContain('end active=false visits=0');
  });

  it('do not add up the loops of separate callbacks', () => {
    RealWorker.limits = { loopIterationLimit: 1000 };
    setScripts('function onStart() { forge.physics.onCollisionEnter("door", function () { for (var i = 0; i < 600; i++) {} forge.log("hit"); }); }');
    mode('play');
    collide('door');
    collide('door');
    collide('door');
    expect(logs()).toEqual(['hit', 'hit', 'hit']);
  });
});

describe('messages from a worker that a script has taken over', () => {
  const post = (data: unknown) => act(() => { RealWorker.worker!.onmessage!({ data: data as Message }); });
  const flood = (count: number) => Array.from({ length: count }, (_, i) => ({ cmd: 'update_transform', entityId: `e${i}` }));
  const sent = () => engine.mock.calls.filter(([command]) => command === 'update_transform').length;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mode('play');
    engine.mockClear();
  });
  afterEach(() => { vi.mocked(console.error).mockRestore(); });

  it.each([{ length: -1e9 }, { length: -Infinity }, { length: NaN }, 'commands', null, undefined])(
    'cannot raise the command limit with commands of %j', (commands) => {
      post({ type: 'commands', commands });
      post({ type: 'commands', commands: flood(500) });
      expect(sent()).toBe(MAX_COMMANDS_PER_FRAME);
      expect(logs().filter((line) => line.includes('could not be read'))).toHaveLength(1);
    },
  );

  it('cannot stop the messages or commands that follow a bad one', async () => {
    const bad = [null, 7, {}, { type: {} }, { type: 'dialogue_start', treeId: {} }, { type: 'dialogue_set_variable', treeId: 'gate', key: {} },
      { type: 'scene_load', sceneName: null, transition: { duration: {} } }, { type: 'camera_set_property', property: '__proto__', value: {} }];
    for (const data of bad) post(data);
    // The second one throws in its handler.
    vi.spyOn(audioManager, 'fadeIn').mockImplementationOnce(() => { throw new Error('no such sound'); });
    post({ type: 'commands', commands: [null, { cmd: { toString: 1 } }, { cmd: 'audio_fade_in', entityId: 'e' }, ...flood(3)] });
    expect(sent()).toBe(3);
    expect(logs().join()).toContain("'audio_fade_in': no such sound");
    post({ type: 'dialogue_start', treeId: 'gate' });
    expect(runtime().activeTreeId).toBe('gate');
  });

  it('cannot leave a value that stops the dialogue or the next scene', () => {
    const { port1 } = new MessageChannel();
    post({ type: 'dialogue_set_variable', treeId: 'gate', key: 'gold', value: port1 });
    post({ type: 'dialogue_set_variable', treeId: 'gate', key: 'gold', value: [{ port1 }] });
    port1.close();
    expect(useDialogueStore.getState().runtimeVariables).toEqual({});
    expect(logs().filter((line) => line.includes('variable "gold" was not set'))).toHaveLength(1);
    tick();
    enterTrigger('gate');
    act(() => useDialogueStore.getState().loadTrees({ next: tree('next', [text('a', 'Hi')]) }));
    expect(Object.keys(useDialogueStore.getState().dialogueTrees)).toEqual(['next']);
  });

  it('names the kind of message it could not read', () => {
    post({ type: 'dialogue_start', treeId: 7 });
    expect(logs()).toContain('A script sent something that could not be read ("dialogue_start"). It was ignored.');
  });

  it('reports a handler that throws, once, and goes on', async () => {
    const setScore = vi.spyOn(useEditorStore.getState(), 'setGameScore').mockImplementation(() => { throw new Error('broken'); });
    post({ type: 'game_set_score', score: 1 });
    post({ type: 'game_set_score', score: 2 });
    await act(async () => { await Promise.resolve(); });
    setScore.mockRestore();
    expect(logs().filter((line) => line.includes('game_set_score'))).toHaveLength(1);
    post({ type: 'game_set_score', score: 3 });
    expect(useEditorStore.getState().gameScore).toBe(3);
  });
});

describe('callbacks that are not functions', () => {
  it('are refused with a message, and never called', () => {
    setScripts(`function onStart() {
      forge.dialogue.onStart("go"); forge.dialogue.onEnd(null); forge.game.onWin({}); forge.physics.onCollisionEnter("door", 5); forge.physics2d.onCollisionEnter();
      forge.log("started");
    }`);
    mode('play');
    expect(logs().filter((line) => line.includes('need a function'))).toHaveLength(5);
    expect(logs()).toContain('[line 0] forge callbacks such as onStart(...) and onWin(...) need a function, but got string. Nothing was registered.');
    expect(logs()).toContain('started');
    const before = logs().length;
    // Put there past the check above, so that only the one at the call is left.
    (RealWorker.worker!.scope as unknown as Record<string, unknown>).__collision2dEnterCallbacks = ['go', { call: 1 }];
    enterTrigger('gate');
    act(() => { getScriptCollisionCallback()!({ entityA: 'door', entityB: 'wall', started: true }); deliver(); });
    expect(logs()).toHaveLength(before);
  });
});
