/** What the editor gives a running game: its stores, its script worker, and what it does with each message. */
import { valueOfCollectible } from '@/lib/gameSession/collectibles';
import { announceRestart } from '@/lib/gameSession/runningSession';
import { useEditorStore } from '@/stores/editorStore';
import { MAX_DIALOGUE_WORK, takeDialogueWork, useDialogueStore } from '@/stores/dialogueStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { audioManager } from '@/lib/audio/audioManager';
import { playSoundsOfLevel } from '@/lib/audio/entityAudioGraph';
import { createOcclusionChecks } from '@/lib/audio/occlusionChecks';
import type { GameSessionHost, SessionScripts } from '@/lib/gameSession/gameSession';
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
import { entitiesGoneSincePlay } from '@/lib/scenes/deletedEntities';
import { publishPlayTick, resetPlayTickBus } from '@/lib/playtest/playTickBus';
import { getScriptIsolationMode, resolveScriptTransport } from '@/lib/scripting/sandboxConfig';
import {
  createSandboxedScriptHost,
  SCRIPT_SANDBOX_RUNTIME_FAILED_MESSAGE,
  SCRIPT_SANDBOX_START_FAILED_MESSAGE,
  SCRIPT_SANDBOX_UNAVAILABLE_MESSAGE,
  SCRIPT_SANDBOX_UNSUPPORTED_MESSAGE,
  type ScriptWorkerLike,
} from '@/lib/scripting/sandboxOrigin';
import { dismissToast, showError, showLoading, showPersistentError, showPersistentWarning } from '@/lib/toast';
import type { GameCameraData, ScriptLogEntry } from '@/stores/slices/types';
import { DEFAULT_TRANSITION } from '@/stores/slices/types';
import { findEditorLevel, openEditorLevel } from './editorLevel';
import { connectDialogue, dialogueVariables } from './dialogueBridge';
import { scriptTimeoutMessage } from './scriptTimeoutMessage';
import type { Dispatch, ScriptDialogue, ScriptGameState, ScriptRunnerHost } from './scriptRunner';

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
      : new Worker(
          new URL('./scriptWorker.ts', import.meta.url),
          { type: 'module' }
        );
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

