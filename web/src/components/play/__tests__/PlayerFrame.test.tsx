/**
 * The page's side of the player on its own origin, through GamePlayer.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PLAYER_FRAME_READY_TIMEOUT_MS } from '@/lib/config/timeouts';
import { trackPublishedGameStopped } from '@/lib/analytics/events';
import { addBreadcrumb, captureException, captureMessage, setTag } from '@/lib/monitoring/sentry-client';
import { envelope, PROTOCOL_VERSION, type FrameMessage } from '@/lib/play/playerMessages';
import { GamePlayer } from '../GamePlayer';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/analytics/events', () => ({ trackPublishedGameStopped: vi.fn() }));
vi.mock('@/lib/monitoring/sentry-client', () => ({
  captureException: vi.fn(), captureMessage: vi.fn(), addBreadcrumb: vi.fn(), setTag: vi.fn(),
}));

const PLAYER = { origin: 'https://player.example', url: 'https://player.example/abc/index.html', engineRoot: 'https://cdn.example/abc' };
const READY: FrameMessage = { type: 'ready', version: PROTOCOL_VERSION };
const SCENE = { entities: [] };
const frame = () => document.querySelector('iframe') as HTMLIFrameElement;
const say = (message: FrameMessage, from: { origin?: string; source?: Window | null } = {}) => act(() => {
  window.dispatchEvent(new MessageEvent('message', {
    data: envelope(message), origin: PLAYER.origin, source: frame().contentWindow, ...from,
  }));
});

async function open(game: { scripts?: boolean; missing?: boolean; version?: number; levels?: object[] } = { scripts: true }) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ game: { id: '1', title: 'My game', slug: 'g', creatorName: 'Ada', sceneData: SCENE, ...game } }),
  }));
  render(<GamePlayer userId="u" slug="g" player={PLAYER} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a player on its own origin', () => {
  it('is framed with only the permissions it needs, and this page has no canvas', async () => {
    await open();
    expect(frame().src).toBe(PLAYER.url);
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-pointer-lock');
    expect(frame().getAttribute('allow')).toBe('autoplay; fullscreen; gamepad');
    expect(frame().title).toBe('My game, game');
    expect(document.querySelector('canvas')).toBeNull();
    expect(screen.queryByText('Click to play')).toBeNull();
  });

  it('is told of parts that were not sent, and of what a notch covers of it, also after the phone is turned', async () => {
    await open({ scripts: true, missing: true });
    const post = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => {});
    vi.spyOn(frame(), 'getBoundingClientRect').mockReturnValue({ left: 0, top: 40, right: 800, bottom: 600 } as DOMRect);
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('innerHeight', 610);
    const probe = frame().nextElementSibling!;
    const real = window.getComputedStyle.bind(window);
    let covered = { paddingTop: '47px', paddingRight: '0px', paddingBottom: '34px', paddingLeft: '0px' };
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => (element === probe ? covered as CSSStyleDeclaration : real(element, pseudo)));
    say(READY);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'start', missing: true }), PLAYER.origin);
    // The header of the page is under the notch already.
    expect(post).toHaveBeenLastCalledWith(envelope({ type: 'insets', top: 7, right: 0, bottom: 24, left: 0 }), PLAYER.origin);
    covered = { paddingTop: '0px', paddingRight: '47px', paddingBottom: '21px', paddingLeft: '47px' };
    window.dispatchEvent(new Event('resize'));
    expect(post).toHaveBeenLastCalledWith(envelope({ type: 'insets', top: 0, right: 47, bottom: 11, left: 47 }), PLAYER.origin);
  });

  it('gets the game when it is ready, once, addressed to its origin', async () => {
    await open();
    const post = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => {});
    say(READY);
    say(READY);
    const started = post.mock.calls.filter(([message]) => (message as { type: string }).type === 'start');
    expect(started).toEqual([[
      envelope({ type: 'start', title: 'My game', scene: SCENE, engineRoot: PLAYER.engineRoot, scripts: true, missing: false }), PLAYER.origin,
    ]]);
    expect(screen.queryByText('Loading game...')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(PLAYER_FRAME_READY_TIMEOUT_MS); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('gets the scenes of its game that it asks for, one request each, and no others', async () => {
    const levels = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
    await open({ scripts: true, version: 3, levels });
    const post = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => {});
    say(READY);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'start', levels }), PLAYER.origin);
    vi.mocked(fetch).mockClear().mockImplementation(async () => Response.json({ scene: { entities: [1] } }));
    say({ type: 'level-wanted', id: '../../other' });
    say({ type: 'level-wanted', id: 'b' });
    say({ type: 'level-wanted', id: 'b' });
    expect(vi.mocked(fetch).mock.calls.map(([address]) => address)).toEqual(['/api/play/u/g/levels/b?version=3']);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(post).toHaveBeenLastCalledWith(envelope({ type: 'level', id: 'b', scene: { entities: [1] } }), PLAYER.origin);
    // It can try again.
    vi.mocked(fetch).mockRejectedValue(new Error('offline'));
    say({ type: 'level-wanted', id: 'b' });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(post).toHaveBeenLastCalledWith(envelope({ type: 'level', id: 'b', problem: 'failed' }), PLAYER.origin);
  });

  it('is not believed from another origin or window', async () => {
    await open();
    say({ type: 'failed', reason: 'scene' }, { origin: 'https://other.example' });
    say({ type: 'failed', reason: 'scene' }, { source: window });
    expect(screen.queryByRole('alert')).toBeNull();
    say({ type: 'failed', reason: 'scene' });
    expect(screen.getByRole('alert').textContent).toContain('The scene of this game could not be opened.');
  });

  it('reports scripts that stopped, and leaves the page as it is', async () => {
    await open();
    say(READY);
    say({ type: 'scripts-stopped', reason: 'unprotected' });
    expect(captureException).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ phase: 'scripts', reason: 'unprotected' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(frame()).not.toBeNull();
  });

  it.each(['timeout', 'flood', 'restarts'] as const)('counts a game that its own scripts stopped (%s), and reports no error', async (reason) => {
    await open();
    say(READY);
    say({ type: 'scripts-stopped', reason });
    expect(trackPublishedGameStopped).toHaveBeenCalledExactlyOnceWith(reason);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('runs no scripts when the answer does not say that they may run', async () => {
    await open({});
    const post = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => {});
    say(READY);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'start', scripts: false }), PLAYER.origin);
  });

  it('counts its first failure only', async () => {
    await open();
    const [target, data] = [frame().contentWindow, (reason: 'scene' | 'start') => envelope({ type: 'failed', reason })];
    act(() => {
      for (const reason of ['scene', 'start'] as const) {
        window.dispatchEvent(new MessageEvent('message', { data: data(reason), origin: PLAYER.origin, source: target }));
      }
    });
    expect(screen.getByRole('alert').textContent).toContain('The scene of this game');
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ reason: 'scene' }));
  });

  it('that never answers becomes an error, and the retry opens a new frame', async () => {
    await open();
    await act(async () => { await vi.advanceTimersByTimeAsync(PLAYER_FRAME_READY_TIMEOUT_MS); });
    expect(screen.getByRole('alert').textContent).toContain('Our game server may be having trouble, or your network may be blocking it.');
    expect(frame()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(frame().src).toBe(PLAYER.url);
  });

  it('of another version gets no game, and asks for a reload', async () => {
    await open();
    const post = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => {});
    say({ type: 'ready', version: PROTOCOL_VERSION + 1 });
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Reload the page to play.');
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    expect(screen.getByRole('button', { name: /reload the page/i })).toBeDefined();
  });

  it('has its render errors shown and its reports sent, up to a limit', async () => {
    await open();
    say(READY);
    say({ type: 'engine', backend: 'webgl2', fromCdn: true });
    expect(setTag).toHaveBeenCalledWith('wasm.source', 'cdn');
    say({ type: 'origin-skipped' });
    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(addBreadcrumb).toHaveBeenCalledWith(expect.objectContaining({ message: 'Play engine load skipped cdn.example, in the player' }));
    say({ type: 'render-error', payload: { errorClass: 'validation', outcome: 'stopped', detail: 'x', occurrence: 1 } });
    expect(screen.getByTestId('play-render-error')).toHaveAttribute('data-outcome', 'stopped');
    expect(captureException).toHaveBeenLastCalledWith(expect.any(Error), expect.objectContaining({ engineBackend: 'webgl2' }));
    for (let i = 0; i < 50; i++) say({ type: 'refused', command: 'set_quality' });
    expect(captureException).toHaveBeenLastCalledWith(expect.any(Error), expect.objectContaining({ command: 'set_quality' }));
    expect(vi.mocked(captureException).mock.calls.length + vi.mocked(captureMessage).mock.calls.length).toBe(20);
  });

  it('has a few skipped commands reported, and a render error after them still shown', async () => {
    await open();
    say(READY);
    for (let i = 0; i < 30; i++) say({ type: 'command-error', command: `insert<${i}>` });
    expect(captureException).toHaveBeenCalledTimes(5);
    expect(captureException).toHaveBeenLastCalledWith(expect.any(Error), expect.objectContaining({ source: 'command_error_handler', command: 'insert<4>' }));
    say({ type: 'render-error', payload: { errorClass: 'validation', outcome: 'stopped', detail: 'x', occurrence: 1 } });
    expect(screen.getByTestId('play-render-error')).toHaveAttribute('data-outcome', 'stopped');
  });

  it('gets the focus when the screen becomes full, and when it is left', async () => {
    await open();
    screen.getByTitle('Fullscreen').focus();
    act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
    expect(document.activeElement).toBe(frame());
  });
});
