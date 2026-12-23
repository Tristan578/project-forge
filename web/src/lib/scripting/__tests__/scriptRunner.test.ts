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
import { MAX_COMMANDS_PER_FRAME, MAX_MESSAGES_PER_FRAME } from '../scriptLimits';
import { startScriptRunner, WATCHDOG_TIMEOUT_MS, type ScriptRunnerHost, type ScriptRunnerOutput } from '../scriptRunner';

type Posted = Record<string, unknown> & { type: string };

const inputState = { pressed: { jump: true }, justPressed: {}, justReleased: {}, axes: {} };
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
    log: vi.fn(), localCommand: vi.fn(() => false), hud: vi.fn(), uiScreen: vi.fn(), uiWidget: vi.fn(), camera: vi.fn(),
    cameraShake: vi.fn(), loadScene: vi.fn(), restartScene: vi.fn(), win: vi.fn(() => true), score: vi.fn(), frame: vi.fn(), failed: vi.fn(),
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
    ...changes,
  });
  const say = async (message: object) => { await worker.onmessage?.({ data: message } as MessageEvent); };
  const of = (type: string) => posted.filter((message) => message.type === type);
  return { runner, worker, output, engine, posted, say, of, fail: (message: string) => fail(message) };
}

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
    await say({ type: 'ui_screen', action: 'show', target: 'Menu' });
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
    expect(output.uiScreen).toHaveBeenCalledWith({ type: 'ui_screen', action: 'show', target: 'Menu' });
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
