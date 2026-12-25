/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startPublishedGame } from '@/lib/play/startPublishedGame';
import { envelope, PROTOCOL_VERSION, type PageMessage } from '@/lib/play/playerMessages';
import { createPlayedGame } from '../playedGame';
import { HIDE_NOTE_AFTER_MS, runPlayer } from '../player';

vi.mock('@/lib/play/startPublishedGame', () => ({ startPublishedGame: vi.fn() }));

const { setInsets } = vi.hoisted(() => ({ setInsets: vi.fn() }));
vi.mock('../playedGame', async (original) => {
  const { createPlayedGame } = await original<typeof import('../playedGame')>();
  return { createPlayedGame: vi.fn((...game: Parameters<typeof createPlayedGame>) => ({ ...createPlayedGame(...game), setInsets })) };
});

const SITE = 'https://site.example';
const START = { type: 'start', title: 'My game', scene: { entities: [] }, engineRoot: 'https://cdn.example/1', scripts: false, missing: false } satisfies PageMessage;
const handle_command = vi.fn();
let posted: { message: Record<string, unknown>; to: unknown }[];
let listeners: AbortController;

// In jsdom a window is its own parent, so it stands in for the page here.
const say = (message: PageMessage, origin = SITE, source: Window | null = window) =>
  window.dispatchEvent(new MessageEvent('message', { data: envelope(message), origin, source }));
const states = () => posted.filter(({ message }) => message.type === 'status').map(({ message }) => message.state);
const button = () => document.getElementById('start') as HTMLButtonElement;
const settle = () => vi.waitFor(() => expect(states()).not.toHaveLength(2));

// Not in jsdom.
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
const ResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserver);
  const html = readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script'));
  posted = [];
  listeners = new AbortController();
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: unknown) =>
    add(type, listener as EventListener, { signal: listeners.signal }));
  vi.spyOn(window, 'postMessage').mockImplementation(((message: Record<string, unknown>, to: unknown) => {
    posted.push({ message, to });
  }) as never);
  vi.mocked(startPublishedGame).mockReset().mockResolvedValue({ handle_command } as never);
  handle_command.mockReset();
  setInsets.mockReset();
  runPlayer([SITE]);
});
afterEach(() => {
  listeners.abort();
  vi.restoreAllMocks();
});

const said = () => document.getElementById('status')!.textContent;

it('says it is ready, waits for a click, and plays what the page sent', async () => {
  expect(posted.map(({ message }) => message)).toEqual([envelope({ type: 'ready', version: PROTOCOL_VERSION })]);
  expect(button().hidden).toBe(true);
  say(START);
  expect(button().hidden).toBe(false);
  expect(said()).toBe('Click to play');
  expect(document.querySelector('canvas')).toHaveAttribute('aria-label', 'My game, game');
  expect(startPublishedGame).not.toHaveBeenCalled();
  button().click();
  // The button is gone, so the focus is on the text that says what happens.
  expect(document.activeElement?.id).toBe('status');
  expect(said()).toBe('Loading game...');
  button().click();
  await settle();
  expect(said()).toBe('The game has started.');
  expect(document.activeElement?.id).toBe('play-canvas');
  expect(startPublishedGame).toHaveBeenCalledTimes(1);
  expect(vi.mocked(startPublishedGame).mock.calls[0][0]).toMatchObject({
    canvasId: 'play-canvas', scene: { entities: [] }, engine: { cdnRoot: 'https://cdn.example/1' },
  });
  expect(states()).toEqual(['waiting', 'loading', 'playing']);
  // Everything after `ready` goes to the page that sent the game, and to nobody else.
  expect(new Set(posted.slice(1).map(({ to }) => to))).toEqual(new Set([SITE]));
});

it('ignores another origin, another window and a second game', () => {
  say(START, 'https://other.example');
  say(START, SITE, null);
  expect(button().hidden).toBe(true);
  say(START);
  say({ ...START, title: 'Another' });
  expect(document.title).toBe('My game');
  expect(states()).toEqual(['waiting']);
});

it.each([['engine', []], ['scene', ['scene']], ['start', ['scene', 'start']]] as const)(
  'sends a code when the %s fails, and what went wrong on the way, but no text', async (reason, stages) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(startPublishedGame).mockImplementation(async ({ engine, onRenderError, onCommandError, onRefused, onStage }) => {
      engine!.onOriginSkipped?.('https://cdn.example/1/engine-pkg-webgl2/', new Error('secret'));
      engine!.onOriginUsed?.('/engine-pkg-webgl2/');
      onRenderError({ outcome: 'stopped' });
      onCommandError('insert<Collider>');
      onRefused('set_quality', new Error('secret'));
      stages.forEach((stage) => onStage?.(stage));
      throw new Error('secret');
    });
    say(START);
    button().click();
    await vi.waitFor(() => expect(posted.at(-1)?.message).toMatchObject({ type: 'failed' }));
    const messages = posted.map(({ message: { channel: _channel, ...message } }) => message);
    expect(messages).toEqual(expect.arrayContaining([
      { type: 'origin-skipped' },
      { type: 'engine', backend: 'webgl2', fromCdn: false },
      { type: 'render-error', payload: { outcome: 'stopped' } },
      { type: 'command-error', command: 'insert<Collider>' },
      { type: 'refused', command: 'set_quality' },
    ]));
    expect(messages.at(-1)).toEqual({ type: 'failed', reason });
    expect(JSON.stringify(messages)).not.toContain('secret');
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: 'secret' }));
  },
);

