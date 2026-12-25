/** The player's scripts, with the real runner and a stand-in for the worker and the engine. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLAYER_SCRIPTS_LOAD_TIMEOUT_MS } from '@/lib/config/timeouts';
import { MAX_DROPPED_MESSAGES } from '@/lib/scripting/scriptLimits';
import { WATCHDOG_TIMEOUT_MS } from '@/lib/scripting/scriptRunner';
import { SHOW_WIN_AFTER_MS } from '@/lib/gameSession/gameSession';
import { MENU_WAIT_MS } from '@/lib/gameUi/menuInput';
import { winsOncePerGame } from '@/lib/scripting/__tests__/winOnceContract';
import { TRY_AGAIN_AFTER_MS, type PlayedLevels } from '../levels';
import { loadLockedWorker } from '../lockedWorker';
import { createPlayedGame } from '../playedGame';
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

function setUp(scene: unknown = SCENE, levels?: PlayedLevels) {
  let restart = () => {};
  const scripts = createPlayedGame(scene, document.querySelector('canvas')!, () => engine, createScreen(() => restart()), failed, {
    place: 'a published game', loadWorker: () => loadLockedWorker('script-worker.js'), levels,
  });
  restart = scripts.restart;
  const mode = (value: string) => scripts.onEvent('ENGINE_MODE_CHANGED', { mode: value });
  const tick = (changedEntities = {}) => scripts.onEvent('PLAY_TICK_DELTA', { inputState, changedEntities });
  return { scripts, mode, tick };
}
/** Up to the first frame, as `startPublishedGame` does it. */
async function playing(levels?: PlayedLevels) {
  const game = setUp(SCENE, levels);
  const mayPlay = game.scripts.ready();
  ready();
  expect(await mayPlay).toBe(true);
  game.mode('play');
  return game;
}
const passed = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const stoppedReason = () => (document.getElementById('stopped')!.hidden ? null : text('stopped-reason'));
/** The visitor presses the button, and the next session starts. */
async function again() {
  document.getElementById('again')!.dispatchEvent(new MouseEvent('click', { detail: 1 }));
  ready();
  await passed();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  FakeWorker.made = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('CSS', { supports: () => true });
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
  it('load their worker while the engine loads, and get nothing before it is known to be locked in', async () => {
    const { scripts, mode, tick } = setUp();
    expect(worker().address).toBe('script-worker.js');
    const settled = vi.fn();
    const mayPlay = scripts.ready().then(settled);
    await passed(PLAYER_SCRIPTS_LOAD_TIMEOUT_MS - 1);
    // Loading is not part of the time that a script has to answer.
    expect(settled).not.toHaveBeenCalled();
    expect(worker().posted).toEqual([]);
    ready();
    await mayPlay;
    expect(settled).toHaveBeenCalledWith(true);
    expect(worker().posted).toEqual([]);
    mode('play');
    tick({ hero: at(1) });
    expect(worker().posted.map(({ type }) => type)).toEqual(['init', 'tick']);
    expect(worker().posted[0]).toMatchObject({ scripts: [{ entityId: 'hero', source: 'run()', enabled: true }], entityInfos: { hero: { name: 'Hero' } } });
    expect(FakeWorker.made).toHaveLength(1);
  });

  it.each([
    ['its policy is missing', () => worker().say({ type: 'policy', locked: false }), 'unprotected', 'could not be started safely'],
    ['something else speaks first', () => worker().say({ type: 'commands', commands: [{ cmd: 'stop' }] }), 'unprotected', 'could not be started safely'],
    ['it cannot be loaded', () => worker().onerror!(), 'worker', 'Check your connection'],
    ['it takes too long', () => { vi.advanceTimersByTime(PLAYER_SCRIPTS_LOAD_TIMEOUT_MS); }, 'worker', 'Check your connection'],
  ])('do not run when %s, and the visitor is told and can try again', async (_why, happen, reason, words) => {
    const { scripts, mode } = setUp();
    const mayPlay = scripts.ready();
    happen();
    expect(await mayPlay).toBe(false);
    const first = worker();
    expect(first.posted).toEqual([]);
    expect(first.terminate).toHaveBeenCalled();
    expect(stoppedReason()).toContain(words);
    expect(failed).toHaveBeenCalledExactlyOnceWith(reason);
    await again();
    expect(worker()).not.toBe(first);
    expect(sent('play')).toHaveLength(1);
    mode('play');
    expect(worker().posted[0].type).toBe('init');
    expect(stoppedReason()).toBeNull();
  });

  it('do not run when the browser refuses to make a worker, and the visitor is told', async () => {
    vi.stubGlobal('Worker', class { constructor() { throw new Error('refused'); } });
    const { scripts } = setUp();
    expect(await scripts.ready()).toBe(false);
    expect(failed).toHaveBeenCalledExactlyOnceWith('worker');
  });

  it('stop the game when they cannot be started, instead of leaving it without them', async () => {
    const { scripts, mode } = setUp();
    const mayPlay = scripts.ready();
    ready();
    await mayPlay;
    worker().postMessage = () => { throw new Error('cannot be cloned'); };
    expect(() => mode('play')).not.toThrow();
    // Not from inside the engine's own report.
    expect(sent('stop')).toHaveLength(0);
    await passed();
    expect(sent('stop')).toHaveLength(1);
    expect(stoppedReason()).toContain('could not be started');
    expect(failed).toHaveBeenCalledExactlyOnceWith('start');
  });

  it('get full frames, input, contacts, game events and the ground', async () => {
    const { scripts, tick } = await playing();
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

  it('move things, change the camera, and show their HUD and the win message', async () => {
    const { scripts } = await playing();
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
    await passed(SHOW_WIN_AFTER_MS);
    expect(text('win')).toBe('You Win!');
    expect(worker().posted.filter(({ eventName }) => eventName === 'game_win')).toHaveLength(1);
    scripts.stop();
    expect(worker().terminate).toHaveBeenCalled();
  });

  winsOncePerGame(async () => {
    const { scripts, mode } = await playing();
    return {
      engineWins: () => scripts.onEvent('GAME_EVENT', { eventName: 'game_win', sourceEntityId: null, targetEntityId: null }),
      scriptWins: () => worker().say({ type: 'game_win' }),
      playAgain: async () => {
        scripts.restart();
        mode('edit');
        ready();
        await passed();
        mode('play');
      },
      timesHeard: () => worker().posted.filter(({ eventName }) => eventName === 'game_win').length,
    };
  });

  it('can be played again after a win', async () => {
    const { mode } = await playing();
    const button = document.getElementById('win-again')!;
    expect(button.hidden).toBe(true);
    worker().say({ type: 'game_win' });
    await passed(SHOW_WIN_AFTER_MS);
    expect(button.hidden).toBe(false);
    // Meant for the game, just as the message came.
    button.click();
    expect(sent('stop')).toHaveLength(0);
    await passed(MENU_WAIT_MS);
    // The visitor may still be playing.
    expect(document.activeElement).not.toBe(button);
    button.click();
    expect(sent('stop')).toHaveLength(1);
    mode('edit');
    ready();
    await passed();
    expect(sent('play')).toHaveLength(1);
    mode('play');
    expect(text('win')).toBe('');
    expect(button.hidden).toBe(true);
  });

  it.each(['ai', 'asset', 'leaderboard', 'multiplayer'])('get a reason, and no request, for a call of forge.%s', async (channel) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { tick } = await playing();
    const method = { ai: 'generateTexture', asset: 'loadImage', leaderboard: 'submit', multiplayer: 'connect' }[channel];
    worker().say({ type: 'async_request', requestId: 'r', channel, method, args: {} });
    await vi.advanceTimersByTimeAsync(0);
    tick();
    const [response] = worker().posted.findLast(({ type }) => type === 'tick')!.asyncResponses as { status: string; error: string }[];
    expect(response).toMatchObject({ status: 'error', error: expect.stringMatching(/is not available/) });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('that never answer stop the game with a message, and it can be played again', async () => {
    const { mode, tick } = await playing();
    tick();
    worker().say({ type: 'log', entityId: 'hero', level: 'info', message: 'not an answer' });
    await passed(WATCHDOG_TIMEOUT_MS);
    await passed(1);
    expect(sent('stop')).toHaveLength(1);
    expect(stoppedReason()).toBe('This game was stopped, because its script did not answer.');
    expect(document.activeElement?.id).toBe('again');
    expect(failed).toHaveBeenCalledExactlyOnceWith('timeout');
    mode('edit');

    await again();
    expect(stoppedReason()).toBeNull();
    expect(sent('play')).toHaveLength(1);
    mode('play');
    expect(FakeWorker.made).toHaveLength(2);
  });

  it('that were stopped alone are named, the game goes on, and it can be played again', async () => {
    const { mode, tick } = await playing();
    const notice = document.getElementById('notice')!;
    expect(notice.hidden).toBe(true);
    worker().say({ type: 'script_timeout', entityId: 'hero', hookName: 'onUpdate', message: '<b>' });
    expect(notice.hidden).toBe(false);
    expect(text('notice-text')).toBe('A part of this game ("Hero") was too slow and has stopped. The game may not work as it should.');
    expect(text('status')).toBe(text('notice-text'));
    expect(document.activeElement?.id).not.toBe('notice-again');
    expect(stoppedReason()).toBeNull();
    expect(failed).not.toHaveBeenCalled();
    tick({ hero: at(1) });
    expect(worker().posted.at(-1)!.type).toBe('tick');
    // It can lie on the game's own buttons.
    document.getElementById('notice-close')!.click();
    expect(notice.hidden).toBe(true);
    document.getElementById('notice-again')!.click();
    mode('edit');
    ready();
    await passed();
    mode('play');
    expect(text('notice-text')).toBe('');
    worker().say({ type: 'script_timeout', entityId: 'hero', hookName: 'onUpdate', message: '' });
    expect(notice.hidden).toBe(false);
    expect(text('notice-text')).toContain('It may run better on another device.');
    // Not under the message that the game has ended.
    mode('edit');
    expect(stoppedReason()).toBe('The game has ended.');
    expect(notice.hidden).toBe(true);
  });

  it('that stop after the notice was closed are told again', () => {
    const screen = createScreen(() => {});
    const notice = document.getElementById('notice')!;
    screen.scriptsStopped(['Hero']);
    document.getElementById('notice-close')!.click();
    expect(notice.hidden).toBe(true);
    screen.scriptsStopped(['Hero', 'Door']);
    expect(notice.hidden).toBe(false);
    expect(text('notice-text')).toContain('2 parts of this game were too slow');
  });

  it('that send messages without end stop the game', async () => {
    const { tick } = await playing();
    tick();
    const first = worker();
    for (let i = 0; i < 2 * MAX_DROPPED_MESSAGES; i += 1) first.say({ type: 'x' });
    expect(first.terminate).toHaveBeenCalled();
    expect(stoppedReason()).toContain('asked for too much');
    expect(failed).toHaveBeenCalledExactlyOnceWith('flood');
  });

  it('keep the message when a visitor is still pressing keys', async () => {
    const { tick } = await playing();
    tick();
    await passed(WATCHDOG_TIMEOUT_MS);
    const button = document.getElementById('again')!;
    button.click();
    expect(stoppedReason()).not.toBeNull();
    expect(button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, cancelable: true }))).toBe(false);
    await passed(1000);
    button.click();
    expect(stoppedReason()).toBeNull();
  });

  it('can end the game, which can then be played again', async () => {
    const { mode } = await playing();
    worker().say({ type: 'commands', commands: [{ cmd: 'stop' }] });
    expect(sent('stop')).toHaveLength(1);
    mode('edit');
    expect(stoppedReason()).toBe('The game has ended.');
    expect(failed).not.toHaveBeenCalled();
    await again();
    expect(sent('play')).toHaveLength(1);
  });

  it('restart the game from the beginning, once the engine has put it back', async () => {
    const { mode } = await playing();
    const first = worker();
    first.say({ type: 'ui', elements: [{ id: 'a', text: 'Score 9', x: 0, y: 0, visible: true }] });
    first.say({ type: 'scene_restart' });
    first.say({ type: 'scene_restart' });
    // The next worker is on its way already.
    expect(FakeWorker.made).toHaveLength(2);
    ready();
    await passed();
    expect(sent('stop')).toHaveLength(1);
    expect(sent('play')).toHaveLength(0);
    mode('edit');
    // Not from inside the engine's own report.
    expect(sent('play')).toHaveLength(0);
    await passed();
    expect(sent('play')).toHaveLength(1);
    mode('play');
    expect(text('hud')).toBe('');
    expect(FakeWorker.made).toHaveLength(2);
    expect(stoppedReason()).toBeNull();
  });

  /** A script asks for a restart `after` so many milliseconds of each session. */
  async function restartOften(times: number, after: number) {
    const { mode } = await playing();
    for (let i = 0; i < times && failed.mock.calls.length === 0; i += 1) {
      await passed(after);
      worker().say({ type: 'scene_restart' });
      if (failed.mock.calls.length > 0) break;
      ready();
      mode('edit');
      await passed();
      mode('play');
    }
  }
  it('that restart the game say nothing about it to a screen reader', async () => {
    document.getElementById('status')!.textContent = 'before';
    await restartOften(1, 1500);
    expect(text('status')).toBe('before');
  });
  it('that restart the game again and again stop it', async () => {
    await restartOften(20, 100);
    expect(stoppedReason()).toBe('This game was stopped, because it kept starting again.');
    expect(failed).toHaveBeenCalledExactlyOnceWith('restarts');
    expect(sent('play')).toHaveLength(4);
  });
  it('may restart a short game as often as they like', async () => {
    await restartOften(20, 1500);
    expect(failed).not.toHaveBeenCalled();
    expect(sent('play')).toHaveLength(20);
  });

  it('show that they load again only when it takes a moment', async () => {
    const { mode } = await playing();
    worker().say({ type: 'commands', commands: [{ cmd: 'stop' }] });
    mode('edit');
    document.getElementById('again')!.dispatchEvent(new MouseEvent('click', { detail: 1 }));
    const busy = document.getElementById('busy')!;
    expect(busy.hidden).toBe(true);
    expect(text('status')).toBe('Loading game...');
    await passed(300);
    expect(busy.hidden).toBe(false);
    ready();
    await passed();
    expect(busy.hidden).toBe(true);
    mode('play');
    expect(text('status')).toBe('The game has started.');
  });

  it.each([['refuses', () => ({ success: false, error: 'no camera' })], ['throws', () => { throw new Error('dead'); }]])(
    'say so when the engine %s to play again', async (_how, answer) => {
      const { mode } = await playing();
      worker().say({ type: 'commands', commands: [{ cmd: 'stop' }] });
      mode('edit');
      engine.handle_command.mockImplementation((command) => (command === 'play' ? answer() : { success: true }));
      await again();
      expect(stoppedReason()).toContain('could not be started');
      expect(failed).toHaveBeenCalledExactlyOnceWith('start');
      engine.handle_command.mockImplementation(() => ({ success: true }));
    },
  );

  it('start nothing more after the page has ended the game', async () => {
    const { scripts, mode } = await playing();
    worker().say({ type: 'scene_restart' });
    mode('edit');
    scripts.stop();
    expect(worker().terminate).toHaveBeenCalled();
    engine.handle_command.mockClear();
    ready();
    await passed(PLAYER_SCRIPTS_LOAD_TIMEOUT_MS);
    mode('play');
    expect(engine.handle_command).not.toHaveBeenCalled();
    expect(worker().posted).toEqual([]);
    expect(failed).not.toHaveBeenCalled();
  });

  it('cannot fill the console, and are told once what does not work yet', async () => {
    await playing();
    for (let i = 0; i < 3; i += 1) worker().say({ type: 'scene_load', sceneName: 'Two', transition: {} });
    expect(console.warn).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 1000; i += 1) worker().say({ type: 'log', entityId: 'hero', level: 'info', message: 'again' });
    expect(vi.mocked(console.info).mock.calls.length).toBe(201);
  });
});

