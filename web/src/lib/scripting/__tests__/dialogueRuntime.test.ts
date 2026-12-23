// @vitest-environment jsdom
/**
 * Dialogue in Play (#10570): the engine's events, the stores, the script runner and the
 * script worker, all real. Only the thread between the last two is replaced, by a queue
 * that copies each message as a real worker does.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { handleGameEvent } from '@/hooks/events/gameEvents';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { getScriptCollisionCallback, useScriptRunner } from '../useScriptRunner';
import { MAX_COMMANDS_PER_FRAME, MAX_DIALOGUE_MESSAGES_PER_FRAME, MAX_DIALOGUE_STARTS_PER_FRAME } from '../scriptLimits';
import { onDialogueEvent, useDialogueStore, type DialogueTree } from '@/stores/dialogueStore';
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
  useEditorStore.setState({ engineMode: 'edit' });
  useEditorStore.getState().clearScriptLogs();
  useDialogueStore.getState().loadTrees({ gate: GATE, other: tree('other', [text('o', 'Other')]) });
  setScripts();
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
    expect(runtime().activeTreeId).toBe('other');
    dialogue(() => useDialogueStore.getState().endDialogue());
    expect(runtime().isActive).toBe(false);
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
  const tick = () => send('PLAY_TICK', { entities: {}, entityInfos: {}, inputState: { pressed: {}, justPressed: {}, justReleased: {}, axes: {} } });
  const commandsSent = () => engine.mock.calls.filter(([command]) => command === 'update_transform').length;
  const MOVE = 'function move(n) { for (var i = 0; i < n; i++) forge.setPosition("e" + i, 0, 0, 0); }';
  const collide = (entityA = 'e0') => act(() => { getScriptCollisionCallback()!({ entityA, entityB: 'wall', started: true }); deliver(); });
  const win = () => send('GAME_EVENT', { eventName: 'game_win', sourceEntityId: null, targetEntityId: null });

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
    expect(sent()).toEqual([{ type: 'DIALOGUE_VARIABLES', changed: { gate: { gold: 20 } }, replace: false }]);
    // Another scene has other trees, and none of the old variables.
    dialogue(() => useDialogueStore.getState().loadTrees({ other: tree('other', [text('o', 'Other')], { a: 1 }) }));
    tick();
    expect(sent().at(-1)).toEqual({ type: 'DIALOGUE_VARIABLES', changed: { other: { a: 1 } }, replace: true });
    // Also when nothing was changed in the last one.
    dialogue(() => useDialogueStore.getState().loadTrees({ third: tree('third', [text('o', 'Third')], { b: 2 }) }));
    tick();
    expect(sent().at(-1)).toEqual({ type: 'DIALOGUE_VARIABLES', changed: { third: { b: 2 } }, replace: true });
    post.mockRestore();
  });

  it('let a script see a variable that something else changed, from the next tick', () => {
    setScripts('function onUpdate() { forge.log("gold " + forge.dialogue.getVariable("gate", "gold") + " " + forge.dialogue.getVariable("gate", "visits")); }');
    mode('play');
    dialogue(() => useDialogueStore.getState().setRuntimeVariable('gate', 'gold', 8));
    tick();
    expect(logs()).toEqual(['gold 8 0']);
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
    ['takes too long', 'var end = Date.now() + 60; while (Date.now() < end) {}', 'frame time limit exceeded'],
    ['never ends', 'while (true) {}', 'Infinite loop detected'],
  ])('stop a script whose callback %s, with all its callbacks', (_name, body, reason) => {
    RealWorker.limits = { frameTimeLimitMs: 40, loopIterationLimit: reason.includes('loop') ? 1000 : 1e9 };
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
    // The other script goes on.
    expect(logs()).toContain('end active=false visits=0');
  });

  it('do not add up the loops of separate callbacks', () => {
    RealWorker.limits = { loopIterationLimit: 1000 };
    setScripts('function onStart() { forge.game.onWin(function () { for (var i = 0; i < 600; i++) {} forge.log("won"); }); }');
    mode('play');
    win();
    win();
    win();
    expect(logs()).toEqual(['won', 'won', 'won']);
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
      expect(logs().filter((line) => line.includes('could not read'))).toHaveLength(1);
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
