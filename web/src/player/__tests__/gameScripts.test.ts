/** The player's scripts, with the real runner and a stand-in for the worker and the engine. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WATCHDOG_TIMEOUT_MS } from '@/lib/scripting/scriptRunner';
import { createGameScripts } from '../gameScripts';
import { createScreen } from '../screen';

type Posted = Record<string, unknown> & { type: string };

class FakeWorker {
  static made: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  posted: Posted[] = [];
  terminate = vi.fn();
  constructor(readonly address: string) { FakeWorker.made.push(this); }
  postMessage(message: Posted) { this.posted.push(structuredClone(message)); }
  say(data: unknown) { this.onmessage?.({ data }); }
}
const worker = () => FakeWorker.made.at(-1)!;
const ready = () => worker().say({ type: 'policy', locked: true });

const SCENE = {
  entities: [
    { entityId: 'hero', name: 'Hero', scriptData: { source: 'run()', enabled: true } },
    { entityId: 'quiet', name: 'Quiet', scriptData: { source: 'never()', enabled: false } },
    { entityId: 'cam', name: 'Camera', activeGameCamera: true, gameCameraData: { mode: { ThirdPersonFollow: { offset: [0, 2, -5], damping: 5 } }, target_entity: 'hero' } },
  ],
};
const inputState = { pressed: {}, justPressed: {}, justReleased: {}, axes: {} };
const at = (x: number) => ({ position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
const engine = { handle_command: vi.fn((_command: string, _payload: unknown): unknown => ({ success: true })) };
const sent = (command: string) => engine.handle_command.mock.calls.filter(([name]) => name === command).map(([, payload]) => payload);
const failed = vi.fn();
const text = (id: string) => document.getElementById(id)!.textContent;

function setUp() {
  let restart = () => {};
  const scripts = createGameScripts(SCENE, () => engine, createScreen(() => restart()), failed);
  restart = scripts.restart;
  const mode = (value: string) => scripts.onEvent('ENGINE_MODE_CHANGED', { mode: value });
  const tick = (changedEntities = {}) => scripts.onEvent('PLAY_TICK_DELTA', { inputState, changedEntities });
  return { scripts, mode, tick };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  FakeWorker.made = [];
  vi.stubGlobal('Worker', FakeWorker);
  for (const method of ['error', 'warn', 'info'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  const html = readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('scripts of a published game', () => {
  it('start with Play, and get nothing before their worker is known to be locked in', () => {
    const { mode, tick } = setUp();
    expect(FakeWorker.made).toHaveLength(0);
    mode('play');
    expect(worker().address).toBe('script-worker.js');
    tick({ hero: at(1) });
    expect(worker().posted).toEqual([]);
    ready();
    expect(worker().posted.map(({ type }) => type)).toEqual(['init', 'scene_info', 'tick']);
    expect(worker().posted[0]).toMatchObject({ scripts: [{ entityId: 'hero', source: 'run()', enabled: true }], entityInfos: { hero: { name: 'Hero' } } });
  });

  it.each([
    ['its policy is missing', () => worker().say({ type: 'policy', locked: false }), 'unprotected'],
    ['something else speaks first', () => worker().say({ type: 'commands', commands: [{ cmd: 'stop' }] }), 'unprotected'],
    ['it cannot be loaded', () => worker().onerror!(), 'worker'],
  ])('do not run when %s, and the visitor is told', (_why, happen, reason) => {
    const { mode } = setUp();
    mode('play');
    happen();
    expect(worker().posted).toEqual([]);
    expect(worker().terminate).toHaveBeenCalled();
    expect(sent('stop')).toHaveLength(1);
    expect(text('stopped-reason')).toContain('could not be started safely');
    expect(failed).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it('get full frames, input, contacts, game events and the ground', () => {
    const { scripts, mode, tick } = setUp();
    mode('play');
    ready();
    scripts.onEvent('CHARACTER_GROUNDED_CHANGED', { entityId: 'hero', grounded: true });
    tick({ hero: at(1), cam: at(2) });
    tick({ hero: at(3) });
    scripts.onEvent('COLLISION_EVENT', { entityA: 'hero', entityB: 'cam', started: true });
    scripts.onEvent('GAME_EVENT', { eventName: 'coin', sourceEntityId: 'cam', targetEntityId: null });
    const ticks = worker().posted.filter(({ type }) => type === 'tick');
    expect(ticks[0]).toMatchObject({ inputState, groundedStates: { hero: true } });
    expect(worker().posted.at(-2)).toMatchObject({ type: 'COLLISION_EVENT', entityA: 'hero', entityB: 'cam', started: true });
    expect(worker().posted.at(-1)).toMatchObject({ type: 'GAME_EVENT', eventName: 'coin', sourceEntityId: 'cam' });
  });

  it('move things, change the camera, and show their HUD and the win message', () => {
    const { scripts, mode } = setUp();
    mode('play');
    ready();
    worker().say({ type: 'commands', commands: [{ cmd: 'set_visibility', entityId: 'hero', visible: false }, { cmd: 'load_scene', json: '{}' }] });
    expect(sent('set_visibility')).toEqual([{ entityId: 'hero', visible: false }]);
    expect(sent('load_scene')).toEqual([]);

    worker().say({ type: 'camera_set_property', property: 'followDistance', value: 9 });
    // The rest of the camera stays as it was published.
    expect(sent('set_game_camera')).toEqual([expect.objectContaining({ entityId: 'cam', mode: 'thirdPersonFollow', offset: [0, 2, -9], targetEntity: 'hero' })]);
    worker().say({ type: 'camera_shake', intensity: 1, duration: 2 });
    expect(sent('camera_shake')).toEqual([{ entityId: 'cam', intensity: 1, duration: 2 }]);

    const hud = { id: 'a', text: '<img src=x>', x: 10, y: 20, fontSize: 0, color: 'red', visible: true };
    worker().say({ type: 'ui', elements: [hud, { ...hud, id: 'b', text: 'hidden', visible: false }, { ...hud, id: 'c', text: 'plain', color: 'url(https://x.example)' }] });
    const [first, second] = document.getElementById('hud')!.children as unknown as HTMLElement[];
    expect(text('hud')).toBe('<img src=x>plain');
    expect([first.style.left, first.style.top, first.style.fontSize, first.style.color]).toEqual(['10%', '20%', '24px', 'red']);
    expect(second.style.color).toBe('');

    expect(text('win')).toBe('');
    worker().say({ type: 'game_win' });
    worker().say({ type: 'game_win' });
    expect(text('win')).toBe('You Win!');
    expect(worker().posted.filter(({ eventName }) => eventName === 'game_win')).toHaveLength(1);
    scripts.stop();
    expect(worker().terminate).toHaveBeenCalled();
  });

  it('show the win of the engine too', () => {
    const { scripts, mode } = setUp();
    mode('play');
    ready();
    scripts.onEvent('GAME_EVENT', { eventName: 'game_win', sourceEntityId: null, targetEntityId: null });
    expect(text('win')).toBe('You Win!');
  });

  it.each(['ai', 'asset', 'leaderboard', 'multiplayer'])('get a reason, and no request, for a call of forge.%s', async (channel) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { mode, tick } = setUp();
    mode('play');
    ready();
    const method = { ai: 'generateTexture', asset: 'loadImage', leaderboard: 'submit', multiplayer: 'connect' }[channel];
    worker().say({ type: 'async_request', requestId: 'r', channel, method, args: {} });
    await vi.advanceTimersByTimeAsync(0);
    tick();
    const [response] = worker().posted.findLast(({ type }) => type === 'tick')!.asyncResponses as { status: string; error: string }[];
    expect(response).toMatchObject({ status: 'error', error: expect.stringMatching(/is not available/) });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('that never answer stop the game with a message, and it can be played again', () => {
    const { mode, tick } = setUp();
    mode('play');
    ready();
    tick();
    vi.advanceTimersByTime(WATCHDOG_TIMEOUT_MS);
    expect(sent('stop')).toHaveLength(1);
    expect(text('stopped-reason')).toBe('This game was stopped, because its script did not answer.');
    expect(document.activeElement?.id).toBe('again');
    expect(failed).toHaveBeenCalledExactlyOnceWith('timeout');
    mode('edit');

    document.getElementById('again')!.click();
    expect(document.getElementById('stopped')!.hidden).toBe(true);
    expect(sent('play')).toHaveLength(1);
    mode('play');
    expect(FakeWorker.made).toHaveLength(2);
  });

  it('can end the game, which can then be played again', () => {
    const { mode } = setUp();
    mode('play');
    ready();
    worker().say({ type: 'commands', commands: [{ cmd: 'stop' }] });
    expect(sent('stop')).toHaveLength(1);
    mode('edit');
    expect(text('stopped-reason')).toBe('The game has ended.');
    expect(failed).not.toHaveBeenCalled();
    document.getElementById('again')!.click();
    expect(sent('play')).toHaveLength(1);
  });

  it('restart the game from the beginning, once the engine has put it back', () => {
    const { mode } = setUp();
    mode('play');
    ready();
    worker().say({ type: 'ui', elements: [{ id: 'a', text: 'Score 9', x: 0, y: 0, visible: true }] });
    worker().say({ type: 'scene_restart' });
    worker().say({ type: 'scene_restart' });
    expect(sent('stop')).toHaveLength(1);
    expect(sent('play')).toHaveLength(0);
    mode('edit');
    // Not from inside the engine's own report.
    expect(sent('play')).toHaveLength(0);
    vi.advanceTimersByTime(0);
    expect(sent('play')).toHaveLength(1);
    mode('play');
    expect(text('hud')).toBe('');
    expect(FakeWorker.made).toHaveLength(2);
  });

  it('cannot fill the console, and are told once what does not work yet', () => {
    const { mode } = setUp();
    mode('play');
    ready();
    for (let i = 0; i < 3; i += 1) worker().say({ type: 'scene_load', sceneName: 'Two', transition: {} });
    expect(console.warn).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 1000; i += 1) worker().say({ type: 'log', entityId: 'hero', level: 'info', message: 'again' });
    expect(vi.mocked(console.info).mock.calls.length).toBe(200);
  });
});
