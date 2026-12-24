import { useEffect, useRef, useCallback } from 'react';
import { useEditorStore, setPlayTickCallback } from '@/stores/editorStore';
import { MAX_DIALOGUE_WORK, setDialogueReporter, takeDialogueWork, useDialogueStore } from '@/stores/dialogueStore';
import {
  createFrameAllowance, MAX_COMMANDS_PER_FRAME, MAX_DIALOGUE_MESSAGES_PER_FRAME, MAX_DIALOGUE_STARTS_PER_FRAME,
  MAX_WAITING_TICKS_OF_WORK,
} from './scriptLimits';
import { isRecord, readWorkerMessage, type WorkerMessage } from './workerMessage';
import { connectDialogue, dialogueVariables, type DialogueConnection } from './dialogueBridge';
import { scriptTimeoutMessage } from './scriptTimeoutMessage';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { entitiesGoneSincePlay } from '@/lib/scenes/deletedEntities';
import { audioManager } from '@/lib/audio/audioManager';
import { extractWaveform } from '@/lib/audio/waveformExtractor';
import { AsyncChannelRouter } from '@/lib/scripting/asyncChannelRouter';
import {
  createPhysicsHandler,
  createAiHandler,
  createAssetHandler,
  createAudioHandler,
  createAnimationHandler,
  createLeaderboardHandler,
} from '@/lib/scripting/channels';
import type { AsyncRequest } from '@/lib/scripting/asyncTypes';
import { showError } from '@/lib/toast';
import { DeltaSerializer, type SceneSnapshot } from '@/lib/engine/deltaSerializer';
import { checkCommandPayload } from '@/lib/engine/commandPayloadGuard';
import { getGroundedStates, clearGroundedStates } from '@/lib/scripting/groundedRegistry';
import { resetRaycast2dQueue } from '@/lib/scripting/raycast2dRegistry';
import { collider2dHalfHeight } from '@/lib/scripting/collider2dExtent';
import { isScriptAllowedCommand } from '@/lib/scripting/scriptAllowlist';
import { handleLocalScriptCommand } from '@/lib/scripting/localScriptCommands';
import { publishPlayTick, resetPlayTickBus } from '@/lib/playtest/playTickBus';
import { getScriptIsolationMode, resolveScriptTransport } from '@/lib/scripting/sandboxConfig';
import {
  createSandboxedScriptHost,
  loadSandboxWorkerSource,
  SCRIPT_SANDBOX_RUNTIME_FAILED_MESSAGE,
  SCRIPT_SANDBOX_START_FAILED_MESSAGE,
  SCRIPT_SANDBOX_UNAVAILABLE_MESSAGE,
  SCRIPT_SANDBOX_UNSUPPORTED_MESSAGE,
  type ScriptWorkerLike,
} from '@/lib/scripting/sandboxOrigin';

/**
 * The Y scale the engine reported for one entity this tick, or 1.
 *
 * `1`, not `0`: rapier multiplies the collider by this, so an absent or
 * unreadable value must leave the collider at its authored size. A `0` would
 * claim every collider is flat and put every ground ray at the entity's centre.
 */
function tickScaleY(entities: unknown, entityId: string): number {
  if (typeof entities !== 'object' || entities === null) return 1;
  if (!Object.hasOwn(entities, entityId)) return 1;
  const entry = (entities as Record<string, unknown>)[entityId];
  if (typeof entry !== 'object' || entry === null) return 1;
  const scale = (entry as { scale?: unknown }).scale;
  if (!Array.isArray(scale) || typeof scale[1] !== 'number' || !Number.isFinite(scale[1])) {
    return 1;
  }
  return scale[1];
}

/**
 * How long a play session waits for the worker to answer a tick before calling
 * it a possible infinite loop. Exported so the sandbox's own boot timeout
 * (`SANDBOX_BOOT_TIMEOUT_MS`, which must be shorter) is tested against it.
 */
export const WATCHDOG_TIMEOUT_MS = 5000;

/**
 * How many sandbox `runtime` failure details one Play session writes to the
 * devtools before a single "suppressed" line. See `reportSandboxRuntimeFailure`.
 */
export const SANDBOX_RUNTIME_ERROR_CONSOLE_LIMIT = 5;
/** The length of a frame whose real length is not known. */
const FRAME_SECONDS = 1 / 60;
const OCCLUSION_RAYCAST_INTERVAL_MS = 250; // Check occlusion 4x per second

// Module-level collision callback (replaces window.__scriptCollisionCallback)
let _scriptCollisionCallback: ((event: { entityA: string; entityB: string; started: boolean }) => void) | null = null;

export function getScriptCollisionCallback() {
  return _scriptCollisionCallback;
}

/** A game event forwarded from the engine to the script worker (e.g. `game_win`). */
export interface ScriptGameEvent {
  eventName: string;
  sourceEntityId: string | null;
  targetEntityId: string | null;
}

// Module-level game-event callback, mirroring the collision-callback bridge. Set
// while in Play mode; consumed by the engine GAME_EVENT handler in gameEvents.ts.
let _scriptGameEventCallback: ((event: ScriptGameEvent) => void) | null = null;

export function getScriptGameEventCallback() {
  return _scriptGameEventCallback;
}

