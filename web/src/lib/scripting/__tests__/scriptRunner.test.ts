/**
 * The script runner on its own, with nothing of the editor: no store, no React, no mocked
 * module. `useScriptRunner.test.ts` and `dialogueRuntime.test.ts` test it inside the editor.
 *
 * @vitest-environment node
 */
import path from 'node:path';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCharacterGrounded, clearGroundedStates } from '../groundedRegistry';
import { createPlayTickFrames, type PlayTickDeltaPayload } from '../playTickFrames';
import { readSceneScripts } from '../sceneScripts';
import { MAX_COMMANDS_PER_FRAME, MAX_DIALOGUE_WORK, MAX_DROPPED_MESSAGES, MAX_MESSAGES_PER_FRAME } from '../scriptLimits';
import { startScriptRunner, WATCHDOG_TIMEOUT_MS, type ScriptRunnerHost, type ScriptRunnerOutput } from '../scriptRunner';

type Posted = Record<string, unknown> & { type: string };

const inputState = {
  pressed: { jump: true }, justPressed: {}, justReleased: {}, axes: {},
  // #10207
  pointer: { position: [30, 40], pressed: [true, false, false], screenToWorld: [[-90, 70], [0.5, 0], [0, -0.5]] },
};
const frame = (entities: Record<string, unknown> = {}) => ({ entities, entityInfos: {}, inputState });

/** A host such as the player's: its scripts come from the scene, and most calls have no answer. */
function setUp(changes: Partial<ScriptRunnerHost> = {}) {
  const posted: Posted[] = [];
  const worker = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    postMessage: (message: unknown) => { posted.push(message as Posted); },
    terminate: vi.fn(),
  };
  const output = {
    log: vi.fn(), localCommand: vi.fn(() => false), hud: vi.fn(), uiScreen: vi.fn(), uiWidget: vi.fn(), uiState: vi.fn(), camera: vi.fn(),
    cameraShake: vi.fn(), loadScene: vi.fn(), restartScene: vi.fn(), win: vi.fn(() => true), score: vi.fn(), scriptsStopped: vi.fn(), scriptsSlow: vi.fn(), frame: vi.fn(), failed: vi.fn(),
  } satisfies ScriptRunnerOutput;
  const engine = { handle_command: vi.fn((): unknown => ({ success: true })) };
  let fail: (message: string) => void = () => {};
  const { scripts } = readSceneScripts({ entities: [{ entityId: 'a', scriptData: { source: 'a()', enabled: true } }] });
  const runner = startScriptRunner({
    engine,
    createWorker: (onFail) => {
      fail = onFail;
      return worker;
    },
    channels: () => ({}),
    game: {
      scripts: () => scripts.map((script) => ({ ...script, enabled: true })),
      entities: () => [{ entityId: 'a', name: 'Hero', type: 'Cube' }],
      scenes: () => ({ current: 'Main', all: ['Main'] }),
      localization: () => ({ locales: {}, sourceLocale: 'en', previewLocale: null }),
      skeletons2d: () => ({}),
      tilemaps: () => ({}),
      physics2d: () => ({}),
    },
    output,
    hasEnded: () => false,
    ...changes,
  });
  const say = async (message: object) => { await worker.onmessage?.({ data: message } as MessageEvent); };
  const of = (type: string) => posted.filter((message) => message.type === type);
  return { runner, worker, output, engine, posted, say, of, fail: (message: string) => fail(message) };
}

const setUpInput = () => {
  const { runner, say, of, output } = setUp();
  return { say, output, posted: of, tick: (input: object) => runner.tick({ entities: {}, entityInfos: {}, inputState: input }) };
};