it('stops the engine, or a start that is still going', async () => {
  say(START);
  button().click();
  await settle();
  say({ type: 'stop' });
  expect(handle_command).toHaveBeenCalledWith('stop', {});
  expect(vi.mocked(startPublishedGame).mock.calls[0][0].signal.aborted).toBe(true);
  expect(states().at(-1)).toBe('ended');
  expect(said()).toBe('The game has stopped.');
});

it.each([
  [true, 'run()', 1, false], [false, 'run()', 0, true], [true, '', 0, false], [false, '', 0, false],
])('with scripts allowed: %s, and the script %j, starts %i worker, and says that they are missing: %s', async (scripts, source, count, missing) => {
  const Worker = vi.fn(function (this: object) { Object.assign(this, { postMessage: vi.fn(), terminate: vi.fn() }); });
  vi.stubGlobal('Worker', Worker);
  try {
    say({ ...START, scripts, scene: { entities: source ? [{ entityId: 'a', scriptData: { source, enabled: true } }] : [] } });
    expect(document.getElementById('no-scripts')!.hidden).toBe(!missing);
    button().click();
    await settle();
    expect(Worker).toHaveBeenCalledTimes(count);
    say({ type: 'stop' });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('shows how far the download is, and says each quarter to a screen reader', async () => {
  vi.mocked(startPublishedGame).mockReturnValueOnce(new Promise(() => {}));
  say(START);
  button().click();
  await vi.waitFor(() => expect(startPublishedGame).toHaveBeenCalled());
  const { onProgress, onState } = vi.mocked(startPublishedGame).mock.lastCall![0].engine!;
  const bar = document.getElementById('download') as HTMLProgressElement;
  const size = () => document.getElementById('download-size')!.textContent;
  onProgress!(3_000_000, null);
  expect([bar.hasAttribute('value'), size(), said()]).toEqual([false, '3 MB', 'Loading game...']);
  onProgress!(4_000_000, 14_000_000);
  expect([bar.value, size(), said()]).toEqual([28, '28%', 'Loading game, 25%']);
  onState!('retrying');
  expect([size(), said()]).toEqual(['Connection lost, starting again', 'Connection lost, starting again']);
  onProgress!(1_000_000, 14_000_000);
  expect([bar.value, size()]).toEqual([7, '7%']);
  onState!('done');
  // Compiling takes a while, and nobody knows how long.
  expect([bar.hasAttribute('value'), size(), said()]).toEqual([false, 'Preparing the engine', 'Preparing the engine']);
  say({ type: 'stop' });
});

it('takes the note about missing parts away once the visitor has had time to read it', async () => {
  const note = document.getElementById('no-scripts')!;
  say({ ...START, scripts: true, missing: true, scene: { entities: [] } });
  const setTimer = vi.spyOn(window, 'setTimeout');
  button().click();
  await settle();
  expect(note.hidden).toBe(false);
  const [hide] = setTimer.mock.calls.find(([, delay]) => delay === HIDE_NOTE_AFTER_MS)!;
  (hide as () => void)();
  expect(note.hidden).toBe(true);
  setTimer.mockRestore();
});

it('says that parts are missing when the page does, and passes on what a notch covers', async () => {
  say({ ...START, scripts: true, missing: true, scene: { entities: [] } });
  expect(document.getElementById('no-scripts')!.hidden).toBe(false);
  say({ type: 'insets', top: 0, right: 5, bottom: 34, left: 'x' as never });
  button().click();
  await settle();
  say({ type: 'insets', top: 40, right: 0, bottom: 1e9, left: -5 });
  say({ type: 'stop' });
  expect(setInsets.mock.calls.map(([{ top, right, bottom, left }]) => [top, right, bottom, left])).toEqual([[0, 5, 34, 0], [40, 0, 200, 0]]);
});

it('does not say that the game has started when its scripts could not be loaded', async () => {
  vi.stubGlobal('Worker', class { constructor() { throw new Error('refused'); } });
  try {
    vi.mocked(startPublishedGame).mockImplementation(async ({ beforePlay }) => {
      expect(await beforePlay?.()).toBe(false);
      return { handle_command } as never;
    });
    say({ ...START, scripts: true, scene: { entities: [{ entityId: 'a', scriptData: { source: 'run()', enabled: true } }] } });
    button().click();
    await vi.waitFor(() => expect(posted.at(-1)?.message).toMatchObject({ type: 'scripts-stopped', reason: 'worker' }));
    await vi.waitFor(() => expect(document.getElementById('busy')!.hidden).toBe(true));
    expect(states()).toEqual(['waiting', 'loading']);
    expect(said()).toBe('');
    expect(document.activeElement?.id).toBe('again');
    say({ type: 'stop' });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('asks the page for another scene, and gives the game what comes', async () => {
  const played = vi.mocked(createPlayedGame);
  played.mockClear();
  const levels = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  say({ ...START, scripts: true, levels });
  button().click();
  const { load, list } = played.mock.calls[0][5]!.levels!;
  expect(list).toEqual(levels);
  const answers = [];
  for (const answer of [{ scene: { entities: [] } }, { problem: 'changed' }] as const) {
    const level = load('b');
    expect(posted.at(-1)).toEqual({ message: envelope({ type: 'level-wanted', id: 'b' }), to: SITE });
    say({ type: 'level', id: 'other', scene: {} });
    say({ type: 'level', id: 'b', ...answer }, 'https://other.example');
    say({ type: 'level', id: 'b', ...answer });
    answers.push(await level);
  }
  expect(answers).toEqual([{ scene: { entities: [] } }, 'This game has been updated. Reload the page to go on.']);
  const failing = load('b');
  say({ type: 'level', id: 'b', problem: 'failed' });
  await expect(failing).rejects.toThrow('could not load');
});
