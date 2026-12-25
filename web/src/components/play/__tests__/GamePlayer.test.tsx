/**
 * Render tests for GamePlayer component.
 *
 * @vitest-environment jsdom
 */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@/test/utils/componentTestUtils';
import { waitFor, fireEvent, act } from '@testing-library/react';
import { GamePlayer } from '../GamePlayer';
import { loadPlayEngine } from '@/lib/engine/loadPlayEngine';
import { addBreadcrumb, captureException, captureMessage, setTag } from '@/lib/monitoring/sentry-client';
import {
  PLAY_GAME_FETCH_TIMEOUT_MS,
  PLAY_ENGINE_SETTLE_MS,
  PLAY_SCENE_LOAD_RETRY_MS,
} from '@/lib/config/timeouts';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

vi.mock('lucide-react', () => ({
  ArrowLeft: (props: Record<string, unknown>) => <span data-testid="arrow-left" {...props} />,
  Maximize: (props: Record<string, unknown>) => <span data-testid="maximize-icon" {...props} />,
  Minimize: (props: Record<string, unknown>) => <span data-testid="minimize-icon" {...props} />,
  Loader2: (props: Record<string, unknown>) => <span data-testid="loader-icon" {...props} />,
  Share2: (props: Record<string, unknown>) => <span data-testid="share-icon" {...props} />,
  X: (props: Record<string, unknown>) => <span data-testid="x-icon" {...props} />,
  GitFork: (props: Record<string, unknown>) => <span data-testid="fork-icon" {...props} />,
  RotateCw: (props: Record<string, unknown>) => <span data-testid="retry-icon" {...props} />,
  Flag: (props: Record<string, unknown>) => <span data-testid="flag-icon" {...props} />,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/lib/engine/loadPlayEngine', async (importOriginal) => ({
  // Real isCdnOrigin/describeOrigin: the wasm.source tag assertions below must
  // exercise the exported implementation, not a copy of its regex.
  ...(await importOriginal<typeof import('@/lib/engine/loadPlayEngine')>()),
  loadPlayEngine: vi.fn(),
}));

vi.mock('@/lib/monitoring/sentry-client', () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  setTag: vi.fn(),
}));

const mockGame = {
  id: 'game-1',
  title: 'My Awesome Game',
  description: 'A cool game',
  slug: 'my-awesome-game',
  version: 1,
  creatorName: 'Alice',
  sceneData: {},
};

