/**
 * The page's side of the player on its own origin, through GamePlayer.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PLAYER_FRAME_READY_TIMEOUT_MS } from '@/lib/config/timeouts';
import { captureException, captureMessage, setTag } from '@/lib/monitoring/sentry-client';
import { envelope, type FrameMessage } from '@/lib/play/playerMessages';
import { GamePlayer } from '../GamePlayer';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/monitoring/sentry-client', () => ({
  captureException: vi.fn(), captureMessage: vi.fn(), addBreadcrumb: vi.fn(), setTag: vi.fn(),
}));

const PLAYER = { origin: 'https://player.example', url: 'https://player.example/abc/index.html' };
const SCENE = { entities: [] };
const frame = () => document.querySelector('iframe') as HTMLIFrameElement;
const say = (message: FrameMessage, from: { origin?: string; source?: Window | null } = {}) => act(() => {
  window.dispatchEvent(new MessageEvent('message', {
    data: envelope(message), origin: PLAYER.origin, source: frame().contentWindow, ...from,
  }));
});

async function open() {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ game: { id: '1', title: 'My game', slug: 'g', creatorName: 'Ada', sceneData: SCENE } }),
  }));
  render(<GamePlayer userId="u" slug="g" player={PLAYER} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

beforeEach(() => {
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

  it('gets the game when it is ready, addressed to its origin', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENGINE_CDN_URL', 'https://cdn.example');
    vi.stubEnv('NEXT_PUBLIC_ENGINE_VERSION', 'abc');
    await open();
    const post = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => {});
    say({ type: 'ready' });
    expect(post).toHaveBeenCalledWith(
      envelope({ type: 'start', title: 'My game', scene: SCENE, engineRoot: 'https://cdn.example/abc' }), PLAYER.origin,
    );
    expect(screen.queryByText('Loading game...')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(PLAYER_FRAME_READY_TIMEOUT_MS); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is not believed from another origin or window', async () => {
    await open();
    say({ type: 'status', state: 'failed', reason: 'Sign in again' }, { origin: 'https://other.example' });
    say({ type: 'status', state: 'failed', reason: 'Sign in again' }, { source: window });
    expect(screen.queryByText('Sign in again')).toBeNull();
    say({ type: 'status', state: 'failed', reason: 'No camera' });
    expect(screen.getByText('No camera')).toBeDefined();
  });

  it('that never answers becomes an error, and the retry opens a new frame', async () => {
    await open();
    await act(async () => { await vi.advanceTimersByTimeAsync(PLAYER_FRAME_READY_TIMEOUT_MS); });
    expect(screen.getByRole('alert').textContent).toContain('could not be reached');
    expect(frame()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(frame().src).toBe(PLAYER.url);
  });

  it('has its render errors shown and its reports sent, up to a limit', async () => {
    await open();
    say({ type: 'engine', backend: 'webgl2', fromCdn: true });
    expect(setTag).toHaveBeenCalledWith('wasm.source', 'cdn');
    say({ type: 'problem', kind: 'origin-skipped', text: 'cdn.example: gone' });
    expect(captureMessage).toHaveBeenCalledTimes(1);
    say({ type: 'render-error', payload: { errorClass: 'validation', outcome: 'stopped', detail: 'x', occurrence: 1 } });
    expect(screen.getByTestId('play-render-error')).toHaveAttribute('data-outcome', 'stopped');
    expect(captureException).toHaveBeenLastCalledWith(expect.any(Error), expect.objectContaining({ engineBackend: 'webgl2' }));
    for (let i = 0; i < 50; i++) say({ type: 'problem', kind: 'refused', text: 'again' });
    expect(vi.mocked(captureException).mock.calls.length + vi.mocked(captureMessage).mock.calls.length).toBe(20);
  });
});
