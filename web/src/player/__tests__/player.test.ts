/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startPublishedGame } from '@/lib/play/startPublishedGame';
import { envelope, type PageMessage } from '@/lib/play/playerMessages';
import { runPlayer } from '../player';

vi.mock('@/lib/play/startPublishedGame', () => ({ startPublishedGame: vi.fn() }));

const SITE = 'https://site.example';
const START: PageMessage = { type: 'start', title: 'My game', scene: { entities: [] }, engineRoot: 'https://cdn.example/1' };
const handle_command = vi.fn();
let posted: { message: Record<string, unknown>; to: unknown }[];
let listeners: AbortController;

// In jsdom a window is its own parent, so it stands in for the page here.
const say = (message: PageMessage, origin = SITE, source: Window | null = window) =>
  window.dispatchEvent(new MessageEvent('message', { data: envelope(message), origin, source }));
const states = () => posted.filter(({ message }) => message.type === 'status').map(({ message }) => message.state);
const button = () => document.getElementById('start') as HTMLButtonElement;
const settle = () => vi.waitFor(() => expect(states()).not.toHaveLength(2));

beforeEach(() => {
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
  runPlayer([SITE]);
});
afterEach(() => {
  listeners.abort();
  vi.restoreAllMocks();
});

it('says it is ready, waits for a click, and plays what the page sent', async () => {
  expect(posted.map(({ message }) => message.type)).toEqual(['ready']);
  expect(button().hidden).toBe(true);
  say(START);
  expect(button().hidden).toBe(false);
  expect(startPublishedGame).not.toHaveBeenCalled();
  button().click();
  button().click();
  await settle();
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

it('passes on why a game cannot start, and what went wrong on the way', async () => {
  vi.mocked(startPublishedGame).mockImplementation(async ({ engine, onRenderError, onRefused }) => {
    engine.onOriginSkipped?.('https://cdn.example/1/engine-pkg-webgl2/', new Error('no https://cdn.example/1/x.js'));
    engine.onOriginUsed?.('/engine-pkg-webgl2/');
    onRenderError({ outcome: 'stopped' });
    onRefused('set_quality', new Error('Engine refused set_quality: no'));
    throw new Error('No camera');
  });
  say(START);
  button().click();
  await settle();
  const messages = posted.map(({ message: { channel: _channel, ...message } }) => message);
  expect(messages).toEqual(expect.arrayContaining([
    { type: 'problem', kind: 'origin-skipped', text: 'cdn.example: no <url>' },
    { type: 'engine', backend: 'webgl2', fromCdn: false },
    { type: 'render-error', payload: { outcome: 'stopped' } },
    { type: 'problem', kind: 'refused', text: 'Engine refused set_quality: no' },
  ]));
  expect(messages.at(-1)).toEqual({ type: 'status', state: 'failed', reason: 'No camera' });
});

it('stops the engine, or a start that is still going', async () => {
  say(START);
  button().click();
  await settle();
  say({ type: 'stop' });
  expect(handle_command).toHaveBeenCalledWith('stop', {});
  expect(vi.mocked(startPublishedGame).mock.calls[0][0].signal.aborted).toBe(true);
  expect(states().at(-1)).toBe('ended');
});
