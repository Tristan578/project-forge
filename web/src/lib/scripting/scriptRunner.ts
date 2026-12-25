/**
 * Runs a game's scripts: starts their worker, sends it the frames and events of the engine,
 * and carries out what it asks for, within limits.
 *
 * A plain module. It knows no editor store and no React, so that the published-game player
 * can use it as well. What is different between the two comes in as a {@link ScriptRunnerHost}:
 * the engine, what the game is like, and what to do with each kind of message.
 * `editorScriptHost.ts` is the editor's.
 */
import { AsyncChannelRouter, type AsyncHandler } from '@/lib/scripting/asyncChannelRouter';
import type { AsyncRequest } from '@/lib/scripting/asyncTypes';
import { DeltaSerializer, type SceneSnapshot } from '@/lib/engine/deltaSerializer';
import type { LocaleBundle } from '@/lib/i18n/gameLocalization';
import { readStateValue, sizeOfValue, type StateValue } from '@/lib/gameUi/values';
import type { KnownScreen } from '@/lib/gameUi/widgetValues';
import { checkCommandPayload } from '@/lib/engine/commandPayloadGuard';
import { getGroundedStates, clearGroundedStates } from '@/lib/scripting/groundedRegistry';
import { resetRaycast2dQueue } from '@/lib/scripting/raycast2dRegistry';
import { collider2dHalfHeight } from '@/lib/scripting/collider2dExtent';
import { isScriptAllowedCommand } from '@/lib/scripting/scriptAllowlist';
import type { ScriptWorkerLike } from '@/lib/scripting/sandboxOrigin';
import type {
  GameCameraData, HudElement, Physics2dData, SceneTransitionConfig, ScriptLogEntry, SkeletonData2d, TilemapData,
} from '@/stores/slices/types';
import type { DialogueConnection, DialogueMessage } from './dialogueBridge';
import {
  createFrameAllowance, MAX_COMMANDS_PER_FRAME, MAX_DIALOGUE_MESSAGES_PER_FRAME, MAX_DIALOGUE_STARTS_PER_FRAME,
  MAX_DIALOGUE_WORK, MAX_DROPPED_MESSAGES, MAX_MESSAGES_PER_FRAME, MAX_STATE_SIZE_PER_FRAME,
} from './scriptLimits';
import { isRecord, readWorkerMessage, type WorkerMessage } from './workerMessage';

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

/** The length of a frame whose real length is not known. */
const FRAME_SECONDS = 1 / 60;

/** Two entities that began or stopped touching. */
export interface ScriptCollisionEvent {
  entityA: string;
  entityB: string;
  started: boolean;
}

/** A game event forwarded from the engine to the script worker (e.g. `game_win`). */
export interface ScriptGameEvent {
  eventName: string;
  sourceEntityId: string | null;
  targetEntityId: string | null;
}

export type Dispatch = (command: string, payload: unknown) => unknown;

/** What the scripts are told about the game. The last three are asked for again for each frame. */
export interface ScriptGameState {
  scripts: () => { entityId: string; source: string; enabled: boolean }[];
  /** Name and type of each entity, before the engine has reported its first frame. */
  entities: () => { entityId: string; name: string; type: string }[];
  scenes: () => { current: string; all: string[] };
  localization: () => { locales: Record<string, LocaleBundle>; sourceLocale: string; previewLocale: string | null };
  skeletons2d: () => Record<string, SkeletonData2d>;
  tilemaps: () => Record<string, TilemapData>;
  physics2d: () => Record<string, Physics2dData>;
  /** Which entities have a sound that plays. By default none. */
  soundsPlaying?: () => Record<string, boolean>;
}

type Message<T extends WorkerMessage['type']> = Extract<WorkerMessage, { type: T }>;

export interface ScriptRunnerFailure {
  /** `timeout`: no answer to a frame. `flood`: messages without end. `worker`: it cannot run. */
  reason: 'timeout' | 'flood' | 'worker';
  /** For the person. */
  notice: string;
  /** For the script console. */
  log: string;
}