describe('the menus of a published game', () => {
  const BUTTON = { id: 'b', type: 'button', name: 'go', x: 0, y: 0, width: 20, height: 10, config: { label: 'Go {{n}}', action: { type: 'set_state', key: 'n', value: 1 } } };
  const withUi = (scene: object) => ({ ...scene, sceneId: 'main', gameUi: JSON.stringify({ screens: [{ id: 'm', name: 'Main', showOnStart: true, blockInput: true, widgets: [BUTTON] }] }) });
  const button = () => document.querySelector<HTMLButtonElement>('#ui button');

  it('work without scripts, and then nothing waits for a worker', async () => {
    const { scripts, mode, tick } = setUp(withUi({ entities: [] }));
    expect(await scripts.ready()).toBe(true);
    expect(FakeWorker.made).toHaveLength(0);
    document.getElementById('status')!.focus();
    mode('play');
    tick();
    await passed(400);
    expect(document.activeElement).toBe(button());
    button()!.click();
    await passed(20);
    expect(button()!.textContent).toBe('Go 1');
    scripts.restart();
    document.getElementById('status')!.focus();
    mode('edit');
    await passed();
    mode('play');
    await passed(20);
    expect(button()!.textContent).toBe('Go ');
    // Its menu has the keys in each game, not only in the first one.
    expect(document.activeElement).toBe(button());
    scripts.stop();
    expect(button()).toBeNull();
    // Nothing of it is left for a page that has ended the game.
    mode('play');
    await passed(20);
    expect(button()).toBeNull();
  });

  it('show the score and the health of the player without a script', async () => {
    const gem = { entityId: 'gem', name: 'Gem', gameComponents: { components: [{ type: 'collectible', value: 5, destroyOnCollect: true, rotateSpeed: 0 }] } };
    const label = { ...BUTTON, config: { label: '{{score}} {{health}}', action: { type: 'none' } } };
    const { scripts, mode } = setUp({ entities: [gem], sceneId: 'main', gameUi: JSON.stringify({ screens: [{ id: 'm', name: 'Main', showOnStart: true, widgets: [label] }] }) });
    await scripts.ready();
    scripts.onEvent('PLAYER_HEALTH_CHANGED', { current: 80, max: 100 });
    mode('play');
    scripts.onEvent('GAME_EVENT', { eventName: 'collectible_collected', sourceEntityId: 'gem', targetEntityId: null });
    await passed(20);
    expect(button()!.textContent).toBe('5 80');
    scripts.stop();
  });

  it('pause the game while one that asks for it is open, and what is destroyed meanwhile is gone', async () => {
    const ui = { screens: [{ id: 'm', name: 'Main', showOnStart: true, blockInput: true, pausesGame: true, widgets: [{ ...BUTTON, config: { label: 'Go on', action: { type: 'hide_screen', screenId: 'm' } } }] }] };
    const { scripts, mode, tick } = setUp({ ...SCENE, sceneId: 'main', gameUi: JSON.stringify(ui) });
    const mayPlay = scripts.ready();
    ready();
    await mayPlay;
    mode('play');
    tick({ hero: at(1), quiet: at(2) });
    worker().say({ type: 'tick_done' });
    await passed(400);
    expect(sent('pause')).toHaveLength(1);
    mode('paused');
    button()!.click();
    await passed();
    expect(sent('resume')).toHaveLength(1);
    mode('play');
    // The engine forgets its frame in a pause too: this one is full, and does not name what is gone.
    tick({ hero: at(1) });
    expect(JSON.stringify(worker().posted.findLast(({ type }) => type === 'tick')!.entitiesDelta)).toContain('"removed":["quiet"]');
    scripts.stop();
  });

  it('take the place of the message after a win, when one opens for it', async () => {
    const { scripts, mode } = setUp(withUi({ entities: [] }));
    await scripts.ready();
    mode('play');
    await passed(400);
    scripts.onEvent('GAME_EVENT', { eventName: 'game_win', sourceEntityId: null, targetEntityId: null });
    await passed(SHOW_WIN_AFTER_MS);
    expect(button()).not.toBeNull();
    expect(text('win')).toBe('');
    expect(document.getElementById('win-again')!.hidden).toBe(true);
    scripts.stop();
  });

  it('know the values of the scripts, and are below the messages of ours', async () => {
    const { scripts, mode } = setUp(withUi(SCENE));
    const mayPlay = scripts.ready();
    ready();
    await mayPlay;
    mode('play');
    worker().say({ type: 'ui_state', changed: [['n', 5]], seen: 0 });
    await passed(20);
    expect(button()!.textContent).toBe('Go 5');
    const all = [...document.body.children].map(({ id }) => id);
    expect(all.indexOf('ui')).toBeLessThan(Math.min(...['won', 'busy', 'stopped', 'no-scripts', 'start'].map((id) => all.indexOf(id))));
    scripts.stop();
  });

  it('do not take the focus from the button that plays again', async () => {
    const { mode } = setUp(withUi({ entities: [] }));
    mode('play');
    await passed(20);
    mode('edit');
    expect(stoppedReason()).toBe('The game has ended.');
    await passed(100);
    expect(document.activeElement?.id).toBe('again');
  });
});