beforeEach(() => {
  vi.useFakeTimers();
  clearGroundedStates();
  for (const method of ['error', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('startScriptRunner', () => {
  it('only logs what arrives after the game has ended and before it is stopped', async () => {
    let ended = false;
    const { say, engine, output } = setUp({ hasEnded: () => ended });
    const move = { type: 'commands', commands: [{ cmd: 'update_transform', entityId: 'a', position: [1, 0, 0] }] };
    await say(move);
    expect(engine.handle_command).toHaveBeenCalledOnce();
    ended = true;
    await say(move);
    await say({ type: 'game_win' });
    await say({ type: 'log', entityId: 'a', level: 'info', message: 'bye' });
    expect(engine.handle_command).toHaveBeenCalledOnce();
    expect(output.win).not.toHaveBeenCalled();
    expect(output.log).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'bye' }));
  });

  it('starts the scripts with what the host says about the game', () => {
    setCharacterGrounded('a', true);
    const { posted } = setUp();
    expect(posted.map(({ type }) => type)).toEqual(['init', 'scene_info']);
    expect(posted[0]).toMatchObject({
      scripts: [{ entityId: 'a', source: 'a()', enabled: true }],
      entityInfos: { a: { name: 'Hero', type: 'Cube', colliderRadius: 0.5, collider2dHalfHeight: 0 } },
      groundedStates: { a: true }, sourceLocale: 'en', dialogueVariables: {},
    });
    expect(posted[1]).toEqual({ type: 'scene_info', currentScene: 'Main', allSceneNames: ['Main'] });
  });

  it('sends the engine\'s frames, merged from its deltas, and the time in the game without its pauses', async () => {
    const { runner, of, output, say } = setUp();
    const frames = createPlayTickFrames();
    const at = (x: number) => ({ position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    const delta = (changedEntities: object) => runner.tick(frames.merge({ inputState, changedEntities } as PlayTickDeltaPayload));
    vi.advanceTimersByTime(100);
    delta({ a: at(1), b: at(2) });
    await say({ type: 'tick_done' });
    vi.advanceTimersByTime(100);
    delta({ a: at(3) });
    expect(output.frame.mock.calls[1]).toEqual([expect.objectContaining({ entities: { a: at(3), b: at(2) } }), expect.closeTo(200, 0)]);
    await say({ type: 'tick_done' });
    runner.pause();
    vi.advanceTimersByTime(60_000);
    delta({});
    expect(of('tick').map(({ dt }) => dt)).toEqual([expect.closeTo(0.1, 2), expect.closeTo(0.1, 2), 1 / 60]);
    expect(of('tick')[2].inputState).toEqual(inputState);
  });

  it('carries out each kind of message through the host', async () => {
    const { say, output } = setUp();
    await say({ type: 'log', entityId: 'a', level: 'info', message: 'hello' });
    await say({ type: 'ui', elements: [] });
    await say({ type: 'ui_screen', action: 'show', target: 'Menu', count: 1 });
    await say({ type: 'ui_widget', action: 'text', screen: 'Menu', widget: 'Title', text: 'Hi' });
    await say({ type: 'camera_set_mode', mode: 'topDown' });
    await say({ type: 'camera_set_target', entityId: 'a' });
    await say({ type: 'camera_set_property', property: 'followDistance', value: 4 });
    await say({ type: 'camera_shake', intensity: 1, duration: 2 });
    await say({ type: 'scene_load', sceneName: 'Two', transition: { type: 'fade' } });
    await say({ type: 'scene_restart' });
    await say({ type: 'game_set_score', score: 7 });
    expect(output.log).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'a', message: 'hello' }));
    expect(output.hud).toHaveBeenCalledWith([]);
    expect(output.uiScreen).toHaveBeenCalledWith({ type: 'ui_screen', action: 'show', target: 'Menu', count: 1 });
    expect(output.uiWidget).toHaveBeenCalledWith(expect.objectContaining({ widget: 'Title', text: 'Hi' }));
    expect(output.camera.mock.calls).toEqual([[{ mode: 'topDown' }], [{ targetEntity: 'a' }], [{ followDistance: 4 }]]);
    expect(output.cameraShake).toHaveBeenCalledWith(1, 2);
    expect(output.loadScene).toHaveBeenCalledWith('Two', { type: 'fade' });
    expect(output.restartScene).toHaveBeenCalledTimes(1);
    expect(output.score).toHaveBeenCalledWith(7);
  });

  it('tells the scripts of a win once', async () => {
    const { say, output, of } = setUp();
    await say({ type: 'game_win' });
    output.win.mockReturnValue(false);
    await say({ type: 'game_win' });
    expect(of('GAME_EVENT')).toEqual([{ type: 'GAME_EVENT', eventName: 'game_win', sourceEntityId: null, targetEntityId: null }]);
  });

  it('gives the engine only commands that a script may send, and no more than the limit', async () => {
    const { say, engine, output } = setUp();
    output.localCommand.mockImplementationOnce(() => true);
    await say({ type: 'commands', commands: [{ cmd: 'vibrate' }, { cmd: 'load_scene', json: '{}' }, { cmd: 'set_visibility', entityId: 'a', visible: false }] });
    expect(engine.handle_command.mock.calls).toEqual([['set_visibility', { entityId: 'a', visible: false }]]);
    expect(output.log).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Blocked command "load_scene"') }));

    engine.handle_command.mockClear();
    await say({ type: 'commands', commands: Array(5000).fill({ cmd: 'set_visibility', entityId: 'a', visible: true }) });
    expect(engine.handle_command.mock.calls.length).toBe(MAX_COMMANDS_PER_FRAME - 3);
  });

  it('takes a limited number of messages of any kind in a frame, and goes on with the next', async () => {
    const { say, runner, output } = setUp();
    for (let i = 0; i < 5000; i += 1) await say(i % 2 ? { type: 'camera_shake', intensity: 1, duration: 1 } : { type: 'ui', elements: [] });
    expect(output.cameraShake.mock.calls.length + output.hud.mock.calls.length).toBe(MAX_MESSAGES_PER_FRAME);
    expect(output.log).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringContaining('too many messages') }));
    runner.tick(frame());
    await say({ type: 'tick_done' });
    await say({ type: 'game_set_score', score: 3 });
    expect(output.score).toHaveBeenCalledWith(3);
  });

  it('ends scripts that post without end, and says so once', async () => {
    const { say, runner, worker, output } = setUp();
    runner.tick(frame());
    for (let i = 0; i < 2 * MAX_DROPPED_MESSAGES; i += 1) await say({ type: 'ui', elements: [] });
    expect(output.failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'flood' }));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(worker.onmessage).toBeNull();
    expect(output.hud.mock.calls.length).toBeLessThanOrEqual(2 * MAX_MESSAGES_PER_FRAME);
  });

  it.each(['tick_done', 'init_done'])('counts %s like any other message when nothing was asked', async (type) => {
    const { say, output } = setUp();
    for (let i = 0; i < 2 * MAX_DROPPED_MESSAGES; i += 1) await say({ type });
    expect(output.failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'flood' }));
  });

  it('goes on with scripts that are a little over the limit in every frame, or far over it in one', async () => {
    const { say, runner, output } = setUp();
    const frameWith = async (messages: number) => {
      runner.tick(frame());
      for (let i = 0; i < messages; i += 1) await say({ type: 'ui', elements: [] });
      await say({ type: 'tick_done' });
    };
    await frameWith(9 * MAX_MESSAGES_PER_FRAME);
    for (let i = 0; i < 60; i += 1) await frameWith(1.5 * MAX_MESSAGES_PER_FRAME);
    expect(output.failed).not.toHaveBeenCalled();
  });

  it('goes on with scripts that are only slow', async () => {
    const { say, runner, output } = setUp();
    let answered = 0;
    for (let ms = 0; ms < 20_000; ms += 16) {
      runner.tick(frame());
      vi.advanceTimersByTime(16);
      if (ms / 100 < answered) continue;
      await say({ type: 'ui', elements: [] });
      await say({ type: 'tick_done' });
      answered += 1;
    }
    expect(output.failed).not.toHaveBeenCalled();
  });

  it('ends scripts that send messages but never answer a frame', async () => {
    const { say, runner, output } = setUp();
    await say({ type: 'init_done' });
    for (let ms = 0; ms < WATCHDOG_TIMEOUT_MS; ms += 100) {
      runner.tick(frame());
      await say({ type: 'log', entityId: 'a', level: 'info', message: 'still here' });
      await say({ type: 'init_done' });
      vi.advanceTimersByTime(100);
    }
    expect(output.failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'timeout' }));
  });

  it('sends one update at a time, and the next one has all the time and the presses in between', async () => {
    const { tick, say, posted } = setUpInput();
    const keys = (justPressed: object, justReleased: object, pressed: object) => ({ pressed, justPressed, justReleased, axes: {} });
    await say({ type: 'init_done' });
    tick(keys({}, {}, {}));
    vi.advanceTimersByTime(16);
    tick(keys({ jump: true }, {}, { jump: true }));
    vi.advanceTimersByTime(16);
    tick(keys({}, { jump: true }, {}));
    expect(posted('tick')).toHaveLength(1);
    await say({ type: 'tick_done' });
    vi.advanceTimersByTime(16);
    tick(keys({ fire: true, jump: false }, {}, { fire: true }));
    expect(posted('tick')).toHaveLength(2);
    expect(posted('tick')[1]).toMatchObject({ dt: expect.closeTo(0.048), inputState: keys({ jump: true, fire: true }, { jump: true }, { fire: true }) });
    // Each press is told once.
    await say({ type: 'tick_done' });
    tick(keys({}, {}, { fire: true }));
    expect(posted('tick')[2].inputState).toEqual(keys({}, {}, { fire: true }));
  });

  it('gives a step after a freeze at most a quarter of a second, and the true time', async () => {
    const { tick, say, posted } = setUpInput();
    await say({ type: 'init_done' });
    tick({});
    for (let i = 0; i < 40; i += 1) {
      vi.advanceTimersByTime(100);
      tick({});
    }
    await say({ type: 'tick_done' });
    vi.advanceTimersByTime(100);
    tick({});
    expect(posted('tick')[1]).toMatchObject({ dt: 0.25, elapsed: expect.closeTo(4.1, 0) });
  });

  it('still ends the game when an update that was sent before the start was answered never ends', async () => {
    const { tick, say, output } = setUpInput();
    tick({});
    await say({ type: 'init_done' });
    tick({});
    vi.advanceTimersByTime(WATCHDOG_TIMEOUT_MS);
    expect(output.failed).toHaveBeenCalledWith(expect.objectContaining({ reason: 'timeout' }));
  });

  it('does not take a slow script that writes many lines for one that posts without end', async () => {
    const { tick, say, output } = setUpInput();
    await say({ type: 'init_done' });
    for (let update = 0; update < 5; update += 1) {
      for (let frame = 0; frame < 250; frame += 1) tick({});
      for (let line = 0; line < 200; line += 1) await say({ type: 'log', entityId: 'a', level: 'info', message: 'x' });
      vi.advanceTimersByTime(4000);
      await say({ type: 'tick_done' });
    }
    expect(output.failed).not.toHaveBeenCalled();
  });

  it('says which scripts were stopped, each once, and only of objects that have one', async () => {
    const { say, output } = setUp({ game: {
      scripts: () => ['a', 'b'].map((entityId) => ({ entityId, source: '', enabled: true })),
      entities: () => [{ entityId: 'a', name: 'Hero', type: 'Cube' }, { entityId: 'other', name: 'Other', type: 'Cube' }],
      scenes: () => ({ current: 'Main', all: ['Main'] }), localization: () => ({ locales: {}, sourceLocale: 'en', previewLocale: null }),
      skeletons2d: () => ({}), tilemaps: () => ({}), physics2d: () => ({}),
    } });
    const stopped = (entityId: string) => say({ type: 'script_timeout', entityId, hookName: 'onUpdate', message: 'Too slow.' });
    await stopped('a');
    await stopped('a');
    await stopped('constructor');
    await stopped('other');
    await stopped('b');
    expect(output.scriptsStopped.mock.calls).toEqual([[['Hero']], [['Hero', 'b']]]);
    expect(output.log).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'a', level: 'error', message: 'The script of "Hero" was stopped in onUpdate. Too slow.' }));
    for (const entityId of ['a', 'a', 'other']) await say({ type: 'script_slow', entityId, message: 'Slow.' });
    expect(output.scriptsSlow.mock.calls).toEqual([[['Hero']]]);
    expect(output.log).toHaveBeenLastCalledWith(expect.objectContaining({ entityId: 'a', level: 'warn', message: 'The script of "Hero" is slow. Slow.' }));
    for (const others of [['other'], ['b'], ['b']]) await say({ type: 'script_slow', entityId: 'a', others, message: 'Slow.' });
    expect(output.scriptsSlow.mock.calls.slice(1)).toEqual([[['Hero', 'b']]]);
    expect(output.log).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Scripts are slow together: "Hero", "b". Slow.' }));
  });

  it('answers a call on a channel that the host does not have with a reason', async () => {
    const { say, runner, of } = setUp();
    await say({ type: 'async_request', requestId: 'r1', channel: 'ai', method: 'generateTexture', args: {} });
    runner.tick(frame());
    expect(of('tick')[0].asyncResponses).toEqual([expect.objectContaining({ requestId: 'r1', status: 'error', error: expect.any(String) })]);
  });

  it('ignores dialogue where there is none, and says so once', async () => {
    const { say, output } = setUp();
    await say({ type: 'dialogue_start', treeId: 't' });
    await say({ type: 'dialogue_set_variable', treeId: 't', key: 'k', value: 1, count: 1 });
    expect(output.log).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringContaining('forge.dialogue is not available') }));
  });

  it('hands dialogue on, says which variables were refused, and lets their cost count', async () => {
    let work = 0;
    const takeWork = () => { const done = work; work = 0; return done; };
    const connection = { sendVariables: vi.fn(() => { work += 500; }), scriptSet: vi.fn(), scriptRefused: vi.fn(), stop: vi.fn() };
    const handle = vi.fn((message: { type: string; key?: string }) => message.key !== 'huge');
    const { say, runner } = setUp({ dialogue: { variables: () => ({}), connect: () => connection, handle, takeWork, workPerFrame: 50 } });
    const set = (key: string, count: number) => say({ type: 'dialogue_set_variable', treeId: 't', key, value: 1, count });
    await set('gold', 1);
    await set('huge', 2);
    expect(connection.scriptSet.mock.calls).toEqual([[expect.objectContaining({ key: 'gold' })]]);
    expect(connection.scriptRefused.mock.calls).toEqual([[expect.objectContaining({ key: 'huge' })]]);

    // The worker answers each tick, so nothing is owed. Sending costs more than a frame allows.
    for (let i = 0; i < 3; i += 1) {
      runner.tick(frame());
      await say({ type: 'tick_done' });
    }
    handle.mockClear();
    await set('gold', 3);
    await say({ type: 'dialogue_start', treeId: 't' });
    expect(handle).not.toHaveBeenCalled();
    expect(connection.scriptRefused).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'gold' }));
    await say({ type: 'dialogue_end' });
    expect(handle).toHaveBeenCalledTimes(1);
    runner.stop();
    expect(connection.stop).toHaveBeenCalledTimes(1);
  });

  it('goes on after an output that throws', async () => {
    const { say, output } = setUp();
    output.score.mockImplementationOnce(() => { throw new Error('no'); });
    await say({ type: 'game_set_score', score: 1 });
    await say({ type: 'game_set_score', score: 2 });
    expect(output.score).toHaveBeenLastCalledWith(2);
    expect(output.log).toHaveBeenCalledTimes(1);
  });

  it.each(['a script never answers', 'the worker cannot run'])('ends when %s, and then only tells the host', async (why) => {
    const { runner, worker, output, fail, posted, say } = setUp();
    if (why === 'the worker cannot run') fail('Not in this browser');
    else {
      runner.tick(frame());
      vi.advanceTimersByTime(WATCHDOG_TIMEOUT_MS - 1);
      expect(output.failed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
    }
    expect(output.failed).toHaveBeenCalledTimes(1);
    expect(runner.isStopped()).toBe(true);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    const count = posted.length;
    runner.stop();
    runner.tick(frame());
    runner.gameEvent({ eventName: 'x', sourceEntityId: null, targetEntityId: null });
    runner.collision({ entityA: 'a', entityB: 'b', started: true });
    await say({ type: 'game_set_score', score: 1 });
    vi.advanceTimersByTime(2 * WATCHDOG_TIMEOUT_MS);
    expect(posted).toHaveLength(count);
    expect(output.score).not.toHaveBeenCalled();
    expect(output.failed).toHaveBeenCalledTimes(1);
  });

  it('ends cleanly when the worker cannot run and says so while it is made', () => {
    const terminate = vi.fn();
    const connect = vi.fn();
    const { runner, output, posted } = setUp({
      createWorker: (fail) => { fail('Not here'); fail('Not here'); return { onmessage: null, postMessage: vi.fn(), terminate }; },
      dialogue: { variables: () => ({}), connect, handle: () => true, takeWork: () => 0, workPerFrame: 1 },
    });
    expect(output.failed).toHaveBeenCalledExactlyOnceWith({ reason: 'worker', notice: 'Not here', log: 'Not here' });
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(runner.isStopped()).toBe(true);
    expect(connect).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it('connects no dialogue when the worker fails while it gets its scripts', () => {
    const connect = vi.fn();
    let failNow = () => {};
    setUp({
      createWorker: (fail) => { failNow = () => fail('No'); return { onmessage: null, postMessage: () => failNow(), terminate: vi.fn() }; },
      dialogue: { variables: () => ({}), connect, handle: () => true, takeWork: () => 0, workPerFrame: 1 },
    });
    expect(connect).not.toHaveBeenCalled();
  });

  it('leaves no worker behind when it cannot start', () => {
    const terminate = vi.fn();
    expect(() => setUp({
      createWorker: () => ({ onmessage: null, postMessage: (message) => { if ((message as Posted).type === 'init') throw new Error('cannot be cloned'); }, terminate }),
    })).toThrow('cannot be cloned');
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it('tells nobody of a failure that comes after the end', () => {
    const { runner, output, fail } = setUp();
    runner.stop();
    fail('Too late');
    expect(output.failed).not.toHaveBeenCalled();
  });

  it('asks the host about allowed commands only', async () => {
    const { say, output } = setUp();
    await say({ type: 'commands', commands: [{ cmd: 'load_scene' }, { cmd: 'vibrate' }] });
    expect(output.localCommand.mock.calls).toEqual([['vibrate', {}]]);
  });

  it('limits the work of dialogue even when the host does not', async () => {
    const handle = vi.fn(() => true);
    let work = 0;
    const takeWork = () => { const done = work; work = 0; return done; };
    const connection = { sendVariables: vi.fn(), scriptSet: vi.fn(), scriptRefused: vi.fn(), stop: vi.fn() };
    const { say } = setUp({ dialogue: { variables: () => ({}), connect: () => connection, handle: () => { work += MAX_DIALOGUE_WORK; return handle(); }, takeWork, workPerFrame: Infinity } });
    await say({ type: 'dialogue_advance' });
    await say({ type: 'dialogue_advance' });
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it('does not wait for an answer once the host has stopped it', () => {
    const { runner, output } = setUp();
    output.frame.mockImplementationOnce(() => runner.stop());
    runner.tick(frame());
    vi.advanceTimersByTime(2 * WATCHDOG_TIMEOUT_MS);
    expect(output.failed).not.toHaveBeenCalled();
  });
});

it('brings no store, component, sign-in, monitoring or package with it', async () => {
  const web = path.resolve(__dirname, '..', '..', '..', '..');
  const { metafile } = await build({
    absWorkingDir: web, entryPoints: ['scriptRunner', 'playTickFrames', 'sceneScripts'].map((name) => `src/lib/scripting/${name}.ts`),
    bundle: true, write: false, metafile: true, outdir: 'unused', format: 'esm', platform: 'browser', logLevel: 'silent',
  });
  const inputs = Object.keys(metafile.inputs);
  expect(inputs).toContain('src/lib/scripting/scriptRunner.ts');
  expect(inputs.filter((input) => /stores|node_modules|chat|clerk|sentry|components|hooks/i.test(input))).toEqual([]);
});