/** What to do with each kind of message. One that throws is reported, and the rest go on. */
export interface ScriptRunnerOutput {
  log: (entry: ScriptLogEntry) => void;
  /** Answer an allowed command that the engine does not have. Returns whether it was one. */
  localCommand: (command: string, payload: Record<string, unknown>) => boolean;
  hud: (elements: HudElement[]) => void;
  uiScreen: (message: Message<'ui_screen'>) => void | Promise<void>;
  uiWidget: (message: Message<'ui_widget'>) => void | Promise<void>;
  /** Values of `forge.state` that the screens use. */
  uiState: (message: Message<'ui_state'>) => void;
  /** Change the camera that the game uses. */
  camera: (change: Partial<GameCameraData>) => void;
  cameraShake: (intensity: number, duration: number) => void;
  /** `state` is `forge.state` as JSON. Only the worker of the next scene reads it. */
  loadScene: (name: string, transition: Partial<SceneTransitionConfig>, state: string) => void;
  restartScene: () => void;
  /** Returns `false` when the game was already won. */
  win: () => boolean;
  score: (score: number) => void;
  /** Scripts were stopped alone, and the game goes on. The names of their objects, the new one last. */
  scriptsStopped: (names: readonly string[]) => void;
  /** The script of this object is a burden, and goes on. With several names, they are one only together. */
  scriptsSlow?: (names: readonly string[]) => void;
  /** Each full frame, as the engine sent it, and the time in the game. */
  frame: (frame: PlayFrame, elapsedMs: number) => void;
  /** The scripts cannot go on, and have been stopped. Called once at most. */
  failed: (failure: ScriptRunnerFailure) => void;
}

/** The dialogue of the game. Left out where there is none: its messages are then ignored. */
export interface ScriptDialogue {
  variables: () => Record<string, Record<string, unknown>>;
  connect: (post: (message: DialogueMessage) => void) => DialogueConnection;
  /** Returns `false` when a variable was not set. */
  handle: (message: Message<'dialogue_start' | 'dialogue_end' | 'dialogue_advance' | 'dialogue_skip' | 'dialogue_set_variable'>) => boolean;
  /** The work done since the last call, and how much of it scripts may cause in one frame. */
  takeWork: () => number;
  workPerFrame: number;
}

/** The screens of the game, as the scripts know them. */
export interface ScriptUi {
  /** Goes to the scripts with the start. */
  init: () => { keys: string[]; screens: KnownScreen[]; sceneId: string | null; visible: Record<string, boolean>; provided: Record<string, StateValue> };
  /** What to tell the scripts before a frame, if anything. */
  beforeTick: () => object | null;
}

export interface ScriptRunnerHost {
  engine: { handle_command?: Dispatch };
  /** Start the worker. Call `fail` when it turns out that it cannot run. */
  createWorker: (fail: (message: string) => void) => ScriptWorkerLike;
  /** The channels of `forge.*` calls that have an answer. A call on any other fails with a reason. */
  channels: (dispatch: Dispatch) => Partial<Record<AsyncRequest['channel'], AsyncHandler>>;
  game: ScriptGameState;
  output: ScriptRunnerOutput;
  dialogue?: ScriptDialogue;
  ui?: ScriptUi;
  /** The `forge.state` that the last scene handed on, as JSON. */
  state?: string;
  /**
   * What to say to the author when the scripts do not answer. Left out where the host has
   * words of its own for the failure, as the player has for a visitor.
   */
  timeoutMessage?: () => string;
  /**
   * Whether the game is over although `stop` has not been called yet. Then what the scripts
   * still ask for is ignored. `() => false` where the host calls `stop` as the game ends.
   */
  hasEnded: () => boolean;
}

export interface PlayFrame {
  entities: Record<string, unknown>;
  entityInfos: Record<string, unknown>;
  inputState: unknown;
}

export interface ScriptRunner {
  /** Send one FULL frame of the engine (`playTickFrames.ts`). */
  tick: (frame: PlayFrame) => void;
  collision: (event: ScriptCollisionEvent) => void;
  gameEvent: (event: ScriptGameEvent) => void;
  /** The game is paused. The pause is not time in the game. */
  pause: () => void;
  /** End the scripts and forget what the session armed. A second call does nothing. */
  stop: () => void;
  isStopped: () => boolean;
  /** Send the scripts a message of the screens. */
  post: (message: object) => void;
}