describe('conversations', () => {
  const TALK = { id: 'talk', name: 'Talk', startNodeId: 'a', variables: { met: false }, nodes: [{ id: 'a', type: 'text', speaker: 'Guard', text: 'Halt!', next: null }] };
  const dialogue = JSON.stringify({ version: 1, trees: { talk: TALK } });
  const box = () => document.querySelector('#ui [role="dialog"][aria-label="Conversation"]');
  const trigger = { eventName: 'dialogue_trigger', sourceEntityId: 'npc', targetEntityId: 'talk' };

  it('start for a Dialogue Trigger in a game without scripts, and not after its end', async () => {
    const { scripts, mode } = setUp({ entities: [], dialogue });
    expect(await scripts.ready()).toBe(true);
    scripts.onEvent('GAME_EVENT', trigger);
    mode('play');
    await passed(20);
    expect(box()).toBeNull();
    scripts.onEvent('GAME_EVENT', trigger);
    await passed(20);
    expect(box()!.textContent).toContain('Halt!');
    mode('edit');
    await passed(20);
    expect(box()).toBeNull();
    scripts.onEvent('GAME_EVENT', trigger);
    mode('play');
    await passed(20);
    expect(box()).toBeNull();
  });

  it('start for scripts, which get their variables and hear of them', async () => {
    const { scripts, mode } = setUp({ ...SCENE, dialogue });
    const mayPlay = scripts.ready();
    ready();
    await mayPlay;
    mode('play');
    expect(JSON.stringify(worker().posted.find(({ type }) => type === 'init'))).toContain('"met":false');
    worker().say({ type: 'dialogue_start', treeId: 'talk' });
    await passed(20);
    expect(box()!.textContent).toContain('Halt!');
    expect(JSON.stringify(worker().posted)).toContain('"start"');
  });

  it('that cannot be read leave the game as it is', async () => {
    const { mode, scripts } = setUp({ entities: [], dialogue: '{' });
    mode('play');
    scripts.onEvent('GAME_EVENT', trigger);
    await passed(20);
    expect(box()).toBeNull();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('could not be read'));
  });
});