describe('GamePlayer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows loading spinner initially', () => {
    global.fetch = vi.fn().mockImplementation(() => new Promise(() => {})); // never resolves
    render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
    expect(screen.getByText('Loading game...')).toBeDefined();
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 }).textContent).not.toBe('');
  });

  it('shows loader icon while loading', () => {
    global.fetch = vi.fn().mockImplementation(() => new Promise(() => {}));
    render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
    expect(screen.getByTestId('loader-icon')).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders game title after successful fetch', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ game: mockGame }),
    });
    render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
    await waitFor(() => {
      expect(screen.getByText('My Awesome Game')).toBeDefined();
    });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('renders creator name after successful fetch', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ game: mockGame }),
    });
    render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
    await waitFor(() => {
      expect(screen.getByText('by Alice')).toBeDefined();
    });
  });

  it('shows Click to play after successful fetch', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ game: mockGame }),
    });
    render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
    await waitFor(() => {
      expect(screen.getByText('Click to play')).toBeDefined();
    });
  });

  /**
   * The <ReportGameDialog> in the header had zero coverage from here: every
   * prop it takes is computed in GamePlayer, so a wrong gameId (project id
   * instead of the published_games row id) or a dropped isAuthenticated would
   * only show up in production. These render the REAL dialog — no mock — and
   * assert on what it does with what GamePlayer handed it.
   */
  describe('report wiring', () => {
    function loadedFetch() {
      return vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ game: mockGame }),
      });
    }

    it('passes the published_games row id, not the slug, to the report route', async () => {
      const fetchMock = loadedFetch();
      global.fetch = fetchMock as unknown as typeof global.fetch;

      render(<GamePlayer userId="user-1" slug="my-awesome-game" isAuthenticated />);
      await waitFor(() => expect(screen.getByText('My Awesome Game')).toBeDefined());

      fireEvent.click(screen.getByLabelText('Report this game'));
      fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'spam' } });
      fireEvent.click(screen.getByText('Submit report').closest('button')!);

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      // mockGame.id — the row id. The slug shares this component's props and
      // would look just as plausible at the call site.
      expect(fetchMock.mock.calls[1][0]).toBe('/api/community/games/game-1/report');
    });

    it('gives a signed-out viewer a sign-in link that returns to this game', async () => {
      global.fetch = loadedFetch() as unknown as typeof global.fetch;

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await waitFor(() => expect(screen.getByText('My Awesome Game')).toBeDefined());

      // isAuthenticated defaults to false — a form here could only ever 401.
      expect(screen.queryByLabelText('Report this game')).toBeNull();
      const link = screen.getByLabelText('Sign in to report this game');
      expect(link.getAttribute('href')).toBe(
        '/sign-in?redirect_url=%2Fplay%2Fuser-1%2Fmy-awesome-game'
      );
    });
  });

  it('shows Game Not Found when fetch returns 404', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: 'Game not found' }),
    });
    render(<GamePlayer userId="user-1" slug="nonexistent" />);
    await waitFor(() => {
      expect(screen.getByText('Game Not Found')).toBeDefined();
    });
    expect(screen.getByRole('alert')).toHaveAttribute('aria-live', 'assertive');
    expect(screen.getByText(':(')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('shows error message on failed fetch', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: 'Game not found' }),
    });
    render(<GamePlayer userId="user-1" slug="nonexistent" />);
    await waitFor(() => {
      expect(screen.getByText('Game not found')).toBeDefined();
    });
  });

  it('offers no other try for a game that is too big, because that changes nothing', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 413, json: () => Promise.resolve({ error: 'This game is too big to load.' }) });
    render(<GamePlayer userId="user-1" slug="big" />);
    expect(await screen.findByText('This game is too big to load.')).toBeDefined();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('alert').textContent).not.toMatch(/reload/i);
  });

  it('offers to reload the page after another answer without a game', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503, json: () => Promise.resolve({ error: 'Try later.' }) });
    render(<GamePlayer userId="user-1" slug="busy" />);
    expect(await screen.findByRole('button', { name: 'Reload the page' })).toBeDefined();
  });

  it('shows Back to SpawnForge link on error', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: 'Game not found' }),
    });
    render(<GamePlayer userId="user-1" slug="nonexistent" />);
    await waitFor(() => {
      expect(screen.getByText('Back to SpawnForge')).toBeDefined();
    });
  });

  it('shows Something Went Wrong for non-404 errors', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: 'Internal server error' }),
    });
    render(<GamePlayer userId="user-1" slug="some-game" />);
    await waitFor(() => {
      expect(screen.getByText('Something Went Wrong')).toBeDefined();
    });
  });

  it.each([
    ['Too many requests. Try again in 2 minutes.', 1],
    ['Game not found', 0],
  ])('after "%s" offers %i way to load the page again', async (error, count) => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, json: () => Promise.resolve({ error }) });
    render(<GamePlayer userId="user-1" slug="some-game" />);
    await screen.findByText(error);
    expect(screen.queryAllByRole('button', { name: 'Reload the page' })).toHaveLength(count);
  });

  it('shows network error message on fetch exception', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('Network failure'));
    render(<GamePlayer userId="user-1" slug="some-game" />);
    await waitFor(() => {
      expect(screen.getByText('Network error -- could not load game')).toBeDefined();
    });
  });

  it('renders fullscreen button after game loads', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ game: mockGame }),
    });
    render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
    await waitFor(() => {
      expect(screen.getByTestId('maximize-icon')).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // Bounded loading (PF-1017 family / #9055)
  //
  // Both the metadata fetch and engine init used to be unbounded: a request or
  // a WASM load that never settled left the user on a spinner forever with no
  // error, no retry, and no telemetry.
  // -------------------------------------------------------------------------
  describe('bounded loading', () => {
    /** A fetch that only ever settles by being aborted. */
    function stallingFetch() {
      return vi.fn((_url: string, init?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }),
      );
    }

    function okFetch(game: typeof mockGame = mockGame) {
      return vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ game }),
      });
    }

    /** A published 2D game: the scene file carries `metadata.projectType` (#10227). */
    const twoDGame = {
      ...mockGame,
      sceneData: { formatVersion: 3, metadata: { name: 'Side Scroller', projectType: '2d' }, entities: [] },
    };

    function stubRuntime() {
      return {
        init_engine: vi.fn(),
        handle_command: vi.fn(),
        set_event_callback: vi.fn(),
      };
    }

    /**
     * Advance fake timers and flush the microtask queue inside `act`.
     *
     * RTL's `waitFor` cannot be used under vitest fake timers: its fake-timer
     * branch is gated on a global `jest` object, so with vitest it falls back
     * to a real `setInterval` that the frozen clock never fires — the poll
     * spins until the test times out. Driving the clock explicitly is both
     * deterministic and faster.
     */
    async function advance(ms = 0) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleErrorSpy.mockRestore();
      vi.useRealTimers();
    });

    it('surfaces an error when the game fetch never settles', async () => {
      global.fetch = stallingFetch() as unknown as typeof global.fetch;
      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);

      expect(screen.getByText('Loading game...')).toBeDefined();

      await advance(PLAY_GAME_FETCH_TIMEOUT_MS);

      expect(screen.getByText('Something Went Wrong')).toBeDefined();
      expect(captureException).toHaveBeenCalledTimes(1);
    });

    it('loads in development, where React mounts everything twice', async () => {
      let calls = 0;
      global.fetch = vi.fn((_url: string, { signal }: RequestInit) => new Promise((resolve, reject) => {
        calls += 1;
        signal!.addEventListener('abort', () => reject(signal!.reason));
        if (calls === 2) resolve({ ok: true, json: () => Promise.resolve({ game: mockGame }) });
      })) as unknown as typeof global.fetch;
      render(<StrictMode><GamePlayer userId="user-1" slug="my-awesome-game" /></StrictMode>);
      await advance();
      expect(calls).toBe(2);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText('Click to play')).toBeDefined();
      expect(captureException).not.toHaveBeenCalled();
    });

    it('does not report an abort caused by unmount', async () => {
      global.fetch = stallingFetch() as unknown as typeof global.fetch;
      const { unmount } = render(<GamePlayer userId="user-1" slug="my-awesome-game" />);

      unmount();
      await advance(PLAY_GAME_FETCH_TIMEOUT_MS * 2);

      expect(captureException).not.toHaveBeenCalled();
    });

    it('waits for the engine as long as it takes, shows how far it is, and offers a retry when it fails', async () => {
      global.fetch = okFetch();
      let giveUp: (error: Error) => void = () => {};
      let onProgress: ((receivedBytes: number, totalBytes: number | null) => void) | undefined;
      vi.mocked(loadPlayEngine).mockImplementation((options) => {
        onProgress = options?.onProgress;
        return new Promise((_resolve, reject) => { giveUp = reject; });
      });

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      expect(screen.getByText('Starting engine...')).toBeDefined();
      expect(screen.getByTestId('loader-icon')).toHaveAttribute('aria-hidden', 'true');

      await advance(3 * 60_000);
      act(() => onProgress!(7_000_000, 14_000_000));
      expect(screen.getByRole('progressbar', { name: 'Downloading the engine' })).toHaveAttribute('aria-valuenow', '50');
      expect(captureException).not.toHaveBeenCalled();

      giveUp(new Error('The game engine could not be loaded. Check your connection and try again.'));
      await advance();
      expect(screen.getByText(/Check your connection and try again/)).toBeDefined();
      // Exactly one report.
      expect(captureException).toHaveBeenCalledTimes(1);
      // init_engine never ran, so restarting is safe and must be offered.
      expect(screen.getByText('Try again')).toBeDefined();
    });

    it('waits for a large scene over a slow line', async () => {
      const scene = new TextEncoder().encode(JSON.stringify({ game: { id: 'g', title: 'Big game', slug: 'my-awesome-game', sceneData: {} } }));
      const stream = (pieces: number, signal: AbortSignal) => new Response(new ReadableStream<Uint8Array>({
        // As in a browser: an answer that nobody waits for any more breaks off.
        start(controller) { signal.addEventListener('abort', () => controller.error(signal.reason)); },
        async pull(controller) {
          if (pieces === 0) return new Promise<void>(() => {});
          pieces -= 1;
          // eslint-disable-next-line no-restricted-syntax -- the clock is fake; the server is the one that waits
          await new Promise((resolve) => setTimeout(resolve, PLAY_GAME_FETCH_TIMEOUT_MS - 1000));
          if (signal.aborted) return;
          const at = Math.floor(scene.length / 4);
          const from = (3 - pieces) * at;
          controller.enqueue(scene.slice(from, pieces === 0 ? undefined : from + at));
          if (pieces === 0) controller.close();
        },
      }, { highWaterMark: 0 }));
      global.fetch = vi.fn(async (_url: unknown, init: RequestInit) => stream(4, init.signal!)) as unknown as typeof global.fetch;
      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance(4 * PLAY_GAME_FETCH_TIMEOUT_MS);
      expect(screen.getByText('Click to play')).toBeDefined();
      expect(screen.getByText('Big game')).toBeDefined();
    });

    it('gives up on a scene whose answer began and then stands still', async () => {
      const silent = new Response(new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode('{"game":')) }));
      global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
        const reader = silent.body!.getReader();
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) { init?.signal?.addEventListener('abort', () => controller.error(init.signal!.reason)); },
          async pull(controller) { controller.enqueue((await reader.read()).value!); },
        }));
      }) as unknown as typeof global.fetch;
      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance(PLAY_GAME_FETCH_TIMEOUT_MS - 1000);
      expect(screen.queryByText(/stopped for/)).toBeNull();
      await advance(2000);
      expect(screen.getByText(/Loading this game stopped for 15 seconds/)).toBeDefined();
    });

    it('reports a skipped engine origin and tags the one that served', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      vi.mocked(loadPlayEngine).mockImplementation(async (options) => {
        // Drive the loader's callbacks the way a stalled CDN would.
        options?.onOriginSkipped?.(
          'https://engine.example.test/abc1234/engine-pkg-webgl2/',
          new Error('Engine load from https://engine.example.test/abc1234/engine-pkg-webgl2/ timed out after 12000ms'),
        );
        options?.onOriginUsed?.('/engine-pkg-webgl2/');
        return runtime;
      });

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      await advance(PLAY_ENGINE_SETTLE_MS);

      expect(addBreadcrumb).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'wasm',
          level: 'warning',
          message: expect.stringMatching(/^Play engine load skipped engine\.example\.test: .*timed out/),
        }),
      );
      // Host only: the error fed in above quotes the full versioned URL, and
      // neither the SHA nor the path may reach Sentry.
      const breadcrumb = vi.mocked(addBreadcrumb).mock.calls[0][0] as { message?: string };
      expect(breadcrumb.message).not.toContain('abc1234');
      expect(breadcrumb.message).not.toContain('/engine-pkg-');
      expect(captureMessage).toHaveBeenCalledWith('Play engine origin skipped, falling back', 'warning');
      expect(setTag).toHaveBeenCalledWith('wasm.source', 'same-origin');
      // A fallback that succeeded is not an error.
      expect(captureException).not.toHaveBeenCalled();
      expect(runtime.handle_command).toHaveBeenCalledWith('play', {});
    });

    it('tags the CDN as the source when it served the engine', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      vi.mocked(loadPlayEngine).mockImplementation(async (options) => {
        options?.onOriginUsed?.('https://engine.example.test/abc1234/engine-pkg-webgpu/');
        return runtime;
      });

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      await advance(PLAY_ENGINE_SETTLE_MS);

      expect(setTag).toHaveBeenCalledWith('wasm.source', 'cdn');
      expect(addBreadcrumb).not.toHaveBeenCalled();
    });

    it('reports nothing to Sentry on the happy path', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      await advance(PLAY_ENGINE_SETTLE_MS);

      expect(runtime.handle_command).toHaveBeenCalledWith('play', {});
      expect(captureException).not.toHaveBeenCalled();
      expect(screen.queryByText('Starting engine...')).toBeNull();
    });

    // The engine deserialises the JS value it is handed. A JSON STRING arrives
    // as one string with no fields, so `load_scene` was refused ("Missing
    // 'json' field") on every published game and nothing reported it (#10196).
    it('sends load_scene as { json } and every other command as an object, never a JSON string (#10196)', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      runtime.handle_command.mockReturnValue({ success: true });
      vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      await advance(PLAY_ENGINE_SETTLE_MS);

      expect(runtime.handle_command).toHaveBeenCalledWith('load_scene', {
        json: JSON.stringify(mockGame.sceneData),
      });
      for (const [, payload] of runtime.handle_command.mock.calls) {
        expect(typeof payload).toBe('object');
      }
      // Scene first, then play — never play before the scene is in.
      const order = runtime.handle_command.mock.calls.map((call) => call[0] as string);
      expect(order.indexOf('load_scene')).toBeLessThan(order.indexOf('play'));
      expect(screen.queryByText('Starting engine...')).toBeNull();
    });

    it('waits for the engine to accept commands before giving up on the scene (#10196)', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      let attempts = 0;
      runtime.handle_command.mockImplementation((command: string) => {
        if (command !== 'load_scene') return { success: true };
        attempts += 1;
        return attempts < 3
          ? { success: false, error: 'PendingCommands resource not initialized' }
          : { success: true };
      });
      vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      await advance(PLAY_SCENE_LOAD_RETRY_MS * 3 + PLAY_ENGINE_SETTLE_MS);

      expect(attempts).toBe(3);
      expect(runtime.handle_command).toHaveBeenCalledWith('play', {});
      expect(captureException).not.toHaveBeenCalled();
      expect(screen.queryByText('Starting engine...')).toBeNull();
    });

    it('surfaces a refused scene instead of playing the default scene (#10196)', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      runtime.handle_command.mockImplementation((command: string) =>
        command === 'load_scene'
          ? { success: false, error: 'Scene has 0 entities' }
          : { success: true },
      );
      vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      await advance(PLAY_ENGINE_SETTLE_MS);

      expect(screen.getByText('Scene failed to load: Scene has 0 entities')).toBeDefined();
      expect(runtime.handle_command).not.toHaveBeenCalledWith('play', expect.anything());
      expect(captureException).toHaveBeenCalledTimes(1);
      // The engine owns the canvas by now, so no restart is offered.
      expect(screen.queryByText('Try again')).toBeNull();
    });

    it('treats a refused play command as a failed start: an error, never a ready canvas that does not play', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      runtime.handle_command.mockImplementation((command: string) =>
        command === 'play' ? { success: false, error: 'Cannot play: scene has no camera' } : { success: true },
      );
      vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      await advance(PLAY_ENGINE_SETTLE_MS);

      expect(screen.getByText('The game could not start: Cannot play: scene has no camera')).toBeDefined();
      expect(captureException).toHaveBeenCalledTimes(1);
      expect(vi.mocked(captureException).mock.calls[0][1]).toMatchObject({ surface: 'play', phase: 'engine-init' });
      // The engine owns the canvas by now, so no restart is offered.
      expect(screen.queryByText('Try again')).toBeNull();
    });

    // The engine's 2D camera — the only one sprites render through — exists
    // only in 2D mode, and nothing on `/play` ever asked for it: a published 2D
    // game loaded in the default 3D mode, reached "ready", and showed nothing
    // (#10227). The scene file now carries the type, the engine restores it on
    // `load_scene`, and the player ALSO sends it explicitly, after the scene is
    // accepted and before `play`, so the contract is pinned here without a
    // real engine and a refusal is a failed start rather than a blank canvas.
    describe('project type (#10227)', () => {
      it('a 2D game: load_scene, then set_project_type, then play', async () => {
        global.fetch = okFetch(twoDGame);
        const runtime = stubRuntime();
        runtime.handle_command.mockReturnValue({ success: true });
        vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

        render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
        await advance();
        fireEvent.click(screen.getByText('Click to play'));
        await advance(PLAY_ENGINE_SETTLE_MS);

        expect(runtime.handle_command).toHaveBeenCalledWith('set_project_type', { projectType: '2d' });
        const order = runtime.handle_command.mock.calls.map((call) => call[0] as string);
        expect(order.indexOf('load_scene')).toBeLessThan(order.indexOf('set_project_type'));
        expect(order.indexOf('set_project_type')).toBeLessThan(order.indexOf('play'));
        // Once: the engine queues the file's own type on load, so a second
        // explicit send is a no-op there, and a third would be a loop.
        expect(order.filter((command) => command === 'set_project_type')).toHaveLength(1);
        expect(screen.queryByText('Starting engine...')).toBeNull();
        expect(captureException).not.toHaveBeenCalled();
      });

      it('a 3D or legacy game sends no set_project_type: the engine default is already right', async () => {
        // `mockGame.sceneData` is `{}` — the shape of every publication made
        // before the field existed.
        global.fetch = okFetch();
        const runtime = stubRuntime();
        runtime.handle_command.mockReturnValue({ success: true });
        vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

        render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
        await advance();
        fireEvent.click(screen.getByText('Click to play'));
        await advance(PLAY_ENGINE_SETTLE_MS);

        expect(runtime.handle_command).not.toHaveBeenCalledWith('set_project_type', expect.anything());
        expect(runtime.handle_command).toHaveBeenCalledWith('play', {});
      });

      it('a refused set_project_type is a failed start, the same path as a refused play', async () => {
        global.fetch = okFetch(twoDGame);
        const runtime = stubRuntime();
        runtime.handle_command.mockImplementation((command: string) =>
          command === 'set_project_type'
            ? { success: false, error: 'projectType must be "2d" or "3d", got "2d"' }
            : { success: true },
        );
        vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

        render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
        await advance();
        fireEvent.click(screen.getByText('Click to play'));
        await advance(PLAY_ENGINE_SETTLE_MS);

        expect(
          screen.getByText('The game could not start: 2D mode was refused: projectType must be "2d" or "3d", got "2d"'),
        ).toBeDefined();
        // Never play a 2D scene through the 3D camera: that is the blank
        // canvas this exists to replace.
        expect(runtime.handle_command).not.toHaveBeenCalledWith('play', expect.anything());
        expect(captureException).toHaveBeenCalledTimes(1);
        expect(vi.mocked(captureException).mock.calls[0][1]).toMatchObject({ surface: 'play', phase: 'engine-init' });
        // The engine owns the canvas by now, so no restart is offered.
        expect(screen.queryByText('Try again')).toBeNull();
      });
    });

    it('still reports a refused optional command (set_quality) without an error screen (#10196)', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      runtime.handle_command.mockImplementation((command: string) =>
        command === 'set_quality' ? { success: false, error: 'Unknown preset' } : { success: true },
      );
      vi.mocked(loadPlayEngine).mockResolvedValue(runtime);
      const touch = Object.getOwnPropertyDescriptor(navigator, 'maxTouchPoints');
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
      try {
        render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
        await advance();
        fireEvent.click(screen.getByText('Click to play'));
        await advance(PLAY_ENGINE_SETTLE_MS);
      } finally {
        if (touch) Object.defineProperty(navigator, 'maxTouchPoints', touch);
        else delete (navigator as unknown as Record<string, unknown>).maxTouchPoints;
      }

      expect(runtime.handle_command).toHaveBeenCalledWith('set_quality', { preset: 'low' });
      expect(captureException).toHaveBeenCalledTimes(1);
      expect(vi.mocked(captureException).mock.calls[0][0]).toEqual(new Error('Engine refused set_quality: Unknown preset'));
      expect(vi.mocked(captureException).mock.calls[0][1]).toMatchObject({ surface: 'play', phase: 'command', command: 'set_quality' });
      expect(screen.queryByText('Something Went Wrong')).toBeNull();
      expect(screen.queryByText('Starting engine...')).toBeNull();
    });

    it('lets initEngine finish when the player unmounts during the settle delay: no play, no error, no hang', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      runtime.handle_command.mockReturnValue({ success: true });
      vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

      const { unmount } = render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      // The scene is accepted at once; we are now inside the settle delay.
      await advance(PLAY_ENGINE_SETTLE_MS / 2);
      expect(runtime.handle_command).toHaveBeenCalledWith('load_scene', expect.anything());
      expect(runtime.handle_command).not.toHaveBeenCalledWith('play', expect.anything());

      unmount();
      await advance(PLAY_ENGINE_SETTLE_MS * 2);

      expect(runtime.handle_command).not.toHaveBeenCalledWith('play', expect.anything());
      expect(captureException).not.toHaveBeenCalled();
    });

    it('stops sending load_scene the moment the player unmounts mid-boot', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      runtime.handle_command.mockReturnValue({ success: false, error: 'PendingCommands resource not initialized' });
      vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

      const { unmount } = render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      await advance(PLAY_SCENE_LOAD_RETRY_MS * 2);
      const attemptsBeforeLeaving = runtime.handle_command.mock.calls.length;
      expect(attemptsBeforeLeaving).toBeGreaterThanOrEqual(2);

      unmount();
      await advance(PLAY_SCENE_LOAD_RETRY_MS * 20);

      expect(runtime.handle_command.mock.calls.length).toBe(attemptsBeforeLeaving);
      expect(captureException).not.toHaveBeenCalled();
    });

    it('does not offer a retry once the engine has taken the canvas', async () => {
      global.fetch = okFetch();
      const runtime = stubRuntime();
      runtime.handle_command.mockImplementation((command: string) => {
        if (command === 'load_scene') throw new Error('scene rejected');
      });
      vi.mocked(loadPlayEngine).mockResolvedValue(runtime);

      render(<GamePlayer userId="user-1" slug="my-awesome-game" />);
      await advance();
      fireEvent.click(screen.getByText('Click to play'));
      await advance();

      expect(screen.getByText('scene rejected')).toBeDefined();
      expect(runtime.init_engine).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Try again')).toBeNull();
    });
  });
});
