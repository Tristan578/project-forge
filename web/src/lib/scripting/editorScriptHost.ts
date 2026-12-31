/** What the editor gives the script runner: its stores, its worker, and what it does with each message. */
import { useEditorStore } from '@/stores/editorStore';
import { MAX_DIALOGUE_WORK, takeDialogueWork, useDialogueStore } from '@/stores/dialogueStore';
import { audioManager } from '@/lib/audio/audioManager';
import { extractWaveform } from '@/lib/audio/waveformExtractor';
import {
  createPhysicsHandler,
  createAiHandler,
  createAssetHandler,
  createAudioHandler,
  createAnimationHandler,
  createLeaderboardHandler,
} from '@/lib/scripting/channels';
import { handleLocalScriptCommand } from '@/lib/scripting/localScriptCommands';
import { asGameCommand } from '@/lib/scenes/sceneEdits';
import { entitiesGoneSincePlay } from '@/lib/scenes/deletedEntities';
import { publishPlayTick } from '@/lib/playtest/playTickBus';
import { getScriptIsolationMode, resolveScriptTransport } from '@/lib/scripting/sandboxConfig';
import {
  createSandboxedScriptHost,
  SCRIPT_SANDBOX_RUNTIME_FAILED_MESSAGE,
  SCRIPT_SANDBOX_START_FAILED_MESSAGE,
  SCRIPT_SANDBOX_UNAVAILABLE_MESSAGE,
  SCRIPT_SANDBOX_UNSUPPORTED_MESSAGE,
  type ScriptWorkerLike,
} from '@/lib/scripting/sandboxOrigin';
import type { GameCameraData, ScriptLogEntry } from '@/stores/slices/types';
import { connectDialogue, dialogueVariables } from './dialogueBridge';
import { scriptTimeoutMessage } from './scriptTimeoutMessage';
import { loadScriptWorker, newScriptWorker } from './scriptWorkerLoader';
import { dismissToast, showLoading } from '@/lib/toast';
import type { Dispatch, ScriptDialogue, ScriptGameState, ScriptRunnerHost, ScriptRunnerOutput } from './scriptRunner';

type Log = (entry: ScriptLogEntry) => void;

/**
 * How many sandbox `runtime` failure details one Play session writes to the
 * devtools before a single "suppressed" line. See `reportSandboxRuntimeFailure`.
 */
export const SANDBOX_RUNTIME_ERROR_CONSOLE_LIMIT = 5;

/** Start the worker of one session, in the transport that is configured. */
function createEditorWorker(log: Log, fail: (message: string) => void): ScriptWorkerLike {
  // Sandbox `runtime` failures seen this play session. A script can throw
  // uncaught errors for as long as Play runs (`setInterval(() => { throw … }, 0)`),
  // and the host relays every one, so reporting them 1:1 is an unbounded console
  // and store-update loop.
  let failures = 0;

  /**
   * An uncaught error in a sandboxed worker that had already started. Play keeps
   * running — the scripts may well still be working — so this neither stops Play
   * nor touches the watchdog; it only reports, and reports boundedly:
   *
   * - The script console gets the fixed creator message ONCE per session. It is
   *   the same words every time, so a second copy tells the creator nothing and
   *   costs a store update (and a panel re-render) per error.
   * - The devtools get the first {@link SANDBOX_RUNTIME_ERROR_CONSOLE_LIMIT}
   *   raw details, then one "suppressed" line, then nothing. Not once: `detail`
   *   differs per error and is the developer's only account of it, so the first
   *   few show whether this is one error repeating or several distinct ones.
   *   Not unbounded: past that, more lines add nothing and would bury the rest.
   */
  const reportSandboxRuntimeFailure = (detail: string) => {
    const seen = ++failures;
    if (seen <= SANDBOX_RUNTIME_ERROR_CONSOLE_LIMIT) {
      console.error(`[ScriptRunner] Script sandbox runtime failure: ${detail}`);
    } else if (seen === SANDBOX_RUNTIME_ERROR_CONSOLE_LIMIT + 1) {
      console.error('[ScriptRunner] Further script sandbox runtime failures this Play session are suppressed.');
    }
    if (seen === 1) {
      log({ entityId: '*', level: 'error', message: SCRIPT_SANDBOX_RUNTIME_FAILED_MESSAGE, timestamp: Date.now() });
    }
  };

  // Transport only (#8700). Both branches run the same scriptWorker.ts and
  // receive/emit the same messages; everything else is shared.
  // NEXT_PUBLIC_SCRIPT_ISOLATION is read inside getScriptIsolationMode() as a
  // literal member expression — see sandboxConfig.ts.
  const { transport, notice, noticeDetail } = resolveScriptTransport(getScriptIsolationMode());
  const worker: ScriptWorkerLike =
    transport === 'sandboxed-origin'
      ? createSandboxedScriptHost({
          // The script console is read by game creators: it gets plain
          // words, and the raw error / bundling hint goes to the devtools.
          onError: (...report) => {
            // Destructured from the rest tuple so `phase` narrows `reason`:
            // past the runtime branch it is a SandboxBootFailureReason.
            const [detail, phase, reason] = report;
            if (phase === 'runtime') {
              reportSandboxRuntimeFailure(detail);
              return;
            }
            console.error(`[ScriptRunner] Script sandbox ${phase} failure (${reason}): ${detail}`);
            // A worker the browser refused will be refused again, and a
            // build without the bundled worker fails on every Play, so the
            // retry advice would be a dead end for both: say what is true
            // instead. A timeout or a failed source load may be transient.
            const creatorMessage =
              reason === 'worker-error'
                ? SCRIPT_SANDBOX_UNSUPPORTED_MESSAGE
                : reason === 'not-bundled'
                  ? SCRIPT_SANDBOX_UNAVAILABLE_MESSAGE
                  : SCRIPT_SANDBOX_START_FAILED_MESSAGE;
            // The scripts never started and never will this session. Say so
            // ONCE and stop Play now: left running, the ticks keep arming
            // the watchdog, and 5 s later it would tell the creator their
            // script is a possible infinite loop — which it is not. The host
            // reports nothing after terminate(), so this is always the live
            // session (Sentry review on #10256).
            fail(creatorMessage);
          },
        })
      : newScriptWorker();
  if (notice) {
    if (noticeDetail) console.warn(`[ScriptRunner] ${noticeDetail}`);
    log({ entityId: '*', level: 'warn', message: notice, timestamp: Date.now() });
  }
  return worker;
}