describe('another scene of the game', () => {
  const CAVE = {
    sceneId: 'b',
    entities: [{ entityId: 'bat', name: 'Bat', scriptData: { source: 'fly()', enabled: true } }],
    gameUi: JSON.stringify({ screens: [{ id: 'depth', name: 'Depth', showOnStart: true, widgets: [], sceneIds: ['b'] }] }),
  };
  const list = [{ id: 'a', name: 'Meadow' }, { id: 'b', name: 'Cave' }];
  const loads = (sceneName: string, transition = {}) => worker().say({ type: 'scene_load', sceneName, transition, state: '{"lives":2}' });
  const isHidden = (id: string) => document.getElementById(id)!.hidden;
  const commands = () => engine.handle_command.mock.calls.map(([name]) => name);

  it('plays with its own objects, scripts and screens, covered until then, and the first one comes back', async () => {
    const load = vi.fn(() => Promise.resolve({ scene: CAVE }));
    const { mode } = await playing({ list, load });
    expect(worker().posted[0]).toMatchObject({ scenes: { current: 'Meadow', all: ['Meadow', 'Cave'] } });
    loads('Cave', { duration: 400, color: 'red' });
    await passed();
    expect(load).toHaveBeenCalledWith('b');
    expect([isHidden('cover'), document.getElementById('cover')!.style.backgroundColor]).toEqual([false, 'red']);
    expect(commands()).not.toContain('stop');
    await passed(200);
    expect(commands()).toContain('stop');
    mode('edit');
    ready();
    await passed();
    expect(sent('play').at(-1)).toEqual({ level: JSON.stringify(CAVE) });
    expect(isHidden('cover')).toBe(false);
    mode('play');
    expect(worker().posted[0]).toMatchObject({ scripts: [{ entityId: 'bat' }], state: '{"lives":2}', scenes: { current: 'Cave' } });
    expect(document.querySelectorAll('#ui [role], #ui > *')).not.toHaveLength(0);
    await passed(200);
    expect(isHidden('cover')).toBe(true);

    loads('Meadow', { type: 'instant' });
    await passed();
    mode('edit');
    ready();
    await passed();
    expect(sent('play').at(-1)).toEqual({});
    mode('play');
    expect(isHidden('cover')).toBe(true);
    expect(worker().posted[0]).toMatchObject({ scripts: [{ entityId: 'hero' }], scenes: { current: 'Meadow' } });
  });

  it('that does not come lets the game go on, with a message, and one that takes long says so', async () => {
    let fail = () => {};
    const { mode } = await playing({ list, load: () => new Promise((_, reject) => { fail = () => reject(new Error('offline')); }) });
    loads('Cave');
    mode('paused');
    await passed(299);
    expect(isHidden('busy')).toBe(true);
    await passed(1);
    expect(isHidden('busy')).toBe(false);
    for (const wait of [0, ...TRY_AGAIN_AFTER_MS]) {
      await passed(wait);
      fail();
    }
    await passed();
    expect([isHidden('busy'), isHidden('cover'), isHidden('notice')]).toEqual([true, true, false]);
    expect(text('notice-text')).toBe('The scene "Cave" could not be loaded.');
    expect(commands().slice(-2)).toEqual(['pause', 'resume']);
  });

  it('that the game does not have, or not any more, is said', async () => {
    const { mode } = await playing({ list, load: () => Promise.resolve('This game has been updated.') });
    loads('Sky');
    expect(text('notice-text')).toBe('This game has no scene "Sky".');
    loads('Cave');
    mode('paused');
    await passed();
    expect(text('notice-text')).toBe('This game has been updated.');
  });

  it('shows no more loading after the game was stopped', async () => {
    const { scripts } = await playing({ list, load: () => new Promise(() => {}) });
    loads('Cave');
    scripts.stop();
    await passed(1000);
    expect(isHidden('busy')).toBe(true);
  });
});
