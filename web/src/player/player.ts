/**
 * The published-game player, inside its own frame on the game's own origin
 * (specs/2026-12-22-published-game-runtime.md, section 5.4).
 *
 * It has no session, store, monitoring or API. The page sends it a scene, and it reports
 * back what happens. `scripts/build-player.cjs` bundles it; the host is `infra/player-host`.
 */
import { backendOf, isCdnOrigin } from '@/lib/engine/loadPlayEngine';
import { SceneLoadCancelled } from '@/lib/engine/playSceneLoad';
import { envelope, PROTOCOL_VERSION, readPageMessage, type FrameMessage, type PageMessage, type PlayerFailure } from '@/lib/play/playerMessages';
import { startPublishedGame } from '@/lib/play/startPublishedGame';

const CANVAS_ID = 'play-canvas';

type Game = Extract<PageMessage, { type: 'start' }>;

/**
 * Listen to the page and run what it sends.
 * @param siteOrigins The origins whose pages may talk to the player.
 */
export function runPlayer(siteOrigins: readonly string[]): void {
  const canvas = document.getElementById(CANVAS_ID) as HTMLCanvasElement;
  const start = document.getElementById('start') as HTMLButtonElement;
  const busy = document.getElementById('busy') as HTMLElement;
  const status = document.getElementById('status') as HTMLElement;
  let page: string | null = null;
  let game: Game | null = null;
  let running: AbortController | null = null;
  let stopEngine: (() => void) | null = null;

  const post = (message: FrameMessage) => {
    if (page !== null) window.parent.postMessage(envelope(message), page);
  };

  async function play({ scene, engineRoot }: Game): Promise<void> {
    const abort = new AbortController();
    let stage: PlayerFailure = 'engine';
    running = abort;
    status.textContent = 'Starting engine...';
    // Before the button that has the focus goes away.
    status.focus();
    start.hidden = true;
    busy.hidden = false;
    post({ type: 'status', state: 'loading' });
    try {
      const engine = await startPublishedGame({
        canvasId: CANVAS_ID,
        scene,
        signal: abort.signal,
        engine: {
          cdnRoot: engineRoot,
          onOriginSkipped: () => post({ type: 'origin-skipped' }),
          onOriginUsed: (path) => post({ type: 'engine', backend: backendOf(path), fromCdn: isCdnOrigin(path) }),
        },
        onRenderError: (payload) => post({ type: 'render-error', payload: payload as Record<string, unknown> }),
        onRefused: (command) => post({ type: 'refused', command }),
        onStage: (next) => { stage = next; },
      });
      if (!engine) return;
      stopEngine = () => { engine.handle_command('stop', {}); };
      busy.hidden = true;
      status.textContent = 'The game has started.';
      canvas.focus();
      post({ type: 'status', state: 'playing' });
    } catch (error) {
      if (abort.signal.aborted || error instanceof SceneLoadCancelled) return;
      // The page gets a code. The words are for whoever looks at the console.
      console.error('[SpawnForge player]', error);
      busy.hidden = true;
      status.textContent = '';
      post({ type: 'failed', reason: stage });
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || !siteOrigins.includes(event.origin)) return;
    const message = readPageMessage(event.data);
    if (message?.type === 'start' && game === null) {
      page = event.origin;
      game = message;
      document.title = message.title;
      canvas.setAttribute('aria-label', message.title.trim() ? `${message.title}, game` : 'Game');
      start.hidden = false;
      status.textContent = 'Click to play';
      post({ type: 'status', state: 'waiting' });
    } else if (message?.type === 'stop' && game !== null) {
      running?.abort();
      stopEngine?.();
      stopEngine = null;
      start.hidden = true;
      busy.hidden = true;
      status.textContent = 'The game has stopped.';
      post({ type: 'status', state: 'ended' });
    }
  });
  start.addEventListener('click', () => {
    if (game && !running) void play(game);
  });

  // The page is not known yet. This says nothing about the game, and only our pages may
  // frame the player.
  window.parent.postMessage(envelope({ type: 'ready', version: PROTOCOL_VERSION }), '*');
}