const fetchJson = async (url: string, init?: RequestInit) => {
  const resp = await fetch(url, init);
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${resp.statusText}`);
  }
  return resp.json();
};

const editorChannels = (dispatchCommand: Dispatch): ReturnType<ScriptRunnerHost['channels']> => ({
  physics: createPhysicsHandler({ dispatchCommand }),
  animation: createAnimationHandler({ dispatchCommand }),
  audio: createAudioHandler({
    detectLoopPoints: (assetId: string) => Promise.resolve(audioManager.detectLoopPoints(assetId)),
    getWaveform: (assetId: string) => {
      const buffer = audioManager.getBuffer(assetId);
      if (!buffer) return Promise.resolve(null);
      return Promise.resolve(extractWaveform(buffer));
    },
  }),
  ai: createAiHandler({ fetchJson }),
  asset: createAssetHandler({ fetchJson }),
  // Multiplayer channel — stub handler until networking backend exists.
  // Throws so script catch blocks work correctly; the error message is
  // forwarded to the worker as { success: false, error: "..." }.
  multiplayer: async () => {
    throw new Error('Multiplayer is not yet available. This feature will be enabled in a future update.');
  },
  // Leaderboard channel. The editor's test-play session carries no
  // published-game identity — the editor store holds no clerk id or slug —
  // and must never submit test scores to a real published board, so both
  // are null here and the handler rejects with a clear reason. A published
  // play host that runs the worker would supply the real userId/slug.
  leaderboard: createLeaderboardHandler({ fetchJson, userId: null, slug: null }),
});

const game: ScriptGameState = {
  scripts: () => {
    const { primaryId, primaryScript, allScripts, sceneGraph } = useEditorStore.getState();
    // Deleted in the frame that started Play. The graph without them is already here.
    const gone = new Set(entitiesGoneSincePlay(sceneGraph));
    const scripts = primaryScript && primaryId && !gone.has(primaryId)
      ? [{ entityId: primaryId, source: primaryScript.source, enabled: primaryScript.enabled }] : [];
    for (const [entityId, { source, enabled }] of Object.entries(allScripts)) {
      if (!gone.has(entityId) && !scripts.some((script) => script.entityId === entityId)) scripts.push({ entityId, source, enabled });
    }
    return scripts;
  },
  entities: () => Object.entries(useEditorStore.getState().sceneGraph.nodes).map(([entityId, { name, components }]) => ({
    entityId,
    name,
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a component name not found is unset; falls back to 'unknown'
    type: components.find((component) => component.startsWith('EntityType')) || 'unknown',
  })),
  scenes: () => {
    const { scenes, activeSceneId } = useEditorStore.getState();
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank active scene name is unset; falls back to 'Main'
    return { current: scenes.find(({ id }) => id === activeSceneId)?.name || 'Main', all: scenes.map(({ name }) => name) };
  },
  localization: () => {
    const { locales, sourceLocale, previewLocale } = useEditorStore.getState();
    return { locales, sourceLocale, previewLocale };
  },
  skeletons2d: () => useEditorStore.getState().skeletons2d,
  tilemaps: () => useEditorStore.getState().tilemaps,
  physics2d: () => useEditorStore.getState().physics2d,
};

const dialogue: ScriptDialogue = {
  variables: () => dialogueVariables(),
  connect: connectDialogue,
  takeWork: takeDialogueWork,
  workPerFrame: MAX_DIALOGUE_WORK,
  handle: (message) => {
    const store = useDialogueStore.getState();
    switch (message.type) {
      case 'dialogue_start':
        store.startDialogue(message.treeId);
        break;
      case 'dialogue_end':
        store.endDialogue();
        break;
      case 'dialogue_advance':
        store.advanceDialogue();
        break;
      case 'dialogue_skip':
        store.skipTypewriter();
        break;
      case 'dialogue_set_variable':
        // The running game's value, never the authored one, which is saved with the
        // scene. The store ignores an id that names no tree, `__proto__` included.
        return store.setRuntimeVariable(message.treeId, message.key, message.value);
    }
    return true;
  },
};

const output: Omit<ScriptRunnerOutput, 'log' | 'failed'> = {
  // These two change the scene through the editor's store, and Stop puts it back.
  localCommand: (command, payload) => asGameCommand(() => handleLocalScriptCommand(command, payload, () => useEditorStore.getState())),
  hud: (elements) => useEditorStore.getState().setHudElements(elements),
  uiScreen: async ({ action, target }) => {
    try {
      const uiStore = (await import('@/stores/uiBuilderStore')).useUIBuilderStore;
      uiStore.getState().handleRuntimeScreenAction(action, target, useEditorStore.getState().activeSceneId);
    } catch {
      // uiBuilderStore not available yet
    }
  },
  uiWidget: async (message) => {
    try {
      const uiStore = (await import('@/stores/uiBuilderStore')).useUIBuilderStore;
      uiStore.getState().handleRuntimeWidgetAction(message, useEditorStore.getState().activeSceneId);
    } catch {
      // uiBuilderStore not available yet
    }
  },
  camera: (change) => {
    const store = useEditorStore.getState();
    const cameraId = store.activeGameCameraId ?? store.primaryId;
    if (!cameraId) return;
    const existing: GameCameraData = store.allGameCameras[cameraId] || { mode: 'thirdPersonFollow', targetEntity: null };
    asGameCommand(() => store.setGameCamera(cameraId, { ...existing, ...change }));
  },
  cameraShake: (intensity, duration) => {
    const { activeGameCameraId, cameraShake } = useEditorStore.getState();
    if (activeGameCameraId) cameraShake(activeGameCameraId, intensity, duration);
  },
  loadScene: (name, transition) => { void useEditorStore.getState().startSceneTransition(name, transition); },
  restartScene: () => {
    const { scenes, activeSceneId, startSceneTransition } = useEditorStore.getState();
    const name = scenes.find(({ id }) => id === activeSceneId)?.name;
    if (name) void startSceneTransition(name, { type: 'instant' });
  },
  win: () => {
    const { gameWon, setGameWon } = useEditorStore.getState();
    if (gameWon) return false;
    setGameWon(true);
    return true;
  },
  score: (score) => useEditorStore.getState().setGameScore(score),
  // Fan the raw engine play-tick out to the record/replay bus (#9902).
  // This is the ONE place a per-frame engine snapshot exists on the main
  // thread; the input-trace recorder and the replay observer read it here
  // rather than each opening a second bridge to the engine. Publishing is
  // best-effort and defensively isolated inside the bus, so it can never
  // fault the play loop.
  frame: ({ entities, inputState }, elapsedMs) => publishPlayTick({
    entities: entities as Record<string, { position: [number, number, number] }>,
    inputState: (inputState ?? { pressed: {}, axes: {} }) as { pressed: Record<string, boolean>; axes: Record<string, number> },
    elapsedMs,
  }),
};

const LOADING_TOAST = 'scripts-loading';
/** A wait that is shorter than this is not worth a word. */
const SAY_LOADING_AFTER_MS = 500;

/** The game already runs while its scripts are on their way, so say why nothing happens in it. */
function sayWhileLoading(loading: Promise<void> | null): Promise<void> | null {
  if (!loading || !game.scripts().some(({ enabled }) => enabled)) return loading;
  let shown = false;
  const timer = setTimeout(() => {
    if (useEditorStore.getState().engineMode === 'edit') return;
    shown = true;
    showLoading('Loading your scripts…', { id: LOADING_TOAST });
  }, SAY_LOADING_AFTER_MS);
  const done = () => {
    clearTimeout(timer);
    stopped();
    if (shown) dismissToast(LOADING_TOAST);
  };
  // Stop comes before the scripts do.
  const stopped = useEditorStore.subscribe(({ engineMode }) => { if (engineMode === 'edit') done(); });
  loading.then(done, done);
  return loading;
}

/** The editor as a place to run scripts in. `log` writes to the script console. */
export const createEditorScriptHost = (
  engine: ScriptRunnerHost['engine'], log: Log, failed: ScriptRunnerOutput['failed'],
): ScriptRunnerHost => ({
  engine,
  createWorker: (fail) => createEditorWorker(log, fail),
  // The sandbox has a limit and words of its own for a worker that does not start.
  loading: () => (resolveScriptTransport(getScriptIsolationMode()).transport === 'revoke' ? sayWhileLoading(loadScriptWorker()) : null),
  channels: editorChannels,
  game,
  dialogue,
  output: { ...output, log, failed },
  timeoutMessage: () => {
    const { allScripts, sceneGraph } = useEditorStore.getState();
    return scriptTimeoutMessage(allScripts, sceneGraph.nodes);
  },
  hasEnded: () => useEditorStore.getState().engineMode === 'edit',
});