/** The scene that the author has open. */
const game: ScriptGameState = {
  soundsPlaying: () => audioManager.getPlayingStates(),
  scripts: () => {
    const { primaryId, primaryScript, allScripts } = useEditorStore.getState();
    const scripts = primaryScript && primaryId
      ? [{ entityId: primaryId, source: primaryScript.source, enabled: primaryScript.enabled }] : [];
    for (const [entityId, { source, enabled }] of Object.entries(allScripts)) {
      if (!scripts.some((script) => script.entityId === entityId)) scripts.push({ entityId, source, enabled });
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

/**
 * What scripts did to cameras, by object. The engine puts its own cameras back at the end of a
 * game, and the inspector has to show the same. One that something else has changed since, such
 * as another scene, is left alone.
 */
const changedCameras = new Map<string, { authored: GameCameraData | undefined; last: GameCameraData }>();
function setCameraFromScript(entityId: string, camera: GameCameraData): void {
  const store = useEditorStore.getState();
  changedCameras.set(entityId, { authored: changedCameras.has(entityId) ? changedCameras.get(entityId)!.authored : store.allGameCameras[entityId], last: camera });
  store.setGameCamera(entityId, camera);
}
function putCamerasBack(): void {
  if (changedCameras.size === 0) return;
  const cameras = { ...useEditorStore.getState().allGameCameras };
  for (const [entityId, { authored, last }] of changedCameras) {
    if (JSON.stringify(cameras[entityId]) !== JSON.stringify(last)) continue;
    if (authored) cameras[entityId] = authored;
    else delete cameras[entityId];
  }
  changedCameras.clear();
  useEditorStore.setState({ allGameCameras: cameras });
}

/** A script can ask for any length. */
const MAX_TRANSITION_MS = 5000;

const LOADING_LEVEL = 'loading-level';
/** A wait that is shorter than this is not worth a word. */
const SAY_LOADING_AFTER_MS = 500;

const STOPPED_SCRIPTS = 'stopped-scripts';
/** The messages about slow scripts since the last Play. */
const slowMessages = new Set<string>();
/** Names for a message, and how many more there are. */
const listed = (names: readonly string[]) => {
  const shown = names.slice(0, 5).map((name) => `"${name}"`);
  if (names.length > shown.length) shown.push(`${names.length - shown.length} more`);
  return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
};

const output: Omit<SessionScripts['output'], 'log'> = {
  localCommand: (command, payload) => handleLocalScriptCommand(command, payload, () => ({ ...useEditorStore.getState(), audio: audioManager, setGameCamera: setCameraFromScript })),
  hud: (elements) => useEditorStore.getState().setHudElements(elements),
  camera: (change) => {
    const store = useEditorStore.getState();
    const cameraId = store.activeGameCameraId ?? store.primaryId;
    if (!cameraId) return;
    const existing: GameCameraData = store.allGameCameras[cameraId] || { mode: 'thirdPersonFollow', targetEntity: null };
    setCameraFromScript(cameraId, { ...existing, ...change });
  },
  cameraShake: (intensity, duration) => {
    const { activeGameCameraId, cameraShake } = useEditorStore.getState();
    if (activeGameCameraId) cameraShake(activeGameCameraId, intensity, duration);
  },
  score: (score) => useEditorStore.getState().setGameScore(score),
  // The script console shows it as well, but only while the object is selected.
  scriptsStopped: (names) => showPersistentError(
    `${names.length === 1 ? 'The script of' : 'The scripts of'} ${listed(names)} ${names.length === 1 ? 'was' : 'were'} too slow or never ended, and ${names.length === 1 ? 'was' : 'were'} stopped. The rest of the game goes on. Select the object and open its script to see why.`,
    { id: STOPPED_SCRIPTS },
  ),
  scriptsSlow: (names) => {
    const id = `slow-script:${names.join()}`;
    slowMessages.add(id);
    showPersistentWarning(names.length === 1
      ? `The script of "${names[0]}" is slow, and the game stutters. Select the object and open its script to see how slow.`
      : `Your scripts are slow together, and the game stutters. Those of ${listed(names)} take the most time.`, { id });
  },
};

/**
 * The editor as a place to play a game in.
 * @param log Writes to the script console.
 * @param ended The game could not go on. Called before the person is told.
 */
export function createEditorSessionHost(engine: ScriptRunnerHost['engine'], log: Log, ended: () => void): GameSessionHost {
  const say = (level: ScriptLogEntry['level'], message: string) => log({ entityId: '*', level, message, timestamp: Date.now() });
  const send: Dispatch = (command, payload) => engine.handle_command?.(command, payload);
  const checkOcclusion = createOcclusionChecks(send);
  // What the engine reported during a restart, which the editor did not follow then.
  const leave = () => useEditorStore.setState({ engineMode: 'edit' });
  let level: ReturnType<typeof openEditorLevel> | null = null;
  let loading: ReturnType<typeof setTimeout> | undefined;
  const endLoading = () => {
    if (loading === undefined) return;
    clearTimeout(loading);
    loading = undefined;
    dismissToast(LOADING_LEVEL);
  };
  // The hierarchy shows the scene that plays. That of the open scene is not back yet when a
  // level gives way to it, so what the scripts are told of it is from the first Play.
  let openScene: Pick<ScriptGameState, 'scripts' | 'entities'> = game;
  /** Objects of levels. One that the person selects gets into the stores. */
  const levelObjects = new Set<string>();
  const rememberOpenScene = () => {
    const entities = game.entities();
    // Deleted in the frame that started Play. The graph without them is already here.
    const gone = new Set(entitiesGoneSincePlay(useEditorStore.getState().sceneGraph));
    const own = new Set(entities.map(({ entityId }) => entityId));
    openScene = {
      entities: () => entities,
      scripts: () => game.scripts().filter(({ entityId }) => !gone.has(entityId) && (own.has(entityId) || !levelObjects.has(entityId))),
    };
  };
  const playing = (): ScriptGameState => ({ ...game, ...openScene, ...level?.game });
  return {
    send,
    ui: () => ({ ui: useUIBuilderStore.getState().serialize(), sceneId: level ? level.sceneId : useEditorStore.getState().activeSceneId }),
    scripts: () => {
      for (const id of level?.tooLarge ?? []) say('error', `The script of "${id}" is too large to run.`);
      if (!playing().scripts().some(({ enabled }) => enabled)) return null;
      return {
        engine, createWorker: (fail) => createEditorWorker(log, fail), channels: editorChannels, game: playing(), dialogue, output: { ...output, ...level?.output, log },
        timeoutMessage: () => {
          const { allScripts, sceneGraph } = useEditorStore.getState();
          return scriptTimeoutMessage(level?.allScripts ?? allScripts, sceneGraph.nodes);
        },
        hasEnded: () => useEditorStore.getState().engineMode === 'edit',
      };
    },
    valueOfCollectible: (entityId) => {
      const allGameComponents = level?.components ?? useEditorStore.getState().allGameComponents;
      return valueOfCollectible(Object.hasOwn(allGameComponents, entityId) ? allGameComponents[entityId] : []);
    },
    levels: {
      find: findEditorLevel,
      enter: (next) => {
        level = next && openEditorLevel(next, send);
        level?.objectIds.forEach((id) => levelObjects.add(id));
        playSoundsOfLevel(level?.sounds ?? null, useEditorStore.getState().entityAudio);
        useEditorStore.setState({ playedLevel: next?.name ?? null });
        endLoading();
        if (next) loading = setTimeout(() => showLoading(`Loading ${next.name.slice(0, 60)}…`, { id: LOADING_LEVEL }), SAY_LOADING_AFTER_MS);
      },
      refused: (message) => showError(message),
      cover: async (name, change) => {
        const { duration, ...rest } = { ...DEFAULT_TRANSITION, ...useEditorStore.getState().defaultTransition, ...change };
        if (rest.type === 'instant') return;
        const whole = Math.min(duration, MAX_TRANSITION_MS);
        void useEditorStore.getState().startSceneTransition(name, { ...rest, duration: whole });
        // It covers the game completely in the middle.
        await new Promise((resolve) => { setTimeout(resolve, whole / 2); });
      },
    },
    restarting: announceRestart,
    begin: (again, score) => {
      level?.begin();
      endLoading();
      dismissToast(STOPPED_SCRIPTS);
      slowMessages.forEach(dismissToast);
      slowMessages.clear();
      // Play does this itself for the first start (`gameSlice.ts`, `transformEvents.ts`).
      if (!again) return rememberOpenScene();
      putCamerasBack();
      resetPlayTickBus();
      useEditorStore.getState().setHudElements([]);
      useEditorStore.getState().setGameWon(false);
      useEditorStore.getState().setGameScore(score);
      useDialogueStore.getState().resetRuntime();
    },
    won: () => useEditorStore.getState().setGameWon(true),
    frame: (frame, elapsedMs) => {
      checkOcclusion();
      // Fan the raw engine play-tick out to the record/replay bus (#9902).
      // This is the ONE place a per-frame engine snapshot exists on the main
      // thread; the input-trace recorder and the replay observer read it here
      // rather than each opening a second bridge to the engine. Publishing is
      // best-effort and defensively isolated inside the bus, so it can never
      // fault the play loop.
      publishPlayTick({
        entities: frame.entities as Record<string, { position: [number, number, number] }>,
        inputState: (frame.inputState ?? { pressed: {}, axes: {} }) as { pressed: Record<string, boolean>; axes: Record<string, number> },
        elapsedMs,
      });
    },
    report: (message) => say('warn', message),
    failed: ({ notice, log: message }) => {
      ended();
      say('error', message);
      showError(notice);
    },
    leave,
  };
}

/** Forget what the editor keeps for a running game. */
export function resetEditorSession(): void {
  putCamerasBack();
  resetPlayTickBus();
  useEditorStore.getState().setHudElements([]);
  useDialogueStore.getState().resetRuntime();
}