/** Forget what the engine has reported for scripts, which belongs to one session. */
export function resetScriptRegistries(): void {
  clearGroundedStates();
  // Any 2D raycast still awaiting an engine answer will never get one:
  // the worker is being terminated. Dropping the slots rejects those
  // promises now instead of leaving a restarted session inheriting the
  // previous one's queue alignment (#9271).
  resetRaycast2dQueue();
}

/** The tilemaps as `forge.tilemap` reads them. */
const tilemapStates = (tilemaps: Record<string, TilemapData>) => Object.fromEntries(
  Object.entries(tilemaps).map(([id, { tileSize, mapSize, layers, origin }]) =>
    [id, { tileSize, mapSize, layers: layers.map(({ tiles }) => ({ tiles })), origin }]),
);

/** The longest time that an update tells the scripts has passed. */
const LONGEST_STEP_SECONDS = 0.25;

type Keys = Record<string, boolean>;
interface InputFrame { pressed?: Keys; justPressed?: Keys; justReleased?: Keys; axes?: Record<string, number> }

/** The input of a frame, with the presses of the frames before it that no update has seen. */
function mergeInput(missed: InputFrame | null, next: unknown): InputFrame {
  const input = (isRecord(next) ? next : {}) as InputFrame;
  if (!missed) return input;
  const either = (a: Keys = {}, b: Keys = {}): Keys => {
    const merged: Keys = { ...b };
    for (const [name, value] of Object.entries(a)) if (value) merged[name] = true;
    return merged;
  };
  return { ...input, justPressed: either(missed.justPressed, input.justPressed), justReleased: either(missed.justReleased, input.justReleased) };
}

