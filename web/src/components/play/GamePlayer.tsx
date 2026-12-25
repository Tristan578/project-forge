'use client';

import { DownloadBar } from '@/components/engine/DownloadBar';
import { clearDownloadProgress, setDownloadProgress, setDownloadState } from '@/lib/wasm/downloadProgress';
import { useEffect, useState, useRef, useCallback, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { ArrowLeft, Maximize, Minimize, Loader2, RotateCw } from 'lucide-react';
import { ShareButtons } from './ShareButtons';
import { RemixButton } from './RemixButton';
import { ReportGameDialog } from './ReportGameDialog';
import { PlayRenderErrorNotice } from './PlayRenderErrorNotice';
import { PlayerFrame, type FrameFailure } from './PlayerFrame';
import type { GamePlayerAddress } from '@/lib/play/gamePlayer';
import { backendOf, describeOrigin, describeSkippedOrigin, isCdnOrigin, PLAY_ENGINE_LOAD_FAILED_MESSAGE } from '@/lib/engine/loadPlayEngine';
import { SceneLoadCancelled } from '@/lib/engine/playSceneLoad';
import { fetchLevel } from '@/lib/play/fetchLevel';
import { readJson } from '@/lib/play/readJson';
import { GAME_FAULTS, type FrameMessage, type LevelName } from '@/lib/play/playerMessages';
import { trackPublishedGameStopped } from '@/lib/analytics/events';
import { startPublishedGame } from '@/lib/play/startPublishedGame';
import { addBreadcrumb, captureException, captureMessage, setTag } from '@/lib/monitoring/sentry-client';
import {
  RENDER_ERROR_CLASS_LABEL,
  parseRenderErrorReport,
  type RenderErrorReport,
} from '@/lib/engine/renderErrorWire';
import { PLAY_GAME_FETCH_TIMEOUT_MS } from '@/lib/config/timeouts';

const CANVAS_ID = 'play-canvas';

// The document URL never changes for the lifetime of this component (a play
// page is a full navigation), so there is nothing to subscribe to.
function subscribeToNothing(): () => void {
  return () => {};
}
function getShareUrlSnapshot(): string {
  return window.location.href;
}
function getServerShareUrlSnapshot(): string {
  return '';
}

/** The player's frame sends only a code, so the words are ours. */
const FRAME_FAILURE_MESSAGE: Record<FrameFailure, string> = {
  engine: PLAY_ENGINE_LOAD_FAILED_MESSAGE,
  scene: 'The scene of this game could not be opened.',
  start: 'The game could not start.',
  unreachable: 'The game player could not be reached. Check your connection and try again. Our game server may be having trouble, or your network may be blocking it.',
  version: 'SpawnForge was updated. Reload the page to play.',
};

interface GameData {
  id: string;
  title: string;
  description: string | null;
  slug: string;
  version: number;
  creatorName: string;
  sceneData: unknown;
  /** Whether published games run their scripts now. Only the player's frame does. */
  scripts?: boolean;
  /** The game has menus, HUDs or conversations that were not sent. */
  missing?: boolean;
  /** All scenes of the game, the one above first. */
  levels?: LevelName[];
}

interface GamePlayerProps {
  userId: string;
  slug: string;
  isAuthenticated?: boolean;
  /** The player on an origin of its own. Without it the game runs in this page. */
  player?: GamePlayerAddress | null;
}

export function GamePlayer({ userId, slug, isAuthenticated = false, player = null }: GamePlayerProps) {
  const [gameData, setGameData] = useState<GameData | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The server's answer when it had no game to give (413: too big, which only its creator can change). */
  const [refusedWith, setRefusedWith] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [engineState, setEngineState] = useState<'idle' | 'loading' | 'ready'>('idle');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [clickToStart, setClickToStart] = useState(false);
  // Only offered when the failure happened BEFORE init_engine ran. Re-entering
  // init_engine on an already-initialized Bevy app is not a supported restart.
  const [canRetry, setCanRetry] = useState(false);
  // Engine render errors (#8887). Same rules as the editor's store: a
  // `stopped` notice is sticky and a later `continued` cannot replace it, and
  // repeated skips are counted in one note rather than stacked.
  const [renderError, setRenderError] = useState<{ notice: RenderErrorReport | null; skippedCount: number }>({
    notice: null,
    skippedCount: 0,
  });
  // shareUrl must come from the browser — window.location.href is undefined
  // during SSR, so reading it at render time causes a hydration mismatch
  // (server: '', client: actual URL). An empty string also throws in addUtm's
  // new URL() call, so ShareButtons is only rendered once the URL is known.
  // useSyncExternalStore gives React both snapshots explicitly: the server one
  // is used for SSR and hydration, the client one for every render after, with
  // no state write and so no extra render pass.
  const shareUrl = useSyncExternalStore(
    subscribeToNothing,
    getShareUrlSnapshot,
    getServerShareUrlSnapshot
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const initStartedRef = useRef(false);
  // Set once init_engine has been handed the canvas — from that point the Bevy
  // app owns it and a retry would double-initialize.
  const engineOwnsCanvasRef = useRef(false);
  const cancelledRef = useRef(false);
  // Aborts every wait inside initEngine on unmount: `loadSceneWhenReady`
  // retries an engine that is still initialising every 50 ms for up to ten
  // seconds, and `cancelledRef` alone was only read once that wait had ended,
  // so a visitor who left mid-boot kept a dead component dispatching
  // `load_scene`. The settle delay before `play` rides the same signal, so an
  // unmount during it RESOLVES the wait (and `cancelledRef` then returns)
  // instead of leaving initEngine suspended with the runtime in its closure.
  const initAbortRef = useRef<AbortController | null>(null);
  // The backend of the build that loaded, for render-error reports. Derived
  // from the engine-pkg path the loader used, which names it.
  const engineBackendRef = useRef<'webgpu' | 'webgl2' | 'unknown'>('unknown');

  // Reset on mount, not just on unmount: StrictMode double-mounts in dev, and a
  // latch that only ever sets `true` would leave the second mount permanently
  // cancelled — the engine would never report ready locally.
  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
      initAbortRef.current?.abort();
    };
  }, []);

  // Fetch game data from the API
  useEffect(() => {
    // Bounded so a stalled request can't leave "Loading game..." spinning
    // forever. Aborting on unmount also stops the setState-after-unmount path.
    const controller = new AbortController();
    let timedOut = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    /** The limit is for standing still. A large scene over a slow line takes longer than it (#10712). */
    const goOn = () => {
      clearTimeout(deadline);
      deadline = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error('timeout'));
      }, PLAY_GAME_FETCH_TIMEOUT_MS);
    };
    goOn();

    async function fetchGame() {
      try {
        const res = await fetch(
          `/api/play/${encodeURIComponent(userId)}/${encodeURIComponent(slug)}`,
          { signal: controller.signal },
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({ error: 'Failed to load game' }));
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank API error message falls back to a generic one, same as an absent one
          setError(data.error || 'Game not found');
          setRefusedWith(res.status);
          setLoading(false);
          return;
        }
        const data = await readJson(res, goOn) as { game: GameData };
        setGameData(data.game);
        setLoading(false);
        setClickToStart(true);
      } catch (err) {
        // An abort raised by unmount must not paint an error over a gone view;
        // an abort raised by the deadline must. `cancelledRef` cannot tell: in
        // development React mounts twice, and it is reset before this runs.
        if (controller.signal.aborted && !timedOut) return;
        if (timedOut) {
          const timeoutErr = new Error(
            `Loading this game stopped for ${PLAY_GAME_FETCH_TIMEOUT_MS / 1000} seconds. Check your connection and try again.`,
          );
          captureException(timeoutErr, { surface: 'play', phase: 'fetch', userId, slug });
          setError(timeoutErr.message);
          setLoading(false);
          return;
        }
        void err;
        setError('Network error -- could not load game');
        setLoading(false);
      } finally {
        clearTimeout(deadline);
      }
    }

    void fetchGame();

    return () => {
      clearTimeout(deadline);
      controller.abort();
    };
  }, [userId, slug]);

  // A GPU error the engine reported. It did not quit (see
  // `engine/src/core/render_errors.rs`): it either skipped a frame or stopped
  // drawing, and a player must be told either way — the frozen, unexplained
  // canvas is what this replaces. The raw wgpu text goes to Sentry and the
  // collapsed details, never the headline.
  const handleRenderError = useCallback((data: unknown) => {
    const report = parseRenderErrorReport(data);
    if (!report) {
      console.warn('[SpawnForge Play] RENDER_ERROR payload was unreadable; no notice shown.', data);
      captureException(new Error('RENDER_ERROR payload was unreadable'), {
        surface: 'play',
        phase: 'render',
        source: 'render_error_handler',
        userId,
        slug,
      });
      return;
    }
    captureException(
      new Error(`Engine render error: ${RENDER_ERROR_CLASS_LABEL[report.errorClass]} (${report.outcome})`),
      {
        surface: 'play',
        phase: 'render',
        source: 'render_error_handler',
        errorClass: report.errorClass,
        outcome: report.outcome,
        occurrence: report.occurrence,
        detail: report.detail,
        engineBackend: engineBackendRef.current,
        userId,
        slug,
      },
    );
    if (cancelledRef.current) return;
    setRenderError((prev) => {
      if (report.outcome === 'stopped') return { ...prev, notice: report };
      if (prev.notice?.outcome === 'stopped') return prev;
      return { notice: report, skippedCount: prev.skippedCount + 1 };
    });
  }, [userId, slug]);

  // The engine skipped a command for an object that was deleted and goes on, so there is
  // nothing for the visitor to do (#10721).
  const reportCommandError = useCallback((command: string) => {
    captureException(new Error('Engine command for a deleted object'), {
      surface: 'play',
      source: 'command_error_handler',
      command,
      engineBackend: engineBackendRef.current,
      userId,
      slug,
    });
  }, [userId, slug]);

  // A CDN that fails or stalls falls back to same-origin and the player
  // never notices — which is the point, and also why it must be
  // reported: a broken CDN prefix would otherwise route every player
  // through the slower origin with nothing in Sentry to show for it.
  // Same signals the editor emits (`wasm.source`, breadcrumb, #8250).
  const reportSkippedOrigin = useCallback((text: string) => {
    addBreadcrumb({ category: 'wasm', message: `Play engine load skipped ${text}`, level: 'warning' });
    captureMessage('Play engine origin skipped, falling back', 'warning');
  }, []);
  const reportRefused = useCallback((command: string, refused: Error) => {
    console.error('[SpawnForge Play]', refused.message);
    captureException(refused, { surface: 'play', phase: 'command', command, userId, slug });
  }, [userId, slug]);

  // Initialize the WASM engine and start the game
  const initEngine = useCallback(async () => {
    if (!gameData || initStartedRef.current) return;
    initStartedRef.current = true;
    setClickToStart(false);
    setEngineState('loading');
    clearDownloadProgress();
    const abort = new AbortController();
    initAbortRef.current = abort;

    try {
      const runtime = await startPublishedGame({
        canvasId: CANVAS_ID,
        scene: gameData.sceneData,
        signal: abort.signal,
        engine: {
          onOriginSkipped: (basePath, err) => reportSkippedOrigin(describeSkippedOrigin(basePath, err)),
          onOriginUsed: (basePath) => {
            setTag('wasm.source', isCdnOrigin(basePath) ? 'cdn' : 'same-origin');
            engineBackendRef.current = backendOf(basePath);
          },
          onProgress: setDownloadProgress,
          onState: setDownloadState,
        },
        onCanvasTaken: () => {
          engineOwnsCanvasRef.current = true;
        },
        onRenderError: handleRenderError,
        onCommandError: reportCommandError,
        onRefused: reportRefused,
      });
      if (runtime) setEngineState('ready');
    } catch (err) {
      if (cancelledRef.current || err instanceof SceneLoadCancelled) return;

      const failure = err instanceof Error ? err : new Error(String(err));
      // Kept alongside captureException: the Sentry client no-ops silently when
      // NEXT_PUBLIC_SENTRY_DSN is unset, which is every local dev run.
      console.error('[SpawnForge Play] Engine init failed:', failure);
      captureException(failure, {
        surface: 'play',
        phase: 'engine-init',
        userId,
        slug,
        engineOwnsCanvas: engineOwnsCanvasRef.current,
      });

      // Back to 'idle': the only overlays keyed off engineState are the
      // "Starting engine..." spinner and the click-to-start button, and the
      // error branch early-returns before either renders.
      setEngineState('idle');
      // A retry re-runs init_engine, which is not safe once Bevy has taken the
      // canvas — so only offer it for failures that happened before that point.
      setCanRetry(!engineOwnsCanvasRef.current);
      setError(
        failure.message || 'Failed to initialize game engine'
      );
    }
  }, [gameData, userId, slug, handleRenderError, reportCommandError, reportSkippedOrigin, reportRefused]);

  // What the player's frame tells this page, already checked by `readFrameMessage`.
  const onFrameMessage = useCallback((message: FrameMessage) => {
    switch (message.type) {
      case 'render-error':
        handleRenderError(message.payload);
        break;
      case 'command-error':
        reportCommandError(message.command);
        break;
      case 'engine':
        engineBackendRef.current = message.backend;
        setTag('wasm.source', message.fromCdn ? 'cdn' : 'same-origin');
        break;
      case 'origin-skipped':
        // The player has two addresses to try, and only one of them can be skipped.
        reportSkippedOrigin(`${describeOrigin(player?.engineRoot ?? '')}, in the player`);
        break;
      case 'scripts-stopped':
        // The frame tells the visitor. What a game did itself is counted, because each of its
        // visitors would report it again. The rest, above all an unprotected worker, is ours.
        if ((GAME_FAULTS as readonly string[]).includes(message.reason)) {
          trackPublishedGameStopped(message.reason);
          break;
        }
        captureException(new Error(`Scripts of a published game stopped: ${message.reason}`), {
          surface: 'play', phase: 'scripts', reason: message.reason, userId, slug,
        });
        break;
      case 'refused':
        reportRefused(message.command, new Error(`Engine refused ${message.command}`));
        break;
      default:
        break;
    }
  }, [handleRenderError, reportCommandError, reportSkippedOrigin, reportRefused, player, userId, slug]);

  const version = gameData?.version ?? 0;
  const loadLevel = useCallback((id: string, signal: AbortSignal) => fetchLevel({ userId, slug, version }, id, signal), [userId, slug, version]);

  const onFrameFailed = useCallback((reason: FrameFailure) => {
    captureException(new Error(`Game player failed: ${reason}`), { surface: 'play', phase: 'player-frame', reason, userId, slug });
    setRenderError({ notice: null, skippedCount: 0 });
    // A retry gets a new frame, and so a new engine. That is always safe, but it would
    // get the same player, so another version needs the page to load again.
    setCanRetry(reason !== 'version');
    setError(FRAME_FAILURE_MESSAGE[reason]);
  }, [userId, slug]);

  const dismissRenderError = useCallback(() => {
    setRenderError((prev) => (prev.notice?.outcome === 'stopped' ? prev : { ...prev, notice: null }));
  }, []);

  const retryEngine = useCallback(() => {
    initStartedRef.current = false;
    setCanRetry(false);
    setError(null);
    if (!player) void initEngine();
  }, [initEngine, player]);

  // Fullscreen toggle
  const toggleFullscreen = useCallback(() => {
    if (!containerRef.current) return;

    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  // Listen for fullscreen changes
  useEffect(() => {
    function onFullscreenChange() {
      setIsFullscreen(!!document.fullscreenElement);
      // The button has the focus now, and the keys should go to the game.
      containerRef.current?.querySelector('iframe')?.focus();
    }

    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, []);

  // --- Error State ---
  if (error && !loading) {
    return (
      <div
        role="alert"
        aria-live="assertive"
        className="flex min-h-dvh flex-col items-center justify-center bg-zinc-950 px-4"
      >
        <div className="max-w-md text-center">
          <div aria-hidden="true" className="mb-4 text-6xl">:(</div>
          <h1 className="mb-2 text-xl font-semibold text-zinc-200">
            {error === 'Game not found' ? 'Game Not Found' : 'Something Went Wrong'}
          </h1>
          <p className="mb-6 text-sm text-zinc-400">{error}</p>
          <div className="flex items-center justify-center gap-2">
            {canRetry && (
              <button
                onClick={retryEngine}
                className="inline-flex items-center gap-2 rounded bg-zinc-700 px-4 py-2 text-sm text-zinc-100 hover:bg-zinc-600"
              >
                <RotateCw size={14} />
                Try again
              </button>
            )}
            {/* There is no engine to restart: the game never arrived (too many
                requests, no connection, a server error), or the engine failed
                after it took the canvas. Load the page again. */}
            {!canRetry && error !== 'Game not found' && refusedWith !== 413 && (
              <button
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-2 rounded bg-zinc-700 px-4 py-2 text-sm text-zinc-100 hover:bg-zinc-600"
              >
                <RotateCw size={14} />
                Reload the page
              </button>
            )}
            <Link
              href="/"
              className="inline-flex items-center gap-2 rounded bg-zinc-800 px-4 py-2 text-sm text-zinc-300 hover:bg-zinc-700"
            >
              <ArrowLeft size={14} />
              Back to SpawnForge
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // --- Loading State ---
  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex min-h-dvh items-center justify-center bg-zinc-950"
      >
        <div className="flex flex-col items-center gap-3">
          <Loader2 aria-hidden="true" size={32} className="animate-spin text-zinc-400" />
          <h1 className="sr-only">Loading published game</h1>
          <p className="text-sm text-zinc-400">Loading game...</p>
        </div>
      </div>
    );
  }

  // --- Game Player ---
  return (
    <div
      ref={containerRef}
      className="flex min-h-dvh flex-col bg-zinc-950"
    >
      {/* Header bar -- minimal chrome */}
      <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="rounded p-1 text-zinc-400 transition-colors hover:text-zinc-300"
            title="Back to SpawnForge"
          >
            <ArrowLeft size={18} />
          </Link>
          <div>
            <h1 className="text-sm font-medium text-zinc-200">
              {gameData?.title}
            </h1>
            <p className="text-xs text-zinc-400">
              by {gameData?.creatorName}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <RemixButton
            userId={userId}
            slug={slug}
            isAuthenticated={isAuthenticated}
          />
          {gameData && shareUrl && (
            <ShareButtons
              gameTitle={gameData.title}
              gameUrl={shareUrl}
            />
          )}
          {/* gameData.id is the published_games row id, which is what the
              report route keys off. userId/slug are only for the sign-in
              return URL when the viewer is signed out. */}
          {gameData && (
            <ReportGameDialog
              gameId={gameData.id}
              userId={userId}
              slug={slug}
              isAuthenticated={isAuthenticated}
            />
          )}
          <button
            onClick={toggleFullscreen}
            className="rounded p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-300"
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
          </button>
        </div>
      </div>

      {/* Canvas area */}
      <div className="relative flex-1">
        {player && gameData ? (
          <PlayerFrame
            player={player}
            title={gameData.title}
            scene={gameData.sceneData}
            scripts={gameData.scripts === true}
            missing={gameData.missing === true}
            levels={gameData.levels}
            loadLevel={loadLevel}
            onMessage={onFrameMessage}
            onFailed={onFrameFailed}
          />
        ) : (
          <canvas id={CANVAS_ID} className="block h-full w-full" />
        )}

        {/* Click to start overlay (autoplay policy). The player's frame has its own:
            a browser allows sound only after a click in the frame that plays it. */}
        {clickToStart && !player && (
          <button
            onClick={initEngine}
            className="absolute inset-0 flex flex-col items-center justify-center bg-zinc-950/80 transition-opacity"
          >
            <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-full border-2 border-zinc-500">
              <div className="ml-1 h-0 w-0 border-y-8 border-l-12 border-y-transparent border-l-white" />
            </div>
            <p className="text-sm text-zinc-400">Click to play</p>
          </button>
        )}

        {/* Engine loading overlay */}
        {engineState === 'loading' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-zinc-950">
            <Loader2 aria-hidden="true" size={32} className="mb-3 animate-spin text-zinc-400" />
            <p className="text-sm text-zinc-400">Starting engine...</p>
            <div className="w-64"><DownloadBar /></div>
          </div>
        )}

        {renderError.notice && (
          <PlayRenderErrorNotice
            notice={renderError.notice}
            skippedCount={renderError.skippedCount}
            onDismiss={dismissRenderError}
          />
        )}
      </div>
    </div>
  );
}
