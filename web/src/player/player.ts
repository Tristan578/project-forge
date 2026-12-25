/**
 * The published-game player, inside its own frame on the game's own origin
 * (specs/2026-12-22-published-game-runtime.md, section 5.4).
 *
 * It has no session, store, monitoring or API. The page sends it a scene, and it reports
 * back what happens. `scripts/build-player.cjs` bundles it; the host is `infra/player-host`.
 */
import { backendOf, isCdnOrigin, type PlayEngineRuntime } from '@/lib/engine/loadPlayEngine';
import { SceneLoadCancelled } from '@/lib/engine/playSceneLoad';
import { envelope, PROTOCOL_VERSION, readPageMessage, type FrameMessage, type PageMessage, type PlayerFailure } from '@/lib/play/playerMessages';
import { startPublishedGame } from '@/lib/play/startPublishedGame';
import { readSceneScripts } from '@/lib/scripting/sceneScripts';
import { createGameScripts, type GameScripts } from './gameScripts';
import { describeDownload, type DownloadProgress } from '@/lib/wasm/progressNumbers';
import { createScreen, LOADING, STARTED } from './screen';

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
  const noScripts = document.getElementById('no-scripts') as HTMLElement;
  let page: string | null = null;
  let game: Game | null = null;
  let running: AbortController | null = null;
  let engine: PlayEngineRuntime | null = null;
  let scripts: GameScripts | null = null;
  const screen = createScreen(() => {
    scripts?.restart();
    canvas.focus();
  });

  const post = (message: FrameMessage) => {
    if (page !== null) window.parent.postMessage(envelope(message), page);
  };

  const bar = document.getElementById('download') as HTMLProgressElement;
  const size = document.getElementById('download-size') as HTMLElement;
  let progress: DownloadProgress | null = null;
  let saidQuarter = 0;
  /** What is seen moves all the time. A screen reader hears each quarter, when the connection was lost, and when the download is over. */
  const showProgress = (next: DownloadProgress | null) => {
    const before = describeDownload(progress).label;
    progress = next;
    const { label, amount, percent, isDone } = describeDownload(next);
    /** Compiling and a lost connection have words. In between the numbers say it. */
    const hasWords = isDone || next?.state === 'retrying';
    if (percent === null || isDone) bar.removeAttribute('value');
    else bar.value = percent;
    size.textContent = next === null ? '' : hasWords ? label : amount;
    if (hasWords && label !== before) screen.say(label);
    const quarter = Math.floor((percent ?? 0) / 25);
    if (!hasWords && quarter > saidQuarter && quarter < 4) screen.say(`${LOADING.replace('...', '')}, ${quarter * 25}%`);
    saidQuarter = quarter;
  };

  const hasScripts = (scene: unknown) => readSceneScripts(scene).scripts.length > 0;

  async function play({ scene, engineRoot, scripts: mayRun }: Game): Promise<void> {
    const abort = new AbortController();
    let stage: PlayerFailure = 'engine';
    running = abort;
    screen.say(LOADING);
    // Before the button that has the focus goes away.
    status.focus();
    start.hidden = true;
    busy.hidden = false;
    showProgress(null);
    post({ type: 'status', state: 'loading' });
    // Without them, or when published games may not run any, the engine plays alone.
    let playing = true;
    if (mayRun && hasScripts(scene)) {
      scripts = createGameScripts(scene, () => engine, screen, (reason) => post({ type: 'scripts-stopped', reason }));
    }
    try {
      const started = await startPublishedGame({
        canvasId: CANVAS_ID,
        scene,
        signal: abort.signal,
        engine: {
          cdnRoot: engineRoot,
          onOriginSkipped: () => post({ type: 'origin-skipped' }),
          onProgress: (receivedBytes, totalBytes) => showProgress({ receivedBytes, totalBytes, state: 'running' }),
          onState: (state) => showProgress({ receivedBytes: 0, totalBytes: null, ...progress, state }),
          onOriginUsed: (path) => post({ type: 'engine', backend: backendOf(path), fromCdn: isCdnOrigin(path) }),
        },
        onEvent: (type, payload) => scripts?.onEvent(type, payload),
        onRenderError: (payload) => post({ type: 'render-error', payload: payload as Record<string, unknown> }),
        onCommandError: (command) => post({ type: 'command-error', command }),
        onRefused: (command) => post({ type: 'refused', command }),
        beforePlay: async () => {
          if (scripts) playing = await scripts.ready();
          return playing;
        },
        onStage: (next) => { stage = next; },
      });
      if (!started) return;
      engine = started;
      busy.hidden = true;
      if (!playing) {
        // The screen says why, and its button has the focus.
        status.textContent = '';
        return;
      }
      screen.say(STARTED);
      canvas.focus();
      post({ type: 'status', state: 'playing' });
    } catch (error) {
      if (abort.signal.aborted || error instanceof SceneLoadCancelled) return;
      // The page gets a code. The words are for whoever looks at the console.
      console.error('[SpawnForge player]', error);
      scripts?.stop();
      scripts = null;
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
      // The visitor would otherwise see a game that does not respond, and no reason.
      noScripts.hidden = message.scripts || !hasScripts(message.scene);
      status.textContent = 'Click to play';
      post({ type: 'status', state: 'waiting' });
    } else if (message?.type === 'stop' && game !== null) {
      running?.abort();
      scripts?.stop();
      scripts = null;
      engine?.handle_command('stop', {});
      engine = null;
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