/** Start the scripts of a game. One runner is one session: from Play to Stop. */
export function startScriptRunner({ engine, createWorker, channels, game, output, dialogue, ui, state, timeoutMessage, hasEnded }: ScriptRunnerHost): ScriptRunner {
  // What was already reported this session. `dispatchCommand` runs inside the
  // per-frame command drain, so a bad call in `onUpdate` would otherwise log at
  // 60Hz and bury every other line in the script console.
  const reported = new Set<string>();
  let stopped = false;
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  let connection: DialogueConnection | null = null;
  let elapsed = 0;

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
  const reportDispatchFailure = (command: string, result: unknown) => {
    if (result === null || typeof result !== 'object') return;
    const response = result as { success?: unknown; error?: unknown };
    if (response.success !== false) return;
    if (reported.has(command)) return;
    reported.add(command);

    const reason = typeof response.error === 'string' ? response.error : 'unknown error';
    const message = `Engine refused command '${command}': ${reason}`;
    console.error(`[ScriptRunner] ${message}`);
    output.log({
      // '*' — the panel-wide channel, NOT a stand-in entity name.
      // `ScriptEditorPanel` renders `l.entityId === primaryId || l.entityId === '*'`,
      // so 'engine' matched nothing and this error has never been shown to
      // anyone. The wildcard branch had no producer at all until now.
      entityId: '*',
      level: 'error',
      message,
      timestamp: Date.now(),
    });
  };

  /** Tell the author, once per session, that scripts went over a limit. */
  const reportLimit = (limit: string, message: string) => {
    if (reported.has(`limit:${limit}`)) return;
    reported.add(`limit:${limit}`);
    output.log({ entityId: '*', level: 'error', message, timestamp: Date.now() });
  };

  const dispatchCommand = (command: string, payload: unknown): unknown => {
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
    if (engine.handle_command) {
      try {
        const result = engine.handle_command(command, payload);
        reportDispatchFailure(command, result);
        return result;
      } catch (error) {
        console.error(`[ScriptRunner] Command error '${command}':`, error);
      }
    }
    return undefined;
  };

  let worker: ScriptWorkerLike | null = null;
  /** An update was sent, and the worker has not answered it. It gets one at a time. */
  let isUpdating = false;
  let started = false;
  /** Messages since the last answer, and how many were too many. */
  let messages = 0;
  /** The name of each object whose script was stopped alone. */
  const stoppedScripts = new Map<string, string>();
  const slowScripts = new Set<string>();
  /** Short enough for a message. */
  const nameOf = (entityId: string) => ((Object.hasOwn(entityInfos, entityId) && entityInfos[entityId].name) || entityId).slice(0, 60);
  let dropped = 0;

  const isStopped = () => stopped;
  const clearWatchdog = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = null;
  };

  const stop = () => {
    if (stopped) return;
    // First, so that nothing below can come back to a session that is over.
    stopped = true;
    clearWatchdog();
    entityDelta.reset();
    entityInfoDelta.reset();
    router.reset();
    resetScriptRegistries();
    connection?.stop();
    connection = null;
    // None yet when it fails while it is being made.
    if (!worker) return;
    worker.onmessage = null;
    worker.postMessage({ type: 'stop' });
    worker.terminate();
  };
  /** Stop now, not when the host gets to it: a dead worker must not look like one that runs. */
  const fail = (failure: ScriptRunnerFailure) => {
    // A failure that comes late belongs to a session that is over.
    if (stopped) return;
    stop();
    output.failed(failure);
  };

  // Delta serializers for play-tick optimization.
  // Keyframe every 60 frames (~1s at 60fps) for safety against drift
  const entityDelta = new DeltaSerializer(60);
  const entityInfoDelta = new DeltaSerializer(300); // entityInfos change rarely

  const router = new AsyncChannelRouter();
  router.setPlayMode(true);
  for (const [channel, handler] of Object.entries(channels(dispatchCommand))) {
    router.register(channel as AsyncRequest['channel'], handler);
  }

  const allowances = {
    commands: createFrameAllowance(MAX_COMMANDS_PER_FRAME),
    dialogue: createFrameAllowance(MAX_DIALOGUE_MESSAGES_PER_FRAME),
    state: createFrameAllowance(MAX_STATE_SIZE_PER_FRAME),
    dialogueStarts: createFrameAllowance(MAX_DIALOGUE_STARTS_PER_FRAME),
    /** What scripts make dialogue do. All their calls in a frame share one walk's worth. */
    dialogueWork: createFrameAllowance(Math.min(dialogue?.workPerFrame ?? 0, MAX_DIALOGUE_WORK)),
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

  /**
   * Whether this answers something the runner sent: the start, or a frame. Only that shows
   * that the scripts are not stuck, and only that is free. An escaped script can post the
   * same words, but then it counts like any other message.
   */
  const isAnswer = (data: unknown): boolean => {
    if (!isRecord(data)) return false;
    if (data.type === 'init_done' && !started) {
      started = true;
      return true;
    }
    if (data.type !== 'tick_done') return false;
    if (!isUpdating) return false;
    isUpdating = false;
    messages = 0;
    dropped = Math.max(dropped - MAX_MESSAGES_PER_FRAME, 0);
    return true;
  };
  const endFlood = () => fail({
    reason: 'flood',
    notice: 'A script sent messages without end. Play mode stopped.',
    log: 'A script sent messages without end. Play mode stopped.',
  });

  const onMessage = async (e: MessageEvent) => {
    // Sent before Stop, arrived after it.
    if (stopped) return;
    if (isAnswer(e.data)) {
      if (isStopped()) return;
      clearWatchdog();
    } else if (++messages > MAX_MESSAGES_PER_FRAME) {
      reportLimit('messages', 'Scripts sent too many messages in one frame. The others were ignored.');
      dropped += 1;
      if (dropped > MAX_DROPPED_MESSAGES) endFlood();
      return;
    }
    const msg = readWorkerMessage(e.data);
    if (msg === null) {
      const type = isRecord(e.data) && typeof e.data.type === 'string' ? ` ("${e.data.type.slice(0, 40)}")` : '';
      reportLimit('message', `A script sent something that could not be read${type}. It was ignored.`);
      return;
    }
    // The game has ended, but a message sent before that can still arrive. Its
    // commands would change the authored scene (#10579). Logs still count.
    if (hasEnded() && msg.type !== 'log' && msg.type !== 'error') return;
    // What was done before was not asked for by this script message.
    dialogue?.takeWork();
    try {
      const handled = handleMessage(msg);
      if (dialogue) allowances.dialogueWork.take(dialogue.takeWork());
      await handled;
    } catch (error) {
      console.error(`[ScriptRunner] Failed to handle '${msg.type}' from the script worker:`, error);
      reportLimit(`failed:${msg.type}`, `Something a script asked for failed (${msg.type}).`);
    }
  };

  const handleMessage = async (msg: WorkerMessage) => {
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
          if (!isScriptAllowedCommand(cmdName)) {
            // THE AUTHOR HAS TO SEE THIS. A `console.warn` alone puts the
            // only signal in the browser devtools rather than the in-editor
            // script console the author is watching, so a call that did
            // nothing also said nothing — the exact no-error-no-effect pair
            // #9284 exists to remove. Removing a phantom `forge.*` method
            // stops it being reachable; this is what happens if anything
            // ever emits an unarmed name again.
            console.warn(`[ScriptRunner] Blocked unauthorized command: ${cmdName}`);
            output.log({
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
          try {
            if (output.localCommand(cmdName, payload)) continue;
          } catch (error) {
            // One bad command must not take the rest of the frame with it.
            reportDispatchFailure(cmdName, { success: false, error: error instanceof Error ? error.message : 'it failed' });
            continue;
          }
          dispatchCommand(cmdName, payload);
        }
        break;
      }
      case 'log':
        output.log({
          entityId: msg.entityId,
          level: msg.level,
          message: msg.message,
          timestamp: Date.now(),
        });
        break;
      case 'error':
        output.log({
          entityId: msg.entityId,
          level: 'error',
          message: `[line ${msg.line}] ${msg.message}`,
          timestamp: Date.now(),
        });
        break;
      case 'script_timeout':
        // The worker has stopped this script; without this nobody is told.
        if (!scriptIds.has(msg.entityId) || stoppedScripts.has(msg.entityId)) break;
        stoppedScripts.set(msg.entityId, nameOf(msg.entityId));
        output.log({
          entityId: msg.entityId,
          level: 'error',
          message: `The script of "${stoppedScripts.get(msg.entityId)}" was stopped in ${msg.hookName}. ${msg.message}`,
          timestamp: Date.now(),
        });
        output.scriptsStopped([...stoppedScripts.values()]);
        break;
      case 'script_slow': {
        if (![msg.entityId, ...msg.others].every((id) => scriptIds.has(id))) break;
        // Scripts that are slow together are one report for the whole game.
        if (slowScripts.has(msg.others.length > 0 ? '' : msg.entityId)) break;
        slowScripts.add(msg.others.length > 0 ? '' : msg.entityId);
        const names = [msg.entityId, ...msg.others].map(nameOf);
        output.log({
          entityId: msg.entityId, level: 'warn', timestamp: Date.now(),
          message: `${names.length === 1 ? `The script of "${names[0]}" is slow.` : `Scripts are slow together: ${names.map((name) => `"${name}"`).join(', ')}.`} ${msg.message}`,
        });
        output.scriptsSlow?.(names);
        break;
      }
      case 'ui':
        output.hud(msg.elements);
        break;
      case 'ui_screen':
        await output.uiScreen(msg);
        break;
      case 'ui_widget':
        await output.uiWidget(msg);
        break;
      case 'ui_state': {
        let whole = true;
        const changed = msg.changed.filter((pair) => {
          if (!Array.isArray(pair)) return false;
          const value = readStateValue(pair[1]);
          const size = (typeof pair[0] === 'string' ? pair[0].length : 0) + (value === undefined ? 1 : sizeOfValue(value));
          const fits = allowances.state.left() >= size && allowances.state.take(size) === size;
          whole &&= fits;
          return fits;
        });
        if (!whole) reportLimit('state', 'Scripts changed too much of forge.state in one frame. Menus and HUDs do not show all of it.');
        output.uiState({ ...msg, changed });
        break;
      }
      case 'camera_set_mode':
        output.camera({ mode: msg.mode });
        break;
      case 'camera_set_target':
        output.camera({ targetEntity: msg.entityId });
        break;
      case 'camera_set_property':
        output.camera({ [msg.property]: msg.value });
        break;
      case 'camera_shake':
        output.cameraShake(msg.intensity, msg.duration);
        break;
      case 'scene_load':
        output.loadScene(msg.sceneName, msg.transition, msg.state);
        break;
      case 'scene_restart':
        output.restartScene();
        break;
      case 'dialogue_start':
      case 'dialogue_end':
      case 'dialogue_advance':
      case 'dialogue_skip':
      case 'dialogue_set_variable': {
        if (!dialogue) {
          reportLimit('no-dialogue', 'forge.dialogue is not available here. Its calls were ignored.');
          break;
        }
        const done = allowDialogue(msg.type) && dialogue.handle(msg);
        if (msg.type !== 'dialogue_set_variable') break;
        // The script already believes in its value.
        if (done) connection?.scriptSet(msg);
        else connection?.scriptRefused(msg);
        break;
      }
      case 'game_win':
        // Script-initiated win (forge.game.win()). Broadcast back to the worker
        // once, so every script's onWin handler fires.
        if (output.win()) gameEvent({ eventName: 'game_win', sourceEntityId: null, targetEntityId: null });
        break;
      case 'game_set_score':
        output.score(msg.score);
        break;
      case 'async_request':
        // The router looks the channel up, and answers for one it does not know.
        void router.handleRequest({ ...msg, channel: msg.channel as AsyncRequest['channel'] });
        break;
      case 'init_done':
        // The worker finished `init`. It exists for the sandboxed frame,
        // which reads the worker's first message as "the scripts started"
        // (see scriptWorker.ts). Nothing to do here beyond `isAnswer`
        // above: it is not a command, a log, or an error.
        break;
      case 'tick_done':
        // The worker finished a tick. `isAnswer` above clears the watchdog with
        // it, because a script that never calls forge.* posts nothing else
        // and Play stopped after 5 s (#10286). It is needed for the limits too.
        break;
    }
  };

  const post = (message: object) => {
    if (!stopped) worker?.postMessage(message);
  };
  const gameEvent = ({ eventName, sourceEntityId, targetEntityId }: ScriptGameEvent) =>
    post({ type: 'GAME_EVENT', eventName, sourceEntityId, targetEntityId });

  // `collider2dHalfHeight` is REAL, unlike `colliderRadius` beside it,
  // which has always been the literal 0.5 for every entity in the scene.
  // `forge.physics2d.isGrounded` casts from the entity's feet, and its
  // feet are wherever its collider ends — so a constant here would put
  // the ray origin inside the collider of anything taller than 1 unit and
  // above the collider of anything shorter.
  //
  // It is 0 UNTIL THE ENGINE REPORTS A TRANSFORM, and deliberately not a
  // guess. Rapier scales every collider by the entity's transform scale, and
  // that is not known here. The per-tick enrichment below computes it from the
  // scale the engine reports and overwrites this on the first frame; a ground
  // check before then casts from the entity's origin, which is the
  // behaviour that predates all of this rather than a new wrong answer.
  const entityInfos = Object.fromEntries(game.entities().map(({ entityId, name, type }) =>
    [entityId, { name, type, colliderRadius: 0.5, collider2dHalfHeight: 0 }]));

  const skeletonStates = Object.fromEntries(Object.entries(game.skeletons2d()).map(([id, { bones, activeSkin }]) => [id, {
    bones: bones.map(({ name, parentBone, localPosition, localRotation, localScale, length }) =>
      ({ name, parentBone, localPosition, localRotation, localScale, length })),
    activeSkin,
  }]));

  const scripts = game.scripts();
  const scriptIds = new Set(scripts.map(({ entityId }) => entityId));
  const init = () => post({
    type: 'init',
    scripts,
    entities: {},
    entityInfos,
    inputState: { pressed: {}, justPressed: {}, justReleased: {}, axes: {} },
    tilemapStates: tilemapStates(game.tilemaps()),
    skeletonStates,
    physics2dVelocities: {},
    // Whatever the engine has already reported. `play` enters the engine on
    // the rAF loop and the host starts this after it, so a character standing on
    // the floor at play start has usually already emitted its one and only
    // (id, true) by now — and the engine emits CHANGES, so clearing here
    // would lose it until the character next left the ground and returned.
    // The stale-previous-session case this used to guard is closed by the
    // clear in `stop` (PF-1214, review finding #8).
    groundedStates: getGroundedStates(),
    // Localization: bundles + source/preview locale drive forge.i18n in the
    // worker. previewLocale mirrors the editor's own text-preview locale.
    ...game.localization(),
    dialogueVariables: dialogue?.variables() ?? {},
    // Here, because a script can ask for the name of its scene in `onStart`.
    scenes: game.scenes(),
    ...(ui ? { ui: ui.init() } : {}),
    ...(state === undefined ? {} : { state }),
  });

  try {
    // It can fail before it is even returned, and `fail` has then stopped the session.
    const made = createWorker((message) => fail({ reason: 'worker', notice: message, log: message }));
    if (stopped) made.terminate();
    else {
      worker = made;
      worker.onmessage = onMessage;
      init();
    }
    // Each step can end the session too, and nothing would then end what the next one starts.
    if (!stopped) connection = dialogue?.connect(post) ?? null;
  } catch (error) {
    // The host gets no runner to stop, so nothing may be left running.
    stop();
    throw error;
  }

  /** When the last tick came, or `null` when the game has been paused since. */
  let lastTick: number | null = performance.now();

  /** Play that the scripts have not heard of, because they were busy with an update. */
  let missedSeconds = 0;
  let missedInput: InputFrame | null = null;

  const tick = (tickData: PlayFrame) => {
    if (stopped) return;
    const now = performance.now();
    // The first frame after a pause. The pause itself is not time in the game.
    const passed = lastTick === null ? FRAME_SECONDS : (now - lastTick) / 1000;
    lastTick = now;
    elapsed += passed;
    output.frame(tickData, elapsed * 1000);
    // Whoever reads the frame may end the game.
    if (isStopped()) return;

    // Start watchdog — if Worker doesn't answer a frame in 5s, terminate it
    watchdog ??= setTimeout(() => {
      console.error('[ScriptRunner] Worker timeout — possible infinite loop. Terminating.');
      const message = timeoutMessage?.();
      fail({
        reason: 'timeout',
        notice: message ?? 'Script timed out — possible infinite loop detected. Play mode stopped.',
        log: message ?? 'Script execution timed out (possible infinite loop). Play mode stopped.',
      });
    }, WATCHDOG_TIMEOUT_MS);

    const inputState = mergeInput(missedInput, tickData.inputState);
    missedSeconds += passed;
    // One update at a time. Slow scripts would otherwise fall further and further behind the game.
    if (isUpdating) {
      missedInput = inputState;
      return;
    }
    // A step after a freeze is no longer than this, or things would jump through walls. The
    // engine does the same. `elapsed` is the true time.
    const dt = Math.min(missedSeconds, LONGEST_STEP_SECONDS);
    missedSeconds = 0;
    missedInput = null;

    // Flush any pending async responses into the tick message
    const asyncResponses = router.flush();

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
    const bodies = game.physics2d();
    const engineInfos = tickData.entityInfos as Record<string, Record<string, unknown>>;
    const entityInfosSnapshot = Object.fromEntries(
      Object.entries(engineInfos ?? {}).map(([eid, info]) => [
        eid,
        {
          ...info,
          collider2dHalfHeight: Object.hasOwn(bodies, eid)
            ? collider2dHalfHeight(
                bodies[eid],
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

    const entitiesDelta = entityDelta.computeDelta(entitiesSnapshot);
    const entityInfosDelta = entityInfoDelta.computeDelta(entityInfosSnapshot);

    isUpdating = true;
    for (const allowance of Object.values(allowances)) allowance.tick();
    // Paid for out of what the scripts may cause in this frame.
    dialogue?.takeWork();
    connection?.sendVariables();
    if (dialogue) allowances.dialogueWork.take(dialogue.takeWork());
    const screens = ui?.beforeTick();
    if (screens) post(screens);
    post({
      type: 'tick',
      dt,
      elapsed,
      // Send deltas when available, fall back to full state
      entities: entitiesDelta ? undefined : tickData.entities,
      entitiesDelta: entitiesDelta ?? undefined,
      // The ENRICHED map on the fallback path too — `tickData.entityInfos`
      // is the engine's, without the extent the delta above was computed
      // against, so sending it would desynchronise the two paths.
      entityInfos: entityInfosDelta ? undefined : entityInfosSnapshot,
      entityInfosDelta: entityInfosDelta ?? undefined,
      inputState,
      audioPlayingStates: game.soundsPlaying?.() ?? {},
      // Tilemap data can change during play via setTile.
      tilemapStates: tilemapStates(game.tilemaps()),
      // Kinematic ground contact, accumulated from CHARACTER_GROUNDED_CHANGED.
      // Small by construction: one entry per character, not per entity.
      groundedStates: getGroundedStates(),
      asyncResponses,
    });
  };

  return {
    tick,
    collision: ({ entityA, entityB, started }) => post({ type: 'COLLISION_EVENT', entityA, entityB, started }),
    gameEvent,
    pause: () => { lastTick = null; },
    stop,
    isStopped,
    post,
  };
}