interface ScriptRunnerOptions {
  wasmModule: {
    handle_command?: (command: string, payload: unknown) => unknown;
  } | null;
}

export function useScriptRunner({ wasmModule }: ScriptRunnerOptions) {
  const engineMode = useEditorStore((s) => s.engineMode);
  const workerRef = useRef<ScriptWorkerLike | null>(null);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addScriptLog = useEditorStore((s) => s.addScriptLog);
  const elapsedRef = useRef(0);
  /** When the last tick came, or `null` when the game has been paused since. */
  const lastTickRef = useRef<number | null>(null);
  const lastOcclusionCheckRef = useRef(0);
  const collisionEventCallbackRef = useRef<((event: { entityA: string; entityB: string; started: boolean }) => void) | null>(null);
  const gameEventCallbackRef = useRef<((event: ScriptGameEvent) => void) | null>(null);
  const routerRef = useRef<AsyncChannelRouter | null>(null);
  const dialogueConnectionRef = useRef<DialogueConnection | null>(null);
  const entityDeltaRef = useRef<DeltaSerializer | null>(null);
  const entityInfoDeltaRef = useRef<DeltaSerializer | null>(null);
  // Command names already reported as refused this play session. `dispatchCommand`
  // runs inside the per-frame command drain, so a bad call in `onUpdate` would
  // otherwise log at 60Hz and bury every other line in the script console.
  const reportedFailuresRef = useRef<Set<string>>(new Set());
  // Sandbox `runtime` failures seen this play session. A script can throw
  // uncaught errors for as long as Play runs (`setInterval(() => { throw … }, 0)`),
  // and the host relays every one, so reporting them 1:1 is an unbounded console
  // and store-update loop. Reset with `reportedFailuresRef`, at session start.
  const sandboxRuntimeFailuresRef = useRef(0);

  /**
   * Surface an engine refusal instead of swallowing it.
   *
   * `handle_command` answers `{ success: false, error }` for a name
   * `route_domain` does not know, and for four years nothing read that: a script
   * calling a command the engine never had produced no error, no exception and
   * no log, so PF-1180's sixteen phantom names went unnoticed until someone
   * diffed the two lists by hand. Reporting is deliberately NON-THROWING — one
   * bad call must not end the play session — and deduped by command NAME, so a
   * per-frame mistake logs once.
   */
  const reportDispatchFailure = useCallback((command: string, result: unknown) => {
    if (result === null || typeof result !== 'object') return;
    const response = result as { success?: unknown; error?: unknown };
    if (response.success !== false) return;
    if (reportedFailuresRef.current.has(command)) return;
    reportedFailuresRef.current.add(command);

    const reason = typeof response.error === 'string' ? response.error : 'unknown error';
    const message = `Engine refused command '${command}': ${reason}`;
    console.error(`[ScriptRunner] ${message}`);
    addScriptLog({
      // '*' — the panel-wide channel, NOT a stand-in entity name.
      // `ScriptEditorPanel` renders `l.entityId === primaryId || l.entityId === '*'`,
      // so 'engine' matched nothing and this error has never been shown to
      // anyone. The wildcard branch had no producer at all until now.
      entityId: '*',
      level: 'error',
      message,
      timestamp: Date.now(),
    });
  }, [addScriptLog]);

  /** Tell the author, once per session, that scripts went over a limit. */
  const reportLimit = useCallback((limit: string, message: string) => {
    if (reportedFailuresRef.current.has(`limit:${limit}`)) return;
    reportedFailuresRef.current.add(`limit:${limit}`);
    addScriptLog({ entityId: '*', level: 'error', message, timestamp: Date.now() });
  }, [addScriptLog]);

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
  const reportSandboxRuntimeFailure = useCallback((detail: string) => {
    const seen = ++sandboxRuntimeFailuresRef.current;
    if (seen <= SANDBOX_RUNTIME_ERROR_CONSOLE_LIMIT) {
      console.error(`[ScriptRunner] Script sandbox runtime failure: ${detail}`);
    } else if (seen === SANDBOX_RUNTIME_ERROR_CONSOLE_LIMIT + 1) {
      console.error('[ScriptRunner] Further script sandbox runtime failures this Play session are suppressed.');
    }
    if (seen === 1) {
      addScriptLog({ entityId: '*', level: 'error', message: SCRIPT_SANDBOX_RUNTIME_FAILED_MESSAGE, timestamp: Date.now() });
    }
  }, [addScriptLog]);

  /**
   * End the current Play session's script side: release the worker/host and
   * reset everything the session armed. Idempotent — a second call finds no
   * worker and only re-resets already-empty state.
   *
   * Every path that stops Play from INSIDE the session (the watchdog, a sandbox
   * boot failure) must call this before `stop()`, not leave it to
   * the edit-mode branch of the effect below. That branch is guarded on
   * `workerRef.current`, and the play-mode branch on `!workerRef.current`: a
   * ref left pointing at a dead host makes the next Play start nothing, and a
   * ref nulled without the rest of this skips the rest of the teardown.
   */
  const endPlaySession = useCallback(() => {
    setPlayTickCallback(null);
    collisionEventCallbackRef.current = null;
    gameEventCallbackRef.current = null;
    if (watchdogRef.current) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    // Reset delta serializers
    if (entityDeltaRef.current) {
      entityDeltaRef.current.reset();
      entityDeltaRef.current = null;
    }
    if (entityInfoDeltaRef.current) {
      entityInfoDeltaRef.current.reset();
      entityInfoDeltaRef.current = null;
    }
    // Reset async channel router
    if (routerRef.current) {
      routerRef.current.reset();
      routerRef.current = null;
    }
    clearGroundedStates();
    resetPlayTickBus();
    // Any 2D raycast still awaiting an engine answer will never get one:
    // the worker is being terminated. Dropping the slots rejects those
    // promises now instead of leaving a restarted session inheriting the
    // previous one's queue alignment (#9271).
    resetRaycast2dQueue();
    dialogueConnectionRef.current?.stop();
    dialogueConnectionRef.current = null;
    // Nulled BEFORE the worker is touched, so nothing below can leave it stale.
    const worker = workerRef.current;
    workerRef.current = null;
    if (worker) {
      worker.postMessage({ type: 'stop' });
      worker.terminate();
    }
    useEditorStore.getState().setHudElements([]);
    useUIBuilderStore.getState().resetRuntimeScreens();
    useDialogueStore.getState().resetRuntime();
  }, []);

  const dispatchCommand = useCallback(
    (command: string, payload: unknown): unknown => {
      // The one dispatch path that carries genuinely untrusted structure: a
      // user script running in the worker builds this payload, and
      // `structuredClone` happily posts a value far deeper than
      // `serde_wasm_bindgen` can walk to build what the Rust guard checks. That
      // walk happens before any engine code runs, and on wasm32 overflowing it
      // is an unrecoverable trap — the engine instance dies mid-game.
      const tooBig = checkCommandPayload(command, payload);
      if (tooBig) {
        console.error(`[ScriptRunner] Refused command '${command}': ${tooBig}`);
        return { success: false, error: tooBig };
      }
      if (wasmModule?.handle_command) {
        try {
          const result = wasmModule.handle_command(command, payload);
          reportDispatchFailure(command, result);
          return result;
        } catch (error) {
          console.error(`[ScriptRunner] Command error '${command}':`, error);
        }
      }
      return undefined;
    },
    [wasmModule, reportDispatchFailure]
  );

  // A dialogue that had to be stopped says why in the script console.
  useEffect(() => {
    setDialogueReporter((message) => addScriptLog({ entityId: '*', level: 'error', message, timestamp: Date.now() }));
    return () => setDialogueReporter(null);
  }, [addScriptLog]);

  // Sandboxed transport only: fetch the bundled worker text now, not at Play.
  // The 5 s watchdog starts on the first tick, and a cold chunk load of ~150 KB
  // must not be what spends it. A failure here is retried (and reported) when
  // Play actually starts.
  useEffect(() => {
    if (resolveScriptTransport(getScriptIsolationMode()).transport !== 'sandboxed-origin') return;
    loadSandboxWorkerSource().catch(() => undefined);
  }, []);

  // Start worker when entering Play mode
  useEffect(() => {
    if (engineMode === 'play' && !workerRef.current && wasmModule) {
      // Fresh session, fresh dedupe: a name refused during the last run must be
      // reported again if the author hits Play without having fixed it.
      reportedFailuresRef.current.clear();
      sandboxRuntimeFailuresRef.current = 0;
      // A message from the last session can arrive after it was reset at Stop.
      useUIBuilderStore.getState().resetRuntimeScreens();
      // Transport only (#8700). Both branches run the same scriptWorker.ts and
      // receive/emit the same messages; everything below this line is shared.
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
                // session. It is torn down HERE, not left to the edit-mode
                // branch: until that ran, `workerRef` held this dead host, and
                // a play-mode effect run in between saw a worker "running" and
                // started nothing (Sentry review on #10256).
                endPlaySession();
                addScriptLog({ entityId: '*', level: 'error', message: creatorMessage, timestamp: Date.now() });
                showError(creatorMessage);
                useEditorStore.getState().stop();
              },
            })
          : new Worker(
              new URL('./scriptWorker.ts', import.meta.url),
              { type: 'module' }
            );
      if (notice) {
        if (noticeDetail) console.warn(`[ScriptRunner] ${noticeDetail}`);
        addScriptLog({ entityId: '*', level: 'warn', message: notice, timestamp: Date.now() });
      }

      // Initialize async channel router
      const router = new AsyncChannelRouter();
      router.setPlayMode(true);

      // Register channel handlers with their dependencies
      const fetchJson = async (url: string, init?: RequestInit) => {
        const resp = await fetch(url, init);
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}: ${resp.statusText}`);
        }
        return resp.json();
      };

      router.register('physics', createPhysicsHandler({ dispatchCommand }));
      router.register('animation', createAnimationHandler({ dispatchCommand }));
      router.register('audio', createAudioHandler({
        detectLoopPoints: (assetId: string) => Promise.resolve(audioManager.detectLoopPoints(assetId)),
        getWaveform: (assetId: string) => {
          const buffer = audioManager.getBuffer(assetId);
          if (!buffer) return Promise.resolve(null);
          return Promise.resolve(extractWaveform(buffer));
        },
      }));
      router.register('ai', createAiHandler({ fetchJson }));
      router.register('asset', createAssetHandler({ fetchJson }));
      // Multiplayer channel — stub handler until networking backend exists.
      // Throws so script catch blocks work correctly; the error message is
      // forwarded to the worker as { success: false, error: "..." }.
      router.register('multiplayer', async () => {
        throw new Error('Multiplayer is not yet available. This feature will be enabled in a future update.');
      });
      // Leaderboard channel. The editor's test-play session carries no
      // published-game identity — the editor store holds no clerk id or slug —
      // and must never submit test scores to a real published board, so both
      // are null here and the handler rejects with a clear reason. A published
      // play host that runs the worker would supply the real userId/slug.
      router.register('leaderboard', createLeaderboardHandler({ fetchJson, userId: null, slug: null }));

      routerRef.current = router;

      const setHudElements = useEditorStore.getState().setHudElements;

      const allowances = {
        commands: createFrameAllowance(MAX_COMMANDS_PER_FRAME),
        dialogue: createFrameAllowance(MAX_DIALOGUE_MESSAGES_PER_FRAME),
        dialogueStarts: createFrameAllowance(MAX_DIALOGUE_STARTS_PER_FRAME),
        /** What scripts make dialogue do. All their calls in a frame share one walk's worth. */
        dialogueWork: createFrameAllowance(MAX_DIALOGUE_WORK, MAX_WAITING_TICKS_OF_WORK),
      };
      /** Whether one more message about dialogue is allowed. A refusal is reported once per session. */
      const allowDialogue = (type: string): boolean => {
        // Ending a dialogue is how a script stops the work, so that is never too much.
        if (allowances.dialogue.take(1) === 1
          && (type === 'dialogue_end' || allowances.dialogueWork.left() > 0)
          && (type !== 'dialogue_start' || allowances.dialogueStarts.take(1) === 1)) return true;
        reportLimit('dialogue', 'Scripts used forge.dialogue too often in one frame. Extra calls were ignored.');
        return false;
      };

      worker.onmessage = async (e) => {
        // Sent before Stop, arrived after it.
        if (workerRef.current !== worker) return;
        // Clear watchdog on any response — worker is alive
        if (watchdogRef.current) {
          clearTimeout(watchdogRef.current);
          watchdogRef.current = null;
        }
        const msg = readWorkerMessage(e.data);
        if (msg === null) {
          const type = isRecord(e.data) && typeof e.data.type === 'string' ? ` ("${e.data.type.slice(0, 40)}")` : '';
          reportLimit('message', `A script sent something the editor could not read${type}. It was ignored.`);
          return;
        }
        // The game has ended, but a message sent before that can still arrive. Its
        // commands would change the authored scene (#10579). Logs still count.
        if (useEditorStore.getState().engineMode === 'edit' && msg.type !== 'log' && msg.type !== 'error') return;
        // What was done before was not asked for by this script message.
        takeDialogueWork();
        try {
          const handled = handleMessage(msg);
          allowances.dialogueWork.take(takeDialogueWork());
          await handled;
        } catch (error) {
          console.error(`[ScriptRunner] Failed to handle '${msg.type}' from the script worker:`, error);
          reportLimit(`failed:${msg.type}`, `Something a script asked for failed (${msg.type}).`);
        }
      };

      const handleMessage = async (msg: WorkerMessage) => {
        if (msg.type.startsWith('dialogue_') && !allowDialogue(msg.type)) {
          if (msg.type === 'dialogue_set_variable') dialogueConnectionRef.current?.scriptRefused(msg);
          return;
        }
        switch (msg.type) {
          case 'commands': {
            // The worker has the same limit, but a script may have got past the worker.
            const allowed = allowances.commands.take(msg.commands.length);
            if (allowed < msg.commands.length) {
              reportLimit('commands', 'Scripts sent too many commands in one frame. Extra commands were dropped.');
            }
            for (const cmd of msg.commands.slice(0, allowed)) {
              if (!isRecord(cmd) || typeof cmd.cmd !== 'string') continue;
              const { cmd: cmdName, ...payload } = cmd;
              try {
                if (handleLocalScriptCommand(cmdName, payload, () => useEditorStore.getState())) continue;
              } catch (error) {
                // One bad command must not take the rest of the frame with it.
                reportDispatchFailure(cmdName, { success: false, error: error instanceof Error ? error.message : 'it failed' });
                continue;
              }
              if (!isScriptAllowedCommand(cmdName)) {
                // THE AUTHOR HAS TO SEE THIS. A `console.warn` alone puts the
                // only signal in the browser devtools rather than the in-editor
                // script console the author is watching, so a call that did
                // nothing also said nothing — the exact no-error-no-effect pair
                // #9284 exists to remove. Removing a phantom `forge.*` method
                // stops it being reachable; this is what happens if anything
                // ever emits an unarmed name again.
                console.warn(`[ScriptRunner] Blocked unauthorized command: ${cmdName}`);
                addScriptLog({
                  // '*', because the `commands` message is a per-FRAME flush of
                  // every script's queue and carries no entityId — so this read
                  // 'unknown' every time and the panel dropped it. A blocked
                  // command that says nothing is the no-error-no-effect pair
                  // this PR exists to remove, reintroduced one layer up.
                  entityId: '*',
                  level: 'error',
                  message: `Blocked command "${cmdName}" — not in the script allowlist. If a forge.* method sent this, that method has no engine implementation.`,
                  timestamp: Date.now(),
                });
                continue;
              }
              dispatchCommand(cmdName, payload);
            }
            break;
          }
          case 'log':
            addScriptLog({
              entityId: msg.entityId,
              level: msg.level,
              message: msg.message,
              timestamp: Date.now(),
            });
            break;
          case 'error':
            addScriptLog({
              entityId: msg.entityId,
              level: 'error',
              message: `[line ${msg.line}] ${msg.message}`,
              timestamp: Date.now(),
            });
            break;
          case 'script_timeout':
            // The worker has stopped this script; without this the author is never told.
            addScriptLog({
              entityId: msg.entityId,
              level: 'error',
              message: `Script stopped in ${msg.hookName}: ${msg.message}`,
              timestamp: Date.now(),
            });
            break;
          case 'ui':
            setHudElements(msg.elements);
            break;
          case 'ui_screen': {
            try {
              const uiStore = (await import('@/stores/uiBuilderStore')).useUIBuilderStore;
              uiStore.getState().handleRuntimeScreenAction(msg.action, msg.target, useEditorStore.getState().activeSceneId);
            } catch {
              // uiBuilderStore not available yet
            }
            break;
          }
          case 'ui_widget': {
            try {
              const uiStore = (await import('@/stores/uiBuilderStore')).useUIBuilderStore;
              uiStore.getState().handleRuntimeWidgetAction(msg, useEditorStore.getState().activeSceneId);
            } catch {
              // uiBuilderStore not available yet
            }
            break;
          }
          case 'camera_set_mode': {
            const { mode } = msg;
            const store = useEditorStore.getState();
            const primaryId = store.activeGameCameraId ?? store.primaryId;
            if (primaryId) {
              const existing = store.allGameCameras[primaryId] || { mode: 'thirdPersonFollow', targetEntity: null };
              store.setGameCamera(primaryId, { ...existing, mode });
            }
            break;
          }
          case 'camera_set_target': {
            const { entityId: targetEntityId } = msg;
            const store = useEditorStore.getState();
            const primaryId = store.activeGameCameraId ?? store.primaryId;
            if (primaryId) {
              const existing = store.allGameCameras[primaryId] || { mode: 'thirdPersonFollow', targetEntity: null };
              store.setGameCamera(primaryId, { ...existing, targetEntity: targetEntityId });
            }
            break;
          }
          case 'camera_shake': {
            const { intensity, duration } = msg;
            const store = useEditorStore.getState();
            const cameraId = store.activeGameCameraId;
            if (cameraId) {
              store.cameraShake(cameraId, intensity, duration);
            }
            break;
          }
          case 'camera_set_property': {
            const { property, value } = msg;
            const store = useEditorStore.getState();
            const primaryId = store.activeGameCameraId ?? store.primaryId;
            if (primaryId) {
              const existing = store.allGameCameras[primaryId] || { mode: 'thirdPersonFollow', targetEntity: null };
              store.setGameCamera(primaryId, { ...existing, [property]: value });
            }
            break;
          }
          case 'scene_load': {
            const { sceneName, transition } = msg;
            void useEditorStore.getState().startSceneTransition(sceneName, transition);
            break;
          }
          case 'scene_restart': {
            const store = useEditorStore.getState();
            const currentSceneName = store.scenes.find(s => s.id === store.activeSceneId)?.name;
            if (currentSceneName) {
              void store.startSceneTransition(currentSceneName, { type: 'instant' });
            }
            break;
          }
          case 'dialogue_start': {
            useDialogueStore.getState().startDialogue(msg.treeId);
            break;
          }
          case 'dialogue_end': {
            useDialogueStore.getState().endDialogue();
            break;
          }
          case 'dialogue_advance': {
            useDialogueStore.getState().advanceDialogue();
            break;
          }
          case 'dialogue_skip': {
            useDialogueStore.getState().skipTypewriter();
            break;
          }
          case 'dialogue_set_variable': {
            // The running game's value, never the authored one, which is saved with the
            // scene. The store ignores an id that names no tree, `__proto__` included.
            if (useDialogueStore.getState().setRuntimeVariable(msg.treeId, msg.key, msg.value)) dialogueConnectionRef.current?.scriptSet(msg);
            else dialogueConnectionRef.current?.scriptRefused(msg);
            break;
          }
          case 'game_win': {
            // Script-initiated win (forge.game.win()). Set the win state once and
            // broadcast back to the worker so every script's onWin handler fires.
            const gStore = useEditorStore.getState();
            if (!gStore.gameWon) {
              gStore.setGameWon(true);
              workerRef.current?.postMessage({
                type: 'GAME_EVENT',
                eventName: 'game_win',
                sourceEntityId: null,
                targetEntityId: null,
              });
            }
            break;
          }
          case 'game_set_score': {
            useEditorStore.getState().setGameScore(msg.score);
            break;
          }
          case 'async_request': {
            // Route async request through the channel router
            if (routerRef.current) {
              // The router looks the channel up, and answers for one it does not know.
              void routerRef.current.handleRequest({ ...msg, channel: msg.channel as AsyncRequest['channel'] });
            }
            break;
          }
          case 'init_done':
            // The worker finished `init`. It exists for the sandboxed frame,
            // which reads the worker's first message as "the scripts started"
            // (see scriptWorker.ts). Nothing to do here beyond the watchdog
            // clear above: it is not a command, a log, or an error.
            break;
          case 'tick_done':
            // The worker finished a tick. It is needed for the watchdog clear
            // above, because a script that never calls forge.* posts nothing else
            // and Play stopped after 5 s (#10286), and for the limits.
            for (const allowance of Object.values(allowances)) allowance.tickDone();
            break;
        }
      };

      // Gather scripts
      const store = useEditorStore.getState();
      const scripts: { entityId: string; source: string; enabled: boolean }[] = [];
      // Deleted in the frame that started Play. The graph without them is already here.
      const gone = new Set(entitiesGoneSincePlay(store.sceneGraph));

      if (store.primaryScript && store.primaryId && !gone.has(store.primaryId)) {
        scripts.push({
          entityId: store.primaryId,
          source: store.primaryScript.source,
          enabled: store.primaryScript.enabled,
        });
      }

      for (const [eid, script] of Object.entries(store.allScripts)) {
        if (!gone.has(eid) && !scripts.find(s => s.entityId === eid)) {
          scripts.push({ entityId: eid, source: script.source, enabled: script.enabled });
        }
      }

      // Build initial entityInfos from scene graph
      const entityInfos: Record<
        string,
        { name: string; type: string; colliderRadius: number; collider2dHalfHeight: number }
      > = {};
      for (const [eid, node] of Object.entries(store.sceneGraph.nodes)) {
        // `collider2dHalfHeight` is REAL, unlike `colliderRadius` beside it,
        // which has always been the literal 0.5 for every entity in the scene.
        // `forge.physics2d.isGrounded` casts from the entity's feet, and its
        // feet are wherever its collider ends — so a constant here would put
        // the ray origin inside the collider of anything taller than 1 unit and
        // above the collider of anything shorter.
        entityInfos[eid] = {
          name: node.name,
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a component name not found is unset; falls back to 'unknown'
          type: node.components.find(c => c.startsWith('EntityType')) || 'unknown',
          colliderRadius: 0.5,
          // 0 UNTIL THE ENGINE REPORTS A TRANSFORM, and deliberately not a
          // guess. Rapier scales every collider by the entity's transform
          // scale, `SceneNode` carries no transform, and the store keeps no
          // per-entity transform map — so the half-height is genuinely unknown
          // here. The per-tick enrichment below computes it from the scale the
          // engine reports and overwrites this on the first frame; a ground
          // check before then casts from the entity's origin, which is the
          // behaviour that predates all of this rather than a new wrong answer.
          collider2dHalfHeight: 0,
        };
      }

      // Build synced 2D state for the worker
      const tilemapStates: Record<string, { tileSize: [number, number]; mapSize: [number, number]; layers: { tiles: (number | null)[] }[]; origin: string }> = {};
      for (const [eid, tm] of Object.entries(store.tilemaps)) {
        tilemapStates[eid] = {
          tileSize: tm.tileSize,
          mapSize: tm.mapSize,
          layers: tm.layers.map(l => ({ tiles: l.tiles })),
          origin: tm.origin,
        };
      }

      const skeletonStates: Record<string, { bones: { name: string; parentBone: string | null; localPosition: [number, number]; localRotation: number; localScale: [number, number]; length: number }[]; activeSkin: string }> = {};
      for (const [eid, sk] of Object.entries(store.skeletons2d)) {
        skeletonStates[eid] = {
          bones: sk.bones.map(b => ({
            name: b.name,
            parentBone: b.parentBone,
            localPosition: b.localPosition,
            localRotation: b.localRotation,
            localScale: b.localScale,
            length: b.length,
          })),
          activeSkin: sk.activeSkin,
        };
      }

      worker.postMessage({
        type: 'init',
        scripts,
        entities: {},
        entityInfos,
        inputState: { pressed: {}, justPressed: {}, justReleased: {}, axes: {} },
        tilemapStates,
        skeletonStates,
        physics2dVelocities: {},
        // Whatever the engine has already reported. `play` enters the engine on
        // the rAF loop and this is a React effect, so a character standing on
        // the floor at play start has usually already emitted its one and only
        // (id, true) by now — and the engine emits CHANGES, so clearing here
        // would lose it until the character next left the ground and returned.
        // The stale-previous-session case this used to guard is closed by the
        // stop and unmount clears below (PF-1214, review finding #8).
        groundedStates: getGroundedStates(),
        // Localization: bundles + source/preview locale drive forge.i18n in the
        // worker. previewLocale mirrors the editor's own text-preview locale.
        locales: store.locales,
        sourceLocale: store.sourceLocale,
        previewLocale: store.previewLocale,
        dialogueVariables: dialogueVariables(),
      });
      dialogueConnectionRef.current = connectDialogue((message) => worker.postMessage(message));

      // Send scene info to worker
      const sceneNames = store.scenes.map(s => s.name);
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank active scene name is unset; falls back to 'Main'
      const activeScene = store.scenes.find(s => s.id === store.activeSceneId)?.name || 'Main';
      worker.postMessage({
        type: 'scene_info',
        currentScene: activeScene,
        allSceneNames: sceneNames,
      });

      // Set up play tick callback for forwarding engine ticks to worker
      elapsedRef.current = 0;
      lastTickRef.current = performance.now();

      // Initialize delta serializers for play-tick optimization
      // Keyframe every 60 frames (~1s at 60fps) for safety against drift
      entityDeltaRef.current = new DeltaSerializer(60);
      entityInfoDeltaRef.current = new DeltaSerializer(300); // entityInfos change rarely

      setPlayTickCallback((data: unknown) => {
        const now = performance.now();
        // The first frame after a pause. The pause itself is not time in the game.
        const dt = lastTickRef.current === null ? FRAME_SECONDS : (now - lastTickRef.current) / 1000;
        lastTickRef.current = now;
        elapsedRef.current += dt;

        const tickData = data as {
          entities: Record<string, unknown>;
          entityInfos: Record<string, unknown>;
          inputState: unknown;
        };

        // Fan the raw engine play-tick out to the record/replay bus (#9902).
        // This is the ONE place a per-frame engine snapshot exists on the main
        // thread; the input-trace recorder and the replay observer read it here
        // rather than each opening a second bridge to the engine. Publishing is
        // best-effort and defensively isolated inside the bus, so it can never
        // fault the play loop.
        publishPlayTick({
          entities: tickData.entities as Record<
            string,
            { position: [number, number, number] }
          >,
          inputState: (tickData.inputState ?? {
            pressed: {},
            axes: {},
          }) as {
            pressed: Record<string, boolean>;
            axes: Record<string, number>;
          },
          elapsedMs: elapsedRef.current * 1000,
        });

        // Start watchdog — if Worker doesn't respond in 5s, terminate it
        watchdogRef.current ??= setTimeout(() => {
          console.error('[ScriptRunner] Worker timeout — possible infinite loop. Terminating.');
          const { allScripts, sceneGraph } = useEditorStore.getState();
          const timeoutMessage = scriptTimeoutMessage(allScripts, sceneGraph.nodes);
          showError(timeoutMessage);
          addScriptLog({
            // '*' for the same reason as above: '' matched no entity, so the
            // one message explaining why Play stopped was never displayed.
            entityId: '*',
            level: 'error',
            message: timeoutMessage,
            timestamp: Date.now(),
          });
          // The whole teardown, not just the worker: nulling `workerRef` makes
          // the edit-mode branch below skip everything else it would reset.
          watchdogRef.current = null;
          endPlaySession();
          // The engine must stop too: a save while it still plays stores the
          // scene from before Play. Its answer sets the mode.
          useEditorStore.getState().stop();
        }, WATCHDOG_TIMEOUT_MS);

        // Gather 2D state for the worker (tilemap data can change during play via setTile)
        const currentStore = useEditorStore.getState();
        const tickTilemapStates: Record<string, { tileSize: [number, number]; mapSize: [number, number]; layers: { tiles: (number | null)[] }[]; origin: string }> = {};
        for (const [eid, tm] of Object.entries(currentStore.tilemaps)) {
          tickTilemapStates[eid] = {
            tileSize: tm.tileSize,
            mapSize: tm.mapSize,
            layers: tm.layers.map(l => ({ tiles: l.tiles })),
            origin: tm.origin,
          };
        }

        // Flush any pending async responses into the tick message
        const asyncResponses = routerRef.current?.flush();

        // Delta-encode entities and entityInfos to reduce per-frame serialization cost.
        // Instead of sending the full scene every frame, only changed components are sent.
        // The worker receives deltas and reconstructs full state locally.
        const entitiesSnapshot = tickData.entities as SceneSnapshot;
        // THE ENGINE'S entityInfos DO NOT CARRY THE 2D COLLIDER EXTENT, and the
        // worker REPLACES its map with what arrives here. So the half-height
        // seeded at play start would be erased on the very first tick, and
        // `isGrounded` would quietly go back to casting from the entity's
        // centre — the defect this is here to fix, undone one frame in. The
        // extent is re-derived from the store per tick so a collider resized
        // mid-play is reflected too; it is a lookup and an arithmetic op per
        // entity, on a map that changes rarely enough to warrant a 300-frame
        // delta window.
        const liveStore = useEditorStore.getState();
        const engineInfos = tickData.entityInfos as Record<string, Record<string, unknown>>;
        const entityInfosSnapshot = Object.fromEntries(
          Object.entries(engineInfos ?? {}).map(([eid, info]) => [
            eid,
            {
              ...info,
              collider2dHalfHeight: Object.hasOwn(liveStore.physics2d, eid)
                ? collider2dHalfHeight(
                    liveStore.physics2d[eid],
                    // The scale the ENGINE just reported, not the store's: an
                    // entity scaled by a script mid-play has moved on from what
                    // the scene graph says, and rapier scales the collider by
                    // whatever the transform currently holds. Defaulting to 1
                    // when the engine reports no scale keeps the collider at
                    // its authored size rather than collapsing it to nothing.
                    tickScaleY(tickData.entities, eid),
                  )
                : 0,
            },
          ]),
        ) as SceneSnapshot;

        const entitiesDelta = entityDeltaRef.current
          ? entityDeltaRef.current.computeDelta(entitiesSnapshot)
          : null;
        const entityInfosDelta = entityInfoDeltaRef.current
          ? entityInfoDeltaRef.current.computeDelta(entityInfosSnapshot)
          : null;

        for (const allowance of Object.values(allowances)) allowance.tick();
        // Paid for out of what the scripts may cause in this frame.
        takeDialogueWork();
        dialogueConnectionRef.current?.sendVariables();
        allowances.dialogueWork.take(takeDialogueWork());
        worker.postMessage({
          type: 'tick',
          dt,
          elapsed: elapsedRef.current,
          // Send deltas when available, fall back to full state
          entities: entitiesDelta ? undefined : tickData.entities,
          entitiesDelta: entitiesDelta ?? undefined,
          // The ENRICHED map on the fallback path too — `tickData.entityInfos`
          // is the engine's, without the extent the delta above was computed
          // against, so sending it would desynchronise the two paths.
          entityInfos: entityInfosDelta ? undefined : entityInfosSnapshot,
          entityInfosDelta: entityInfosDelta ?? undefined,
          inputState: tickData.inputState,
          audioPlayingStates: audioManager.getPlayingStates(),
          tilemapStates: tickTilemapStates,
          // Kinematic ground contact, accumulated from CHARACTER_GROUNDED_CHANGED.
          // Small by construction: one entry per character, not per entity.
          groundedStates: getGroundedStates(),
          asyncResponses,
        });

        // Dispatch audio occlusion raycasts (throttled)
        const tickNow = performance.now();
        if (tickNow - lastOcclusionCheckRef.current >= OCCLUSION_RAYCAST_INTERVAL_MS) {
          lastOcclusionCheckRef.current = tickNow;
          const occludables = audioManager.getOccludableEntities();
          const listenerPos = audioManager.getListenerPosition();
          if (listenerPos && occludables.length > 0 && wasmModule?.handle_command) {
            for (const eid of occludables) {
              const srcPos = audioManager.getSourcePosition(eid);
              if (!srcPos) continue;
              // Raycast from listener toward source
              const dx = srcPos[0] - listenerPos[0];
              const dy = srcPos[1] - listenerPos[1];
              const dz = srcPos[2] - listenerPos[2];
              const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
              if (dist < 0.01) continue; // Too close, skip
              try {
                wasmModule.handle_command('raycast_query', {
                  requestId: `audio_occlusion:${eid}:${dist}`,
                  origin: listenerPos,
                  direction: [dx / dist, dy / dist, dz / dist],
                  maxDistance: dist,
                });
              } catch {
                // Ignore raycast dispatch errors
              }
            }
          }
        }
      });

      // Set up collision event callback
      collisionEventCallbackRef.current = (event: { entityA: string; entityB: string; started: boolean }) => {
        worker.postMessage({
          type: 'COLLISION_EVENT',
          entityA: event.entityA,
          entityB: event.entityB,
          started: event.started,
        });
      };

      // Set up game event callback (engine win/score events → script worker)
      gameEventCallbackRef.current = (event: ScriptGameEvent) => {
        worker.postMessage({
          type: 'GAME_EVENT',
          eventName: event.eventName,
          sourceEntityId: event.sourceEntityId,
          targetEntityId: event.targetEntityId,
        });
      };

      workerRef.current = worker;
    }

    if (engineMode === 'paused') lastTickRef.current = null;

    // Stop worker when leaving Play mode
    if (engineMode === 'edit' && workerRef.current) {
      endPlaySession();
    }
  }, [engineMode, wasmModule, dispatchCommand, addScriptLog, reportSandboxRuntimeFailure, reportLimit, reportDispatchFailure, endPlaySession]);

  // Export collision callback via module-level variable (not window global).
  // It stays through a pause: the engine's last step before one is reported after it.
  useEffect(() => {
    if (engineMode !== 'edit' && collisionEventCallbackRef.current) {
      _scriptCollisionCallback = collisionEventCallbackRef.current;
    } else {
      _scriptCollisionCallback = null;
    }
  }, [engineMode]);

  // Export game-event callback via module-level variable (mirrors collision bridge)
  useEffect(() => {
    if (engineMode !== 'edit' && gameEventCallbackRef.current) {
      _scriptGameEventCallback = gameEventCallbackRef.current;
    } else {
      _scriptGameEventCallback = null;
    }
  }, [engineMode]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (workerRef.current) {
        setPlayTickCallback(null);
        workerRef.current.postMessage({ type: 'stop' });
        workerRef.current.terminate();
        workerRef.current = null;
      }
      dialogueConnectionRef.current?.stop();
      dialogueConnectionRef.current = null;
      useDialogueStore.getState().resetRuntime();
      clearGroundedStates();
      resetPlayTickBus();
      // Any 2D raycast still awaiting an engine answer will never get one:
      // the worker is being terminated. Dropping the slots rejects those
      // promises now instead of leaving a restarted session inheriting the
      // previous one's queue alignment (#9271).
      resetRaycast2dQueue();
      // Reset async channel router to abort in-flight operations and prevent leaks
      if (routerRef.current) {
        routerRef.current.reset();
        routerRef.current = null;
      }
      // Reset delta serializers
      if (entityDeltaRef.current) {
        entityDeltaRef.current.reset();
        entityDeltaRef.current = null;
      }
      if (entityInfoDeltaRef.current) {
        entityInfoDeltaRef.current.reset();
        entityInfoDeltaRef.current = null;
      }
    };
  }, []);
}
