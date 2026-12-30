// Web Worker for sandboxed script execution.
// Receives: init (scripts + entity states), tick (dt + states), stop
// Sends: commands, log, error, script_timeout, ui, the forge API's async_request / scene_* / ui_* / camera_* / dialogue_* / game_* messages, and init_done / tick_done (init or a tick finished; the watchdog's liveness signal)

import { injectLoopGuards } from './loopGuards';
import { SHADOWED_GLOBALS } from './sandboxGlobals';
import { MAX_COMMANDS_PER_FRAME, MAX_SCRIPT_SOURCE_BYTES } from './scriptLimits';
import { createSlowScripts } from './slowScripts';
import { createScriptScreens } from './scriptScreens';
import { revokeNetworkGlobalsIfWorker } from './revokeNetworkGlobals';
import { MAX_COMMAND_PAYLOAD_CONTAINERS } from '../engine/commandPayloadGuard';
import type { LocaleBundle } from '@/lib/i18n/gameLocalization';
import { getCollisionShapeFromLayers, isCollisionShape, TILE_COLLISION_FIELD_MAX } from '@/lib/tilemap/collisionShapes';

// Hard-revoke network/storage globals from this worker's scope BEFORE any user
// script is compiled or run. Parameter shadowing (SHADOWED_GLOBALS) only hides
// the *names*; the documented constructor-chain escape
// `(0).constructor.constructor('return fetch')()` reaches the real global
// `fetch`. Removing the capability itself makes that escape resolve to
// undefined. The worker uses none of these APIs (it only postMessages back to
// the main thread), so this is safe. The `IfWorker` guard ensures this only
// fires inside a real WorkerGlobalScope — importing this module under a test
// runner (jsdom/node) is a no-op, so it never locks the shared test global.
// See revokeNetworkGlobals.ts (#8607).
revokeNetworkGlobalsIfWorker();

interface ScriptInstance {
  entityId: string;
  onStart?: () => void;
  onUpdate?: (dt: number) => void;
  onDestroy?: () => void;
}

interface EntityState {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  /** Of a 3D body, as the engine reports it. */
  velocity?: [number, number, number];
  angularVelocity?: [number, number, number];
}

interface EntityInfo {
  name: string;
  type: string;
  colliderRadius: number;
  /**
   * How far this entity's 2D collider reaches BELOW its transform origin.
   *
   * Unlike `colliderRadius` above — which `useScriptRunner` has always set to
   * the literal 0.5 for every entity — this is computed from the entity's real
   * `Physics2dData`. `physics2d.isGrounded` needs it because the ray it casts
   * has to start at the entity's FEET: the transform position is the collider's
   * CENTRE, so a ray from there with the default 0.1 length stops 0.4 units
   * above the bottom of a default 1x1 collider and can never reach the floor.
   *
   * 0 for an entity with no 2D physics, which is also the safe reading: the
   * ray then starts at the transform origin, exactly as before.
   */
  collider2dHalfHeight: number;
  currentFrame?: number;
}

interface InputState {
  pressed: Record<string, boolean>;
  justPressed: Record<string, boolean>;
  justReleased: Record<string, boolean>;
  axes: Record<string, number>;
  // Slots 1+ for local multiplayer (physics.FR-1.OP-04). Player 0 stays the
  // flat maps above; each extra slot carries its own evaluated state, keyed by
  // slot number. Absent for a single-player game, so `forge.input.isPressed`
  // with no player reads exactly what it always did.
  players?: Record<string, {
    pressed: Record<string, boolean>;
    justPressed: Record<string, boolean>;
    justReleased: Record<string, boolean>;
    axes: Record<string, number>;
  }>;
}

interface EngineCommand {
  cmd: string;
  [key: string]: unknown;
}

interface UIElement {
  id: string;
  text: string;
  x: number;
  y: number;
  fontSize?: number;
  color?: string;
  visible: boolean;
}

// Synced 2D state (populated from main thread on init/tick)
interface TilemapState {
  tileSize: [number, number];
  mapSize: [number, number];
  layers: {
    tiles: (number | null)[];
    collisionShapes?: ('none' | 'full' | 'halfTop' | 'halfBottom' | 'slopeLeft' | 'slopeRight')[];
  }[];
  origin: 'TopLeft' | 'Center';
}

interface SkeletonState {
  bones: { name: string; parentBone: string | null; localPosition: [number, number]; localRotation: number; localScale: [number, number]; length: number }[];
  activeSkin: string;
}

interface Physics2dVelocityState {
  velocity: [number, number];
  angularVelocity: number;
}

// Accumulated commands from forge.* calls
let pendingCommands: EngineCommand[] = [];
let entityStates: Record<string, EntityState> = {};
let entityInfos: Record<string, EntityInfo> = {};
let currentInput: InputState = { pressed: {}, justPressed: {}, justReleased: {}, axes: {} };

/** The maps forge.input reads for one local-player slot. */
type InputSlotMaps = {
  pressed: Record<string, boolean>;
  justPressed: Record<string, boolean>;
  justReleased: Record<string, boolean>;
  axes: Record<string, number>;
};

/**
 * Resolve the input maps for a local-player slot. 0 or undefined is the primary
 * player — the flat top-level maps — so every existing single-player call reads
 * exactly what it did before. A slot the engine did not report reads as all-off
 * rather than throwing, so a script that names player 2 in a one-player session
 * simply gets no input (physics.FR-1.OP-04).
 */
function slotInput(player?: number): InputSlotMaps {
  if (!player) return currentInput;
  return currentInput.players?.[String(player)] ?? { pressed: {}, justPressed: {}, justReleased: {}, axes: {} };
}
const timeData = { delta: 0, elapsed: 0 };
let sharedState: Record<string, unknown> = Object.create(null);
// Touch capability is sent from the main thread in the 'init' message.
// Workers cannot safely access navigator.maxTouchPoints (it may not exist).
let isTouchDeviceFlag = false;
// Localization bundles sent from the main thread in the 'init' message, keyed
// by BCP-47 locale code. `forge.i18n` resolves against `activeLocale`, which
// starts at the project's preview locale (falling back to its source locale)
// and can be switched at runtime via `forge.i18n.setLocale`. Module-level so
// setLocale in one script is observed by getLocale/t in every other script and
// persists for the whole play session.
let localeBundles: Record<string, LocaleBundle> = {};
let activeLocale = 'en';
const audioPlayingState = new Map<string, boolean>();
let scripts: ScriptInstance[] = [];
let spawnCounter = 0;
const uiElements: Map<string, UIElement> = new Map();
let uiDirty = false;

// ─── Async Channel Protocol ─────────────────────────────────────

interface PendingAsyncRequest {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  // | undefined (#10230): asyncRequest()'s own onProgress parameter is
  // already `| undefined`, and every read of this field below is a `?.()`
  // optional call — the omitted-vs-undefined distinction was never
  // meaningful here. Unrelated to this file's Function(...) sandbox sink;
  // see CLAUDE.md's SEC-2 section — this interface is pure async-channel
  // progress-callback plumbing.
  onProgress?: ((progress: { percent: number; message?: string }) => void) | undefined;
  channel: string;
  method: string;
}

const pendingAsyncRequests = new Map<string, PendingAsyncRequest>();
let nextRequestId = 0;

function generateRequestId(): string {
  return `req_${++nextRequestId}`;
}

function asyncRequest(
  channel: string,
  method: string,
  args: unknown,
  onProgress?: (progress: { percent: number; message?: string }) => void,
): Promise<unknown> {
  const requestId = generateRequestId();

  return new Promise((resolve, reject) => {
    pendingAsyncRequests.set(requestId, {
      resolve, reject, onProgress,
      channel, method,
    });

    (self as unknown as Worker).postMessage({
      type: 'async_request',
      requestId, channel, method, args,
    });
  });
}

function processAsyncResponses(responses: Array<{
  requestId: string;
  status: 'ok' | 'error' | 'progress';
  data?: unknown;
  error?: string;
  progress?: { percent: number; message?: string };
}>) {
  for (const resp of responses) {
    const pending = pendingAsyncRequests.get(resp.requestId);
    if (!pending) continue;

    if (resp.status === 'ok') {
      pending.resolve(resp.data);
      pendingAsyncRequests.delete(resp.requestId);
    } else if (resp.status === 'error') {
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank async error message falls back to a generic one, same as an absent one
      pending.reject(new Error(resp.error || 'Unknown async error'));
      pendingAsyncRequests.delete(resp.requestId);
    } else if (resp.status === 'progress') {
      pending.onProgress?.(resp.progress ?? { percent: 0 });
    }
  }
}

function clearPendingAsyncRequests(reason: string) {
  for (const [, req] of pendingAsyncRequests) {
    req.reject(new Error(reason));
  }
  pendingAsyncRequests.clear();
  nextRequestId = 0;
}

/**
 * Containers a `fill_tiles` payload costs on top of its per-cell entries: the
 * payload object itself and the `tiles` array.
 */
const TILEMAP_FILL_PAYLOAD_OVERHEAD = 2;

/**
 * Upper bound on cells a single `forge.tilemap.fillRect` may expand into.
 *
 * DERIVED from the dispatch guard rather than mirrored: a fill of N cells is
 * N + TILEMAP_FILL_PAYLOAD_OVERHEAD containers, and `checkCommandPayload`
 * refuses anything past MAX_COMMAND_PAYLOAD_CONTAINERS. A hand-written cap can
 * drift out of step with that bound in either direction — too high and the
 * worker builds a multi-megabyte payload the guard then discards, too low and
 * it becomes a second, undocumented limit. Pinned by
 * `__tests__/scriptWorker.test.ts`.
 */
export const TILEMAP_FILL_MAX_CELLS =
  MAX_COMMAND_PAYLOAD_CONTAINERS - TILEMAP_FILL_PAYLOAD_OVERHEAD;

/**
 * The largest value any tilemap coordinate, layer or tile index may carry.
 *
 * Mirrors `tile_field_u32` in `engine/src/core/commands/sprites.rs`, which
 * bounds every one of those fields at `u32::MAX` on EVERY target. The engine
 * has to bound them because `as_u64()? as usize` TRUNCATES on wasm32, where
 * `usize` is 32 bits: an `x` of `u32::MAX + 4` wrapped to `3` and was written
 * as an ordinary in-range cell. This constant is the same bound stated one
 * layer earlier, so a script author gets a named error instead of a command the
 * engine silently refuses (PF-1181).
 */
export const TILE_FIELD_MAX = TILE_COLLISION_FIELD_MAX;

/**
 * Floor a tilemap integer argument, refusing anything the engine would drop.
 *
 * Every tilemap coordinate, layer and tile index is read on the Rust side with
 * `serde_json::Value::as_u64()`, which returns `None` for a negative or
 * fractional number — and a `None` there fails the WHOLE command, not just that
 * field. `dispatchCommand` returns void, so such a rejection is invisible: the
 * script "succeeded" and the tilemap never changed. Throwing puts the failure
 * where the script author can see it, and flooring makes the common
 * `worldToTile`-style fractional input work instead of vanishing.
 *
 * The upper bound is checked AFTER flooring, so a fractional value just past
 * the bound is judged on the integer the engine would actually receive.
 */
function tileInt(api: string, name: string, value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error(`${api}: ${name} must be a finite number, got ${value}`);
  }
  const floored = Math.floor(value);
  if (floored < 0) {
    throw new Error(`${api}: ${name} must be >= 0, got ${value}`);
  }
  if (floored > TILE_FIELD_MAX) {
    throw new Error(`${api}: ${name} must be <= ${TILE_FIELD_MAX}, got ${value}`);
  }
  return floored;
}

// Synced domain state (from main thread)
let tilemapStates: Record<string, TilemapState> = {};
let skeletonStates: Record<string, SkeletonState> = {};
let physics2dVelocities: Record<string, Physics2dVelocityState> = {};
// Kinematic ground contact, mirrored from the engine (PF-1214). Rapier decides
// this inside the character sweep and the play-tick wire carries transforms
// only, so without this a script cannot tell a jump from a fall.
let groundedStates: Record<string, boolean> = {};

// Previous frame positions for velocity estimation
let prevEntityStates: Record<string, EntityState> = {};

/**
 * The screens of the game and the values they show, for `forge.ui` and `forge.state`
 * (`scriptScreens.ts`).
 */
const gameScreens = createScriptScreens((message) => (self as unknown as Worker).postMessage(message), () => sharedState);

// Shared state (synced from main thread)
const _sharedState: { cameraMode: string; dialogueActive: boolean } = {
  cameraMode: 'thirdPersonFollow',
  dialogueActive: false,
};

/** Each dialogue tree's variables, by tree id. The main thread reports what something else changed. */
let dialogueVariables: Record<string, Record<string, unknown>> = {};
/** How many times scripts have set a dialogue variable. The main thread says how many it has seen. */
let dialogueSets = 0;
/** What scripts set last, by tree and key, until the main thread is known to have seen it. */
const unseenDialogueSets = new Map<string, { treeId: string; key: string; value: unknown; count: number }>();
// Keyed by script entity id, like `gameWinCallbacks` below, and set through `register`.
const dialogueStartCallbacks: Map<string, (treeId: string) => void> = new Map();
const dialogueEndCallbacks: Map<string, () => void> = new Map();
const dialogueChoiceCallbacks: Map<string, (choiceId: string, choiceText: string) => void> = new Map();

function resetDialogue(variables: Record<string, Record<string, unknown>> = {}) {
  _sharedState.dialogueActive = false;
  dialogueVariables = variables;
  dialogueSets = 0;
  unseenDialogueSets.clear();
  dialogueStartCallbacks.clear();
  dialogueEndCallbacks.clear();
  dialogueChoiceCallbacks.clear();
}

/**
 * Take over the variables that the main thread reports.
 * @param seen How many of the scripts' own changes it had seen by then. A later one is
 * newer than what it reports, and stays.
 */
function takeDialogueVariables(changed: Record<string, Record<string, unknown>>, replace: boolean, seen: number) {
  if (replace) dialogueVariables = changed;
  else {
    for (const [treeId, values] of Object.entries(changed)) {
      if (Object.hasOwn(dialogueVariables, treeId)) Object.assign(dialogueVariables[treeId], values);
    }
  }
  for (const [id, { treeId, key, value, count }] of unseenDialogueSets) {
    if (count <= seen) unseenDialogueSets.delete(id);
    else if (Object.hasOwn(dialogueVariables, treeId)) dialogueVariables[treeId][key] = value;
  }
}

// Collision callback registries
const collisionEnterCallbacks: Map<string, (otherId: string) => void> = new Map();
const collisionExitCallbacks: Map<string, (otherId: string) => void> = new Map();

// Game-event callback registry. Keyed by script entity id so each script registers
// at most one onWin handler and clearing on stop is trivial.
const gameWinCallbacks: Map<string, () => void> = new Map();
/** By the name that a button calls, and then by script, which run in the order of the scene. */
const buttonCallbacks: Map<string, Map<string, () => void>> = new Map();
// Worker-local score, shared across all scripts in this play session. Mirrored to
// the editor store (for the HUD) whenever a script calls forge.game.setScore().
let gameScore = 0;

/** The script that registered each callback, which can be for another entity. */
const callbackOwners = new WeakMap<object, string>();
/** Scripts that were stopped for good. Their callbacks are not called, and they cannot register more. */
const removedScripts: Set<string> = new Set();
/** Which scripts are too slow, by the one rule in `slowScripts.ts`. */
const slowScripts = createSlowScripts();

function own(scriptId: string, callback: unknown): callback is object {
  if (removedScripts.has(scriptId)) return false;
  if (typeof callback !== 'function') {
    (self as unknown as Worker).postMessage({ type: 'error', entityId: scriptId, line: 0, message: `forge callbacks such as onStart(...) and onWin(...) need a function, but got ${callback === null ? 'null' : typeof callback}. Nothing was registered.` });
    return false;
  }
  callbackOwners.set(callback, scriptId);
  return true;
}

function register<T extends object>(scriptId: string, callbacks: Map<string, T>, key: string, callback: T) {
  if (own(scriptId, callback)) callbacks.set(key, callback);
}

/** Stop scripts for good. `runCallback` skips their callbacks from now on. */
function removeScripts(ids: readonly string[]) {
  scripts = scripts.filter((script) => !ids.includes(script.entityId));
  for (const id of ids) removedScripts.add(id);
}

/**
 * Run one part of a script under the limits. One that throws is reported; one that loops
 * forever is also stopped. How long it takes counts for `slowScripts`.
 * @param name What a report calls it, as in "onUpdate error".
 * @returns Whether the script has to be removed.
 */
function runLimited(entityId: string, name: string, run: () => void): boolean {
  const post = (message: Record<string, unknown>) => (self as unknown as Worker).postMessage({ entityId, ...message });
  const started = performance.now();
  try {
    run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('Infinite loop detected')) {
      post({ type: 'script_timeout', hookName: name, message });
      return true;
    }
    post({ type: 'error', line: 0, message: `${name} error: ${message}` });
  }
  const elapsed = performance.now() - started;
  slowScripts.ran(entityId, elapsed);
  if (elapsed > frameTimeWarnMs) {
    post({ type: 'log', level: 'warn', message: `Script ${name} took ${elapsed.toFixed(1)} ms (budget: ${frameTimeWarnMs} ms).` });
  }
  return false;
}

/** Stop the scripts that leave the game no time, and name those that are a burden. */
function judgeSlowScripts() {
  for (const { entityId, others, isStopped, updatesPerSecond } of slowScripts.tick(performance.now())) {
    const post = (message: Record<string, unknown>) => (self as unknown as Worker).postMessage({ entityId, ...message });
    const rate = `${updatesPerSecond.toFixed(1)} updates a second`;
    if (isStopped) {
      post({ type: 'script_timeout', hookName: 'onUpdate or a callback', message: `For five seconds it took nearly all the time, and the game managed only ${rate}.` });
      removeScripts([entityId]);
    } else {
      post(others
        ? { type: 'script_slow', others, message: `All scripts together take more than half of the time, and the game manages ${rate}. These take the most. A game runs smoothly at 60.` }
        : { type: 'script_slow', message: `It takes more than half of the time, and the game manages ${rate}. A game runs smoothly at 60.` });
    }
  }
}

/** Run a callback under the same limits as `onUpdate`. */
function runCallback<Args extends unknown[]>(callback: (...args: Args) => void, name: string, ...args: Args) {
  const owner = callbackOwners.get(callback) ?? '';
  if (removedScripts.has(owner)) return;
  const run = () => {
    // `own` lets only functions in. This is the check at the call itself.
    if (typeof callback === 'function') callback(...args);
  };
  if (runLimited(owner, `${name} callback`, run)) removeScripts([owner]);
}

function runCallbacks<Args extends unknown[]>(callbacks: Map<string, (...args: Args) => void>, name: string, ...args: Args) {
  for (const callback of [...callbacks.values()]) runCallback(callback, name, ...args);
}

/** The objects a script gave a velocity to that are not in the game. Each is reported once. */
const missingBodies: Set<string> = new Set();

/** Queue a velocity for a 3D body. */
function setBodyVelocity(scriptId: string, name: string, cmd: string, eid: string, velocity: [number, number, number]) {
  const wrong = velocity.findIndex((value) => !Number.isFinite(value));
  if (wrong >= 0) throw new Error(`forge.physics.${name}: ${'xyz'[wrong]} must be a finite number, got ${velocity[wrong]}`);
  // Not an error: another script may have destroyed the object, and the rest of this one still has to run.
  if (!Object.hasOwn(entityStates, eid) && !Object.hasOwn(entityInfos, eid) && !missingBodies.has(eid)) {
    missingBodies.add(eid);
    (self as unknown as Worker).postMessage({
      type: 'log', level: 'warn', entityId: scriptId, message: `forge.physics.${name}: there is no object "${eid}" with physics in the game.`,
    });
  }
  pendingCommands.push({ cmd, entityId: eid, velocity });
}

const toXyz = (v?: [number, number, number]) => (v ? { x: v[0], y: v[1], z: v[2] } : null);

/**
 * The next id `forge.spawn` will hand to a script AND put on the wire.
 *
 * The engine accepts this as an `EntityId` override, so it has to satisfy
 * `is_valid_override_id` (non-empty, <= 64 bytes, no control characters) —
 * `runtime_<n>` does — and it has to be UNIQUE among the ids the engine already
 * holds. Uniqueness is not free here: `spawnCounter` resets to 0 on every
 * `init`, so after a scene reload the counter would re-mint `runtime_1` for an
 * entity id that may still be live, and the engine would then carry two
 * entities with the same `EntityId` — every `set_script`, `update_transform`
 * and `delete_entities` for that id would hit whichever matched first. The
 * mirror is the authority on what the engine holds, so skip anything in it.
 */
function nextSpawnId(): string {
  let id = `runtime_${++spawnCounter}`;
  while (entityStates[id] !== undefined || entityInfos[id] !== undefined) {
    id = `runtime_${++spawnCounter}`;
  }
  return id;
}

function distanceBetween(a: [number, number, number], b: [number, number, number]): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// Build the forge API object that scripts can call
function buildForgeApi(scriptEntityId: string) {
  return {
    getTransform: (eid: string) => entityStates[eid] || null,
    setPosition: (eid: string, x: number, y: number, z: number) => {
      pendingCommands.push({ cmd: 'update_transform', entityId: eid, position: [x, y, z] });
    },
    setRotation: (eid: string, x: number, y: number, z: number) => {
      pendingCommands.push({ cmd: 'update_transform', entityId: eid, rotation: [x, y, z] });
    },
    // ADDED, not removed, unlike the seven above. `forge.setScale` is the one
    // name in this file's sweep that was missing rather than imaginary: the
    // shipped Arena Shooter template calls it to size the projectiles it
    // spawns, `UpdateTransformPayload` has carried an optional `scale` since it
    // was written (`engine/src/core/commands/transform.rs`), and the command is
    // already on the script allowlist because `setPosition` uses it. The only
    // thing absent was the method — so the template's projectiles have always
    // spawned at full size, and the script died there rather than continuing.
    setScale: (eid: string, x: number, y: number, z: number) => {
      pendingCommands.push({ cmd: 'update_transform', entityId: eid, scale: [x, y, z] });
    },
    translate: (eid: string, dx: number, dy: number, dz: number) => {
      const state = entityStates[eid];
      if (state) {
        pendingCommands.push({
          cmd: 'update_transform',
          entityId: eid,
          position: [state.position[0] + dx, state.position[1] + dy, state.position[2] + dz],
        });
      }
    },
    rotate: (eid: string, dx: number, dy: number, dz: number) => {
      const state = entityStates[eid];
      if (state) {
        const degToRad = Math.PI / 180;
        pendingCommands.push({
          cmd: 'update_transform',
          entityId: eid,
          rotation: [
            state.rotation[0] + dx * degToRad,
            state.rotation[1] + dy * degToRad,
            state.rotation[2] + dz * degToRad,
          ],
        });
      }
    },
    spawn: (type: string, options?: { name?: string; position?: [number, number, number] }) => {
      const id = nextSpawnId();
      // `id` goes ON THE WIRE, not just into the return value. `spawn_entity`
      // honours a caller-supplied id (`is_valid_override_id` in
      // core/entity_factory.rs) and otherwise mints its own UUID — so without
      // this field the id handed back to the script named NOTHING in the
      // engine, and every later `forge.translate` / `forge.destroy` on it was a
      // silent no-op while the engine accumulated entities the script could
      // never move or remove (PF-1114).
      pendingCommands.push({ cmd: 'spawn_entity', id, entityType: type, name: options?.name, position: options?.position });
      if (options?.position) {
        // Seed the local mirror so `translate` — which needs a base position
        // and returns silently without one — works on the very frame the entity
        // is spawned, rather than only after the engine's next state sync.
        // Seeded ONLY when the caller stated a position: the engine's default
        // differs per entity type (0.5 for a cube, 0 for a plane, 3 for a
        // light), and a guess here would be a base position that is wrong by
        // exactly that offset. A positionless spawn resolves on the next sync.
        entityStates[id] = {
          position: [options.position[0], options.position[1], options.position[2]],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
        };
      }
      return id;
    },
    destroy: (eid: string) => {
      pendingCommands.push({ cmd: 'delete_entities', entityIds: [eid] });
      // Drop the local mirror entry too. The engine removes the entity on its
      // next frame and the following sync would clear it anyway, but until then
      // `getTransform` would keep reporting a live transform for something that
      // is already gone — and, worse, `nextSpawnId` would keep treating the id
      // as taken.
      delete entityStates[eid];
    },
    log: (msg: string) => {
      (self as unknown as Worker).postMessage({ type: 'log', level: 'info', entityId: scriptEntityId, message: String(msg) });
    },
    warn: (msg: string) => {
      (self as unknown as Worker).postMessage({ type: 'log', level: 'warn', entityId: scriptEntityId, message: String(msg) });
    },
    error: (msg: string) => {
      (self as unknown as Worker).postMessage({ type: 'log', level: 'error', entityId: scriptEntityId, message: String(msg) });
    },

    // --- Visual control ---
    setColor: (eid: string, r: number, g: number, b: number, a?: number) => {
      pendingCommands.push({ cmd: 'update_material', entityId: eid, baseColor: [r, g, b, a ?? 1.0] });
    },
    setVisibility: (eid: string, visible: boolean) => {
      pendingCommands.push({ cmd: 'set_visibility', entityId: eid, visible });
    },
    setEmissive: (eid: string, r: number, g: number, b: number, intensity?: number) => {
      pendingCommands.push({ cmd: 'update_material', entityId: eid, emissive: [r, g, b, intensity ?? 1.0] });
    },

    // --- Scene queries ---
    scene: {
      getEntities: () => {
        return Object.entries(entityInfos).map(([id, info]) => ({
          id,
          name: info.name,
          type: info.type,
          position: entityStates[id]?.position ?? [0, 0, 0],
        }));
      },
      findByName: (name: string) => {
        const results: string[] = [];
        for (const [id, info] of Object.entries(entityInfos)) {
          if (info.name.toLowerCase().includes(name.toLowerCase())) {
            results.push(id);
          }
        }
        return results;
      },
      findByNameExact: (name: string) => {
        const results: string[] = [];
        for (const [id, info] of Object.entries(entityInfos)) {
          if (info.name === name) {
            results.push(id);
          }
        }
        return results;
      },
      getEntityName: (eid: string) => entityInfos[eid]?.name ?? null,
      getEntityType: (eid: string) => entityInfos[eid]?.type ?? null,
      /**
       * Every entity whose type matches, case-insensitively.
       *
       * The type string the engine reports is a component name such as
       * `EntityType::Sprite`, so a caller asking for `'Sprite'` is asking about
       * a substring rather than an equality — matching exactly would answer
       * with an empty list for every type in the scene, which reads as "none of
       * those exist" rather than "you spelled it differently".
       */
      findByType: (type: string) => {
        if (typeof type !== 'string' || type === '') return [];
        const wanted = type.toLowerCase();
        return Object.entries(entityInfos)
          .filter(([, info]) => (info?.type ?? '').toLowerCase().includes(wanted))
          .map(([eid]) => eid);
      },
      getEntitiesInRadius: (position: [number, number, number], radius: number) => {
        const results: string[] = [];
        for (const [id, state] of Object.entries(entityStates)) {
          if (distanceBetween(position, state.position) <= radius) {
            results.push(id);
          }
        }
        return results;
      },
      reset: () => {
        pendingCommands.push({ cmd: 'stop' });
      },
      load: (sceneName: string, transition?: Record<string, unknown>) => {
        (self as unknown as Worker).postMessage({ type: 'scene_load', sceneName, transition });
      },
      restart: () => {
        (self as unknown as Worker).postMessage({ type: 'scene_restart' });
      },
      getCurrent: () => {
        // Will be set from main thread on init/tick
        return (self as unknown as Record<string, unknown>).__currentScene as string || 'Main';
      },
      getAll: () => {
        return ((self as unknown as Record<string, unknown>).__allSceneNames as string[]) || [];
      },
    },

    input: {
      isPressed: (action: string, player?: number) => !!slotInput(player).pressed[action],
      justPressed: (action: string, player?: number) => !!slotInput(player).justPressed[action],
      justReleased: (action: string, player?: number) => !!slotInput(player).justReleased[action],
      getAxis: (action: string, player?: number) => slotInput(player).axes[action] ?? 0,
      isTouchDevice: () => {
        // Touch capability is derived from the main thread's init message.
        // Workers cannot reliably access navigator.maxTouchPoints — it may be
        // undefined in the worker context and the worker cannot query the DOM.
        return isTouchDeviceFlag;
      },
      vibrate: (pattern: number[]) => {
        pendingCommands.push({ cmd: 'vibrate', pattern });
      },
    },
    physics: {
      applyForce: (eid: string, fx: number, fy: number, fz: number) => {
        pendingCommands.push({ cmd: 'apply_force', entityId: eid, force: [fx, fy, fz], isImpulse: false });
      },
      applyImpulse: (eid: string, fx: number, fy: number, fz: number) => {
        pendingCommands.push({ cmd: 'apply_force', entityId: eid, force: [fx, fy, fz], isImpulse: true });
      },
      setVelocity: (eid: string, x: number, y: number, z: number) => {
        setBodyVelocity(scriptEntityId, 'setVelocity', 'set_linear_velocity', eid, [x, y, z]);
      },
      /** Radians per second. */
      setAngularVelocity: (eid: string, x: number, y: number, z: number) => {
        setBodyVelocity(scriptEntityId, 'setAngularVelocity', 'set_angular_velocity', eid, [x, y, z]);
      },
      getVelocity: (eid: string) => toXyz(entityStates[eid]?.velocity),
      getAngularVelocity: (eid: string) => toXyz(entityStates[eid]?.angularVelocity),
      /**
       * Whether the engine's kinematic character controller last reported this
       * entity as standing on something (PF-1214).
       *
       * Synchronous, unlike `physics2d.isGrounded` — the 2D version raycasts on
       * demand, whereas 3D ground contact is a by-product of the character
       * sweep the engine already ran, so it is simply mirrored here.
       *
       * `Object.hasOwn` before the read: the id comes off the engine wire, and
       * a bare `groundedStates['constructor']` would resolve to an inherited
       * function and let a script stand on a prototype.
       */
      isGrounded: (eid: string): boolean =>
        Object.hasOwn(groundedStates, eid) && groundedStates[eid] === true,
      getContacts: (eid: string, radius?: number) => {
        const state = entityStates[eid];
        if (!state) return [];
        const info = entityInfos[eid];
        const colliderR = info?.colliderRadius ?? 0.5;
        const checkRadius = radius ?? colliderR;
        const contacts: string[] = [];
        for (const [otherId, otherState] of Object.entries(entityStates)) {
          if (otherId === eid) continue;
          const otherInfo = entityInfos[otherId];
          const otherR = otherInfo?.colliderRadius ?? 0.5;
          const dist = distanceBetween(state.position, otherState.position);
          if (dist <= checkRadius + otherR) {
            contacts.push(otherId);
          }
        }
        return contacts;
      },
      distanceTo: (eidA: string, eidB: string) => {
        const a = entityStates[eidA];
        const b = entityStates[eidB];
        if (!a || !b) return Infinity;
        return distanceBetween(a.position, b.position);
      },
      onCollisionEnter: (eid: string, callback: (otherId: string) => void) => {
        register(scriptEntityId, collisionEnterCallbacks, eid, callback);
      },
      onCollisionExit: (eid: string, callback: (otherId: string) => void) => {
        register(scriptEntityId, collisionExitCallbacks, eid, callback);
      },
      offCollision: (eid: string) => {
        collisionEnterCallbacks.delete(eid);
        collisionExitCallbacks.delete(eid);
      },
    },
    physics2d: {
      applyForce: (eid: string, forceX: number, forceY: number) => {
        pendingCommands.push({ cmd: 'apply_force2d', entityId: eid, forceX, forceY });
      },
      applyImpulse: (eid: string, impulseX: number, impulseY: number) => {
        pendingCommands.push({ cmd: 'apply_impulse2d', entityId: eid, impulseX, impulseY });
      },
      /**
       * Set both components of a body's linear velocity.
       *
       * RESTORED, POINTING AT THE ENGINE'S OWN NAME. PF-1180 deleted this
       * method because it dispatched `set_velocity2d`, which the engine has
       * never had; the engine's spelling is `set_linear_velocity_2d`, and at
       * the time that was a `Not yet implemented` stub, so the rename would
       * have swapped one silent no-op for another. #9763 implemented the arm.
       */
      setVelocity: (eid: string, vx: number, vy: number) => {
        pendingCommands.push({ cmd: 'set_linear_velocity_2d', entityId: eid, x: vx, y: vy });
      },
      /**
       * Set the horizontal velocity and LEAVE THE VERTICAL ONE ALONE.
       *
       * This is the platformer primitive, and the omission is the whole point:
       * a controller writes horizontal speed every frame, and writing `y` too
       * would cancel gravity and erase the jump impulse applied a frame
       * earlier — the entity would hover instead of falling. The engine applies
       * the partial update against the live component, so this needs no read
       * back and cannot act on a stale value.
       */
      setVelocityX: (eid: string, vx: number) => {
        pendingCommands.push({ cmd: 'set_linear_velocity_2d', entityId: eid, x: vx });
      },
      /** Set the vertical velocity, leaving the horizontal one alone. */
      setVelocityY: (eid: string, vy: number) => {
        pendingCommands.push({ cmd: 'set_linear_velocity_2d', entityId: eid, y: vy });
      },
      /** Set angular velocity, in radians per second. */
      setAngularVelocity: (eid: string, omega: number) => {
        pendingCommands.push({ cmd: 'set_angular_velocity_2d', entityId: eid, omega });
      },
      /**
       * Turn an entity's 2D physics on or off.
       *
       * `toggle_physics2d` is the engine's arm and has always been real —
       * `set_physics_2d_enabled` routes to the same handler. There was simply
       * no method reaching it.
       */
      setEnabled: (eid: string, enabled: boolean) => {
        pendingCommands.push({ cmd: 'toggle_physics2d', entityId: eid, enabled });
      },
      /**
       * Current linear velocity, or `null` if it is not known.
       *
       * READ THE CAVEAT. `physics2dVelocities` is populated from the engine's
       * per-tick sync, and `useScriptRunner` currently sends an empty map, so
       * this answers `null` for every entity. The mirror, not this method, is
       * the missing half; it is tracked separately rather than left looking
       * like a working read. Prefer `setVelocityX` / `setVelocityY`, which
       * express a partial change without needing to read first.
       */
      getVelocity: (eid: string): { x: number; y: number } | null => {
        const state = physics2dVelocities[eid];
        if (!state) return null;
        return { x: state.velocity[0], y: state.velocity[1] };
      },
      getAngularVelocity: (eid: string): number | null => {
        const state = physics2dVelocities[eid];
        return state?.angularVelocity ?? null;
      },
      raycast: async (originX: number, originY: number, dirX: number, dirY: number, maxDistance?: number) => {
        return asyncRequest('physics', 'raycast2d', { originX, originY, dirX, dirY, maxDistance: maxDistance ?? 100 });
      },
      isGrounded: async (eid: string, distance?: number) => {
        // The ground check is a downward ray FROM THE ENTITY, so the origin has
        // to come from here — the handler has no entity positions. It used to
        // send only `{entityId, distance}`, and the engine has no
        // "cast from this entity" mode, so the cast happened from the world
        // origin for every entity (#9271).
        const state = entityStates[eid];
        if (!state) return false;
        // FROM THE FEET, NOT THE CENTRE. `state.position` is the transform
        // origin and every 2D collider is built around it
        // (`make_collider_2d`), so `distance` measured from there is measured
        // from inside the entity. With the default 1x1 collider and the default
        // 0.1 distance the ray ended 0.4 units ABOVE the entity's own bottom
        // edge — so once the caster was excluded from the cast it hit nothing
        // and every entity read as airborne. Subtracting the half-height makes
        // `distance` mean what the caller reads it as: how far below my feet.
        const halfHeight = entityInfos[eid]?.collider2dHalfHeight ?? 0;
        // NOTE: `state.position` is the entity's LOCAL transform. The engine's
        // tick forwards `Transform.translation`, not `GlobalTransform`, so for
        // a PARENTED entity this origin is in parent space while the collider
        // rapier placed is in world space — the ray then asks about a point
        // unrelated to the entity. That predates this method having any origin
        // at all (it used to send 0,0), and fixing it means sending the global
        // translation on the tick. Stated here so the correctness argument
        // above is not read as covering the parented case, which it does not.
        
        return asyncRequest('physics', 'isGrounded', {
          entityId: eid,
          originX: state.position[0],
          originY: state.position[1] - halfHeight,
          distance: distance ?? 0.1,
        });
      },
      setGravity: (x: number, y: number) => {
        pendingCommands.push({ cmd: 'set_gravity2d', gravityX: x, gravityY: y });
      },
      onCollisionEnter: (callback: (event: { entityId: string; otherEntityId: string; otherEntityName: string }) => void) => {
        // Store callback in global array
        const callbacks = ((self as unknown as Record<string, unknown>).__collision2dEnterCallbacks as Array<typeof callback>) || [];
        if (own(scriptEntityId, callback)) callbacks.push(callback);
        (self as unknown as Record<string, unknown>).__collision2dEnterCallbacks = callbacks;
        // Return unsubscribe function
        return () => {
          const idx = callbacks.indexOf(callback);
          if (idx >= 0) callbacks.splice(idx, 1);
        };
      },
      onCollisionExit: (callback: (event: { entityId: string; otherEntityId: string; otherEntityName: string }) => void) => {
        const callbacks = ((self as unknown as Record<string, unknown>).__collision2dExitCallbacks as Array<typeof callback>) || [];
        if (own(scriptEntityId, callback)) callbacks.push(callback);
        (self as unknown as Record<string, unknown>).__collision2dExitCallbacks = callbacks;
        return () => {
          const idx = callbacks.indexOf(callback);
          if (idx >= 0) callbacks.splice(idx, 1);
        };
      },
    },
    particles: {
      setPreset: (eid: string, preset: string) => {
        pendingCommands.push({ cmd: 'set_particle_preset', entityId: eid, preset });
      },
      enable: (eid: string) => {
        pendingCommands.push({ cmd: 'toggle_particle', entityId: eid, enabled: true });
      },
      disable: (eid: string) => {
        pendingCommands.push({ cmd: 'toggle_particle', entityId: eid, enabled: false });
      },
      burst: (eid: string) => {
        pendingCommands.push({ cmd: 'burst_particle', entityId: eid });
      },
    },
    animation: {
      play: (eid: string, clipName: string, crossfadeSecs?: number) => {
        pendingCommands.push({ cmd: 'play_animation', entityId: eid, clipName, crossfadeSecs: crossfadeSecs ?? 0.3 });
      },
      pause: (eid: string) => {
        pendingCommands.push({ cmd: 'pause_animation', entityId: eid });
      },
      resume: (eid: string) => {
        pendingCommands.push({ cmd: 'resume_animation', entityId: eid });
      },
      stop: (eid: string) => {
        pendingCommands.push({ cmd: 'stop_animation', entityId: eid });
      },
      setSpeed: (eid: string, speed: number) => {
        pendingCommands.push({ cmd: 'set_animation_speed', entityId: eid, speed });
      },
      setLoop: (eid: string, looping: boolean) => {
        pendingCommands.push({ cmd: 'set_animation_loop', entityId: eid, looping });
      },
      setBlendWeight: (eid: string, clipName: string, weight: number) => {
        pendingCommands.push({ cmd: 'set_animation_blend_weight', entityId: eid, clipName, weight });
      },
      setClipSpeed: (eid: string, clipName: string, speed: number) => {
        pendingCommands.push({ cmd: 'set_clip_speed', entityId: eid, clipName, speed });
      },
      listClips: async (entityId: string) => {
        return asyncRequest('animation', 'listClips', { entityId });
      },
      getClipDuration: async (entityId: string, clipName: string) => {
        return asyncRequest('animation', 'getClipDuration', { entityId, clipName });
      },
    },
    tilemap: {
      getTile: (tilemapId: string, x: number, y: number, layer = 0) => {
        const tilemap = tilemapStates[tilemapId];
        if (!tilemap) return null;
        const layerData = tilemap.layers[layer];
        if (!layerData) return null;
        const [mapW] = tilemap.mapSize;
        if (x < 0 || y < 0 || x >= mapW || y >= tilemap.mapSize[1]) return null;
        const idx = y * mapW + x;
        return layerData.tiles[idx] ?? null;
      },
      // The engine's tilemap vocabulary is `paint_tile` / `erase_tile` /
      // `fill_tiles`, all keyed by `entityId` — and `tilemapId` IS the entity id
      // (`tilemapStates` is built from `store.tilemaps`, which is keyed by eid).
      // These three used to push `set_tile` / `clear_tiles` and a rect-shaped
      // `fill_tiles`; the first two names were never engine commands and the
      // third had the wrong payload, so every tilemap write a script made was
      // dropped in silence (PF-1181).
      setTile: (tilemapId: string, x: number, y: number, tileId: number | null, layer = 0) => {
        const api = 'forge.tilemap.setTile';
        const tileX = tileInt(api, 'x', x);
        const tileY = tileInt(api, 'y', y);
        const tileLayer = tileInt(api, 'layer', layer);
        pendingCommands.push(
          tileId === null
            ? { cmd: 'erase_tile', entityId: tilemapId, layer: tileLayer, x: tileX, y: tileY }
            : {
                cmd: 'paint_tile',
                entityId: tilemapId,
                layer: tileLayer,
                x: tileX,
                y: tileY,
                tileIndex: tileInt(api, 'tileId', tileId),
              },
        );
      },
      fillRect: (tilemapId: string, x: number, y: number, w: number, h: number, tileId: number | null, layer = 0) => {
        const api = 'forge.tilemap.fillRect';
        const originX = tileInt(api, 'x', x);
        const originY = tileInt(api, 'y', y);
        const width = tileInt(api, 'w', w);
        const height = tileInt(api, 'h', h);
        const tileLayer = tileInt(api, 'layer', layer);
        // `fill_tiles` carries `tileIndex: null` as an erase, so a rectangular
        // clear is ONE command. Expanding it into one `erase_tile` per cell was
        // silently lossy: `flushCommands` caps a frame at MAX_COMMANDS_PER_FRAME
        // and drops the rest, so any clear past 100 cells applied in part.
        const tileIndex = tileId === null ? null : tileInt(api, 'tileId', tileId);
        if (width === 0 || height === 0) return;
        if (width * height > TILEMAP_FILL_MAX_CELLS) {
          throw new Error(
            `${api}: ${width}x${height} exceeds the ${TILEMAP_FILL_MAX_CELLS}-cell limit`,
          );
        }
        // Bounding origin and size separately does NOT bound the cells this
        // emits: the far edge is `origin + size - 1`, and it is that derived
        // number the engine reads. An in-bounds origin near TILE_FIELD_MAX
        // would otherwise produce out-of-bounds cells and the engine would
        // refuse the whole fill.
        //
        // Each axis is checked on its own so the error can name the one that
        // overflowed, the value it reached and the limit -- the same shape
        // `tileInt` uses. The derived coordinate is the only number here the
        // author never wrote down, so a message that omitted it ("the rect
        // ends past ...") left them to compute it before they could act.
        const farX = originX + width - 1;
        const farY = originY + height - 1;
        if (farX > TILE_FIELD_MAX) {
          throw new Error(`${api}: x + w - 1 = ${farX} exceeds ${TILE_FIELD_MAX}`);
        }
        if (farY > TILE_FIELD_MAX) {
          throw new Error(`${api}: y + h - 1 = ${farY} exceeds ${TILE_FIELD_MAX}`);
        }
        const tiles: Array<{ x: number; y: number; tileIndex: number | null }> = [];
        for (let ty = originY; ty < originY + height; ty++) {
          for (let tx = originX; tx < originX + width; tx++) {
            tiles.push({ x: tx, y: ty, tileIndex });
          }
        }
        pendingCommands.push({ cmd: 'fill_tiles', entityId: tilemapId, layer: tileLayer, tiles });
      },
      clearTile: (tilemapId: string, x: number, y: number, layer = 0) => {
        const api = 'forge.tilemap.clearTile';
        pendingCommands.push({
          cmd: 'erase_tile',
          entityId: tilemapId,
          layer: tileInt(api, 'layer', layer),
          x: tileInt(api, 'x', x),
          y: tileInt(api, 'y', y),
        });
      },
      // Read a cell's authored collision shape from the mirrored tilemap state.
      // Pure JS, no command: `null` when the tilemap, layer or cell is unknown,
      // and `'none'` for a layer that has no `collisionShapes` array yet.
      getCollisionShape: (tilemapId: string, x: number, y: number, layer = 0): string | null => {
        const tilemap = Object.hasOwn(tilemapStates, tilemapId) ? tilemapStates[tilemapId] : undefined;
        return tilemap ? getCollisionShapeFromLayers(tilemap.layers, tilemap.mapSize, layer, x, y) : null;
      },
      // Queue an authoring request. Reads reflect the next engine-supplied
      // snapshot; this API does not create runtime colliders (#9814).
      setCollisionShape: (tilemapId: string, x: number, y: number, shape: string, layer = 0) => {
        const api = 'forge.tilemap.setCollisionShape';
        if (!isCollisionShape(shape)) throw new Error(`${api}: unknown collision shape`);
        const tileLayer = tileInt(api, 'layer', layer);
        const tileX = tileInt(api, 'x', x);
        const tileY = tileInt(api, 'y', y);
        const tilemap = Object.hasOwn(tilemapStates, tilemapId) ? tilemapStates[tilemapId] : undefined;
        if (!tilemap || getCollisionShapeFromLayers(tilemap.layers, tilemap.mapSize, tileLayer, tileX, tileY) === null) {
          throw new Error(`${api}: the tilemap, layer, or cell is unavailable`);
        }
        pendingCommands.push({
          cmd: 'set_tile_collision_shape',
          entityId: tilemapId,
          layer: tileLayer,
          x: tileX,
          y: tileY,
          shape,
        });
      },
      worldToTile: (tilemapId: string, worldX: number, worldY: number): [number, number] => {
        const tilemap = tilemapStates[tilemapId];
        const tileW = tilemap?.tileSize[0] ?? 32;
        const tileH = tilemap?.tileSize[1] ?? 32;
        const mapW = tilemap?.mapSize[0] ?? 0;
        const mapH = tilemap?.mapSize[1] ?? 0;
        // Center-origin tilemaps offset by half the map size
        const isCenter = tilemap?.origin === 'Center';
        const offsetX = isCenter ? (mapW * tileW) / 2 : 0;
        const offsetY = isCenter ? (mapH * tileH) / 2 : 0;
        const tileX = Math.floor((worldX + offsetX) / tileW);
        const tileY = Math.floor((-worldY + offsetY) / tileH);
        return [tileX, tileY];
      },
      tileToWorld: (tilemapId: string, tileX: number, tileY: number): [number, number] => {
        const tilemap = tilemapStates[tilemapId];
        const tileW = tilemap?.tileSize[0] ?? 32;
        const tileH = tilemap?.tileSize[1] ?? 32;
        const mapW = tilemap?.mapSize[0] ?? 0;
        const mapH = tilemap?.mapSize[1] ?? 0;
        const isCenter = tilemap?.origin === 'Center';
        const offsetX = isCenter ? (mapW * tileW) / 2 : 0;
        const offsetY = isCenter ? (mapH * tileH) / 2 : 0;
        const worldX = tileX * tileW - offsetX;
        const worldY = -(tileY * tileH - offsetY);
        return [worldX, worldY];
      },
      getMapSize: (tilemapId: string): [number, number] => {
        const tilemap = tilemapStates[tilemapId];
        return tilemap?.mapSize ?? [0, 0];
      },
      resize: (_tilemapId: string, _width: number, _height: number, _anchor = 'top-left') => {
        // The engine has no resize command — `resize_tilemap` was never in
        // `route_domain`, so this pushed a name `commands::dispatch` answers
        // `Unknown command` to, and `dispatchCommand` returns void, so nothing
        // ever said so. Throwing is the honest behaviour until the engine grows
        // a real arm: a script author sees the failure instead of a tilemap that
        // quietly never resizes (PF-1181).
        throw new Error(
          'forge.tilemap.resize is not supported: the engine has no tilemap resize command',
        );
      },
    },
    audio: {
      play: (eid: string) => {
        pendingCommands.push({ cmd: 'play_audio', entityId: eid });
        audioPlayingState.set(eid, true);
      },
      stop: (eid: string) => {
        pendingCommands.push({ cmd: 'stop_audio', entityId: eid });
        audioPlayingState.set(eid, false);
      },
      pause: (eid: string) => {
        pendingCommands.push({ cmd: 'pause_audio', entityId: eid });
        audioPlayingState.set(eid, false);
      },
      setVolume: (eid: string, volume: number) => {
        pendingCommands.push({ cmd: 'set_audio', entityId: eid, volume });
      },
      setPitch: (eid: string, pitch: number) => {
        pendingCommands.push({ cmd: 'set_audio', entityId: eid, pitch });
      },
      isPlaying: (eid: string) => {
        return audioPlayingState.get(eid) ?? false;
      },
      setBusVolume: (busName: string, volume: number) => {
        pendingCommands.push({ cmd: 'update_audio_bus', busName, volume });
      },
      muteBus: (busName: string, muted: boolean) => {
        pendingCommands.push({ cmd: 'update_audio_bus', busName, muted });
      },
      getBusVolume: (_busName: string) => {
        return 1.0;
      },
      isBusMuted: (_busName: string) => {
        return false;
      },
      addLayer: (eid: string, slotName: string, assetId: string, options?: {
        volume?: number; pitch?: number; loop?: boolean; spatial?: boolean; bus?: string;
      }) => {
        pendingCommands.push({
          cmd: 'audio_add_layer', entityId: eid, slotName, assetId,
          volume: options?.volume, pitch: options?.pitch, loop: options?.loop,
          spatial: options?.spatial, bus: options?.bus,
        });
      },
      removeLayer: (eid: string, slotName: string) => {
        pendingCommands.push({ cmd: 'audio_remove_layer', entityId: eid, slotName });
      },
      removeAllLayers: (eid: string) => {
        pendingCommands.push({ cmd: 'audio_remove_all_layers', entityId: eid });
      },
      crossfade: (fromEid: string, toEid: string, durationMs: number) => {
        pendingCommands.push({ cmd: 'audio_crossfade', fromEntityId: fromEid, toEntityId: toEid, durationMs });
      },
      playOneShot: (assetId: string, options?: {
        position?: [number, number, number]; bus?: string; volume?: number; pitch?: number;
      }) => {
        pendingCommands.push({
          cmd: 'audio_play_one_shot', assetId,
          position: options?.position, bus: options?.bus,
          volume: options?.volume, pitch: options?.pitch,
        });
      },
      fadeIn: (eid: string, durationMs: number) => {
        pendingCommands.push({ cmd: 'audio_fade_in', entityId: eid, durationMs });
      },
      fadeOut: (eid: string, durationMs: number) => {
        pendingCommands.push({ cmd: 'audio_fade_out', entityId: eid, durationMs });
      },
      setMusicIntensity: (level: number) => {
        pendingCommands.push({ cmd: 'set_music_intensity', intensity: level });
      },
      loadStems: (stems: Record<string, string>) => {
        pendingCommands.push({ cmd: 'set_music_stems', stems });
      },
      saveSnapshot: (name: string, crossfadeDurationMs?: number) => {
        pendingCommands.push({ cmd: 'audio_save_snapshot', name, crossfadeDurationMs: crossfadeDurationMs ?? 1000 });
      },
      loadSnapshot: (name: string, durationMs?: number) => {
        pendingCommands.push({ cmd: 'audio_load_snapshot', name, ...(durationMs !== undefined && { durationMs }) });
      },
      detectLoopPoints: async (assetId: string) => {
        return asyncRequest('audio', 'detectLoopPoints', { assetId });
      },
      getWaveform: async (assetId: string) => {
        return asyncRequest('audio', 'getWaveform', { assetId });
      },
    },

    // --- AI asset generation ---
    ai: {
      generateTexture: async (prompt: string, onProgress?: (p: number) => void) => {
        return asyncRequest('ai', 'generateTexture', { prompt }, onProgress ? (prog) => onProgress(prog.percent) : undefined);
      },
      generateModel: async (prompt: string, onProgress?: (p: number) => void) => {
        return asyncRequest('ai', 'generateModel', { prompt }, onProgress ? (prog) => onProgress(prog.percent) : undefined);
      },
      generateSound: async (prompt: string, onProgress?: (p: number) => void) => {
        return asyncRequest('ai', 'generateSound', { prompt }, onProgress ? (prog) => onProgress(prog.percent) : undefined);
      },
      generateVoice: async (text: string, onProgress?: (p: number) => void) => {
        return asyncRequest('ai', 'generateVoice', { prompt: text }, onProgress ? (prog) => onProgress(prog.percent) : undefined);
      },
      generateMusic: async (prompt: string, onProgress?: (p: number) => void) => {
        return asyncRequest('ai', 'generateMusic', { prompt }, onProgress ? (prog) => onProgress(prog.percent) : undefined);
      },
    },

    // --- Asset loading ---
    asset: {
      loadImage: async (url: string) => {
        return asyncRequest('asset', 'loadImage', { url });
      },
      loadModel: async (url: string) => {
        return asyncRequest('asset', 'loadModel', { url });
      },
    },

    // --- UI/HUD system ---
    ui: {
      showText: (id: string, text: string, x: number, y: number, options?: {
        fontSize?: number; color?: string;
      }) => {
        uiElements.set(id, {
          id, text, x, y,
          fontSize: options?.fontSize ?? 24,
          color: options?.color ?? 'white',
          visible: true,
        });
        uiDirty = true;
      },
      updateText: (id: string, text: string) => {
        const el = uiElements.get(id);
        if (el) {
          el.text = text;
          uiDirty = true;
        }
      },
      removeText: (id: string) => {
        uiElements.delete(id);
        uiDirty = true;
      },
      clear: () => {
        uiElements.clear();
        uiDirty = true;
      },

      // --- UI Builder screen management ---
      showScreen: (nameOrId: string) => {
        gameScreens.act('show', nameOrId);
      },
      hideScreen: (nameOrId: string) => {
        gameScreens.act('hide', nameOrId);
      },
      toggleScreen: (nameOrId: string) => {
        gameScreens.act('toggle', nameOrId);
      },
      isScreenVisible: (nameOrId: string) => {
        return gameScreens.isVisible(nameOrId);
      },
      hideAllScreens: () => {
        gameScreens.act('hide_all', '');
      },

      // --- UI Builder widget manipulation ---
      setWidgetText: (screen: string, widget: string, text: string) => {
        gameScreens.change({ action: 'set_text', screen, widget, text });
      },
      setWidgetVisible: (screen: string, widget: string, visible: boolean) => {
        gameScreens.change({ action: 'set_visible', screen, widget, visible });
      },
      setWidgetStyle: (screen: string, widget: string, style: Record<string, unknown>) => {
        gameScreens.change({ action: 'set_style', screen, widget, style });
      },
      getWidgetValue: (screen: string, widget: string) => {
        return gameScreens.valueOf(screen, widget);
      },
      onButton: (functionName: string, callback: () => void) => {
        const callbacks = buttonCallbacks.get(functionName) ?? new Map<string, () => void>();
        register(scriptEntityId, callbacks, scriptEntityId, callback);
        if (callbacks.size > 0) buttonCallbacks.set(functionName, callbacks);
      },
    },

    // --- Camera control ---
    camera: {
      follow: (eid: string, offset?: [number, number, number]) => {
        pendingCommands.push({
          cmd: 'camera_follow',
          entityId: eid,
          offset: offset ?? [0, 2, -5],
        });
      },
      stopFollow: () => {
        pendingCommands.push({ cmd: 'camera_stop_follow' });
      },
      setMode: (mode: string) => {
        (self as unknown as Worker).postMessage({ type: 'camera_set_mode', mode });
      },
      setTarget: (eid: string) => {
        (self as unknown as Worker).postMessage({ type: 'camera_set_target', entityId: eid });
      },
      shake: (intensity: number, duration: number) => {
        (self as unknown as Worker).postMessage({ type: 'camera_shake', intensity, duration });
      },
      getMode: () => {
        // Sync access from shared state
        return _sharedState.cameraMode || 'thirdPersonFollow';
      },
      setProperty: (property: string, value: number) => {
        (self as unknown as Worker).postMessage({ type: 'camera_set_property', property, value });
      },
    },

    // --- Dialogue control ---
    dialogue: {
      start: (treeId: string) => {
        (self as unknown as Worker).postMessage({ type: 'dialogue_start', treeId });
      },
      isActive: () => {
        return !!_sharedState.dialogueActive;
      },
      end: () => {
        (self as unknown as Worker).postMessage({ type: 'dialogue_end' });
      },
      advance: () => {
        (self as unknown as Worker).postMessage({ type: 'dialogue_advance' });
      },
      skip: () => {
        (self as unknown as Worker).postMessage({ type: 'dialogue_skip' });
      },
      setVariable: (treeId: string, key: string, value: unknown) => {
        dialogueSets += 1;
        (self as unknown as Worker).postMessage({ type: 'dialogue_set_variable', treeId, key, value, count: dialogueSets });
        // Here too, so that the script can read back what it has just set. The main thread
        // refuses the same two, a tree that does not exist and `__proto__`. If it refuses
        // anything else, it sends the old value back.
        if (typeof key === 'string' && Object.hasOwn(dialogueVariables, treeId) && key !== '__proto__') {
          dialogueVariables[treeId][key] = value;
          unseenDialogueSets.set(JSON.stringify([treeId, key]), { treeId, key, value, count: dialogueSets });
        }
      },
      getVariable: (treeId: string, key: string) => {
        const variables = Object.hasOwn(dialogueVariables, treeId) ? dialogueVariables[treeId] : {};
        return Object.hasOwn(variables, key) ? variables[key] : undefined;
      },
      onStart: (callback: (treeId: string) => void) => {
        register(scriptEntityId, dialogueStartCallbacks, scriptEntityId, callback);
      },
      onEnd: (callback: () => void) => {
        register(scriptEntityId, dialogueEndCallbacks, scriptEntityId, callback);
      },
      onChoice: (callback: (choiceId: string, choiceText: string) => void) => {
        register(scriptEntityId, dialogueChoiceCallbacks, scriptEntityId, callback);
      },
    },

    // --- Game flow control (win / score) ---
    game: {
      /** Declare the game won — sets the win state and fires all onWin handlers. */
      win: () => {
        (self as unknown as Worker).postMessage({ type: 'game_win' });
      },
      /** Set the player's score. Mirrored to the editor store for the HUD. */
      setScore: (score: number) => {
        gameScore = score;
        (self as unknown as Worker).postMessage({ type: 'game_set_score', score });
      },
      /** Get the current score. */
      getScore: () => gameScore,
      /** Register a callback fired once when the game is won (any source). */
      onWin: (callback: () => void) => {
        register(scriptEntityId, gameWinCallbacks, scriptEntityId, callback);
      },
    },

    // --- Leaderboard (async — published-game score submission / reads) ---
    // Routed through the 'leaderboard' async channel. The handler
    // (leaderboardChannel.ts) rejects with a clear reason when there is no
    // published-game identity (e.g. in-editor test play), so a script's catch
    // block sees that message rather than a silent no-op.
    leaderboard: {
      submit: (
        name: string,
        playerName: string,
        score: number,
        metadata?: Record<string, unknown>,
      ) => asyncRequest('leaderboard', 'submit', { name, playerName, score, metadata }),
      getTop: (name: string, limit?: number) =>
        asyncRequest('leaderboard', 'getTop', { name, limit }),
    },

    // --- Internationalization (synchronous — resolved against locale bundles) ---
    // No engine command and no worker-boundary round-trip: bundles are shipped
    // in the 'init' message and resolved in-worker, so `t` is a plain string
    // lookup usable in tight per-frame code.
    i18n: {
      t: (stringId: string, defaultText: string): string => {
        const translated = localeBundles[activeLocale]?.translations?.[stringId];
        return typeof translated === 'string' ? translated : defaultText;
      },
      setLocale: (locale: string): void => {
        activeLocale = locale;
      },
      getLocale: (): string => activeLocale,
      getAvailableLocales: (): string[] => Object.keys(localeBundles),
    },

    // --- Sprite animation control ---
    sprite: {
      playAnimation: (eid: string, clipName: string) => {
        pendingCommands.push({ cmd: 'play_sprite_animation', entityId: eid, clipName });
      },
      stopAnimation: (eid: string) => {
        pendingCommands.push({ cmd: 'stop_sprite_animation', entityId: eid });
      },
      setAnimSpeed: (eid: string, speed: number) => {
        pendingCommands.push({ cmd: 'set_sprite_anim_speed', entityId: eid, speed });
      },
      setAnimParam: (eid: string, paramName: string, value: number | boolean) => {
        pendingCommands.push({ cmd: 'set_sprite_anim_param', entityId: eid, paramName, value });
      },
      getCurrentFrame: (eid: string) => {
        return entityInfos[eid]?.currentFrame ?? 0;
      },
    },

    // --- Skeletal 2D animation control (old namespace - for compatibility) ---
    skeleton: {
      addBone: (eid: string, bone: Partial<{ name: string; parentBone: string | null; position: [number, number]; rotation: number; length: number }>) => {
        pendingCommands.push({
          cmd: 'add_bone2d',
          entityId: eid,
          name: bone.name ?? 'bone',
          parent_bone: bone.parentBone ?? null,
          position: bone.position ?? [0, 0],
          rotation: bone.rotation ?? 0,
          length: bone.length ?? 50,
        });
      },
      removeBone: (eid: string, boneName: string) => {
        pendingCommands.push({ cmd: 'remove_bone2d', entityId: eid, bone_name: boneName });
      },
      updateBone: (eid: string, boneName: string, updates: Partial<{ position: [number, number]; rotation: number; scale: [number, number]; length: number }>) => {
        pendingCommands.push({
          cmd: 'update_bone2d',
          entityId: eid,
          bone_name: boneName,
          ...updates,
        });
      },
      getBones: (eid: string) => {
        const skeleton = skeletonStates[eid];
        if (!skeleton?.bones) return null;
        return skeleton.bones.map(b => ({
          name: b.name,
          parentBone: b.parentBone,
          position: b.localPosition,
          rotation: b.localRotation,
          scale: b.localScale,
          length: b.length,
        }));
      },
      playAnimation: (eid: string, animName: string, options?: { loop?: boolean; speed?: number; crossfade?: number }) => {
        pendingCommands.push({
          cmd: 'play_skeletal_animation2d',
          entityId: eid,
          anim_name: animName,
          loop: options?.loop ?? true,
          speed: options?.speed ?? 1.0,
          crossfade: options?.crossfade ?? 0.0,
        });
      },
      setSkin: (eid: string, skinName: string) => {
        pendingCommands.push({ cmd: 'set_skeleton2d_skin', entityId: eid, skin_name: skinName });
      },
      getSkin: (eid: string) => {
        const skeleton = skeletonStates[eid];
        return skeleton?.activeSkin ?? null;
      },
    },

    // --- Skeletal 2D animation control (new namespace) ---
    skeleton2d: {
      createSkeleton: (eid: string) => {
        pendingCommands.push({ cmd: 'create_skeleton2d', entityId: eid });
      },
      addBone: (eid: string, boneName: string, parentBone: string | null, x: number, y: number, rotation: number, length: number) => {
        pendingCommands.push({ cmd: 'add_bone2d', entityId: eid, boneName, parentBone, positionX: x, positionY: y, rotation, length });
      },
      removeBone: (eid: string, boneName: string) => {
        pendingCommands.push({ cmd: 'remove_bone2d', entityId: eid, boneName });
      },
      updateBone: (eid: string, boneName: string, x: number, y: number, rotation: number, length: number) => {
        pendingCommands.push({ cmd: 'update_bone2d', entityId: eid, boneName, positionX: x, positionY: y, rotation, length });
      },
      setSkin: (eid: string, skinName: string) => {
        pendingCommands.push({ cmd: 'set_skeleton2d_skin', entityId: eid, skinName });
      },
      playAnimation: (eid: string, animationName: string) => {
        pendingCommands.push({ cmd: 'play_skeletal_animation2d', entityId: eid, animationName });
      },
      getBones: (eid: string) => {
        const skeleton = skeletonStates[eid];
        if (!skeleton?.bones) return null;
        return skeleton.bones.map(b => ({
          name: b.name,
          parentBone: b.parentBone,
          x: b.localPosition[0],
          y: b.localPosition[1],
          rotation: b.localRotation,
          scale: b.localScale,
          length: b.length,
        }));
      },
    },

    time: {
      get delta() { return timeData.delta; },
      get elapsed() { return timeData.elapsed; },
    },
    state: {
      get: (key: string) => sharedState[key],
      set: (key: string, value: unknown) => { sharedState[key] = value; },
    },
    screen: {
      get orientation() {
        return 'landscape-primary'; // Workers can't access screen orientation
      },
    },

    // ─── Async Channel Protocol (internal bridge) ─────────────────
    __asyncRequest: (
      channel: string,
      method: string,
      args: unknown,
      onProgress?: (progress: { percent: number; message?: string }) => void,
    ) => asyncRequest(channel, method, args, onProgress),
  };
}

// SHADOWED_GLOBALS imported from './sandboxGlobals' — shared with tests.

// ─── Resource Limits ────────────────────────────────────────────
// These constants cap per-frame execution time and heap growth.
// Tests may override them by posting a 'set_limits' message before 'init'.

const SCRIPT_MEMORY_LIMIT_MB = 50;
const SCRIPT_FRAME_TIME_WARN_MS = 16;

let memoryLimitMb = SCRIPT_MEMORY_LIMIT_MB;
let frameTimeWarnMs = SCRIPT_FRAME_TIME_WARN_MS;

/**
 * Returns current JS heap usage in MB using the Chrome-only
 * `performance.memory` API when available.  Returns -1 if the
 * API is not present (Firefox / Safari / Node test environment).
 */
function getHeapUsedMb(): number {
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  if (mem) {
    return mem.usedJSHeapSize / (1024 * 1024);
  }
  return -1;
}

/**
 * Posts a memory_limit_exceeded error and clears all script instances
 * so subsequent ticks are no-ops.
 */
function terminateDueToMemory(heapMb: number) {
  (self as unknown as Worker).postMessage({
    type: 'error',
    entityId: '',
    line: 0,
    message: `Script memory limit exceeded: ${heapMb.toFixed(1)} MB used (limit: ${memoryLimitMb} MB). Scripts terminated.`,
  });
  removeScripts(scripts.map((script) => script.entityId));
}

// ─── Infinite Loop Watchdog ──────────────────────────────────────
const DEFAULT_LOOP_ITERATION_LIMIT = 1_000_000;
let loopIterationLimit = DEFAULT_LOOP_ITERATION_LIMIT;
/** A start that takes longer is reported. It runs only once, so it is not stopped for that. */
const ON_START_WARN_MS = 1000;
const DEFAULT_ON_DESTROY_TIMEOUT_MS = 1000;
let onStartWarnMs = ON_START_WARN_MS;
let onDestroyTimeoutMs = DEFAULT_ON_DESTROY_TIMEOUT_MS;


function compileScript(entityId_: string, source: string): ScriptInstance {
  const forge = buildForgeApi(entityId_);
  const instance: ScriptInstance = { entityId: entityId_ };

  if (typeof source !== 'string') {
    (self as unknown as Worker).postMessage({ type: 'error', entityId: entityId_, line: 0, message: `Compilation error: script source must be a string` });
    return instance;
  }
  const sourceByteLength = new TextEncoder().encode(source).length;
  if (sourceByteLength > MAX_SCRIPT_SOURCE_BYTES) {
    (self as unknown as Worker).postMessage({ type: 'error', entityId: entityId_, line: 0, message: `Compilation error: script source exceeds maximum allowed size` });
    return instance;
  }

  try {
    // Inject loop guards before compilation to catch infinite loops at the source level.
    // PF-589: guardVarNames lets us generate a __resetGuards() function so that each
    // entry-point call (onStart, onUpdate, onDestroy) starts with all counters at 0,
    // preventing legitimate loops from accumulating iterations across frames.
    const { source: guardedSource, guardVarNames } = injectLoopGuards(source);
    const resetBody = guardVarNames.length > 0
      ? guardVarNames.map(v => v + '=0;').join('')
      : '';
    const resetFn = resetBody ? 'function __resetGuards(){' + resetBody + '}' : 'function __resetGuards(){}';
    // CodeQL js/code-injection reports here, and the report is CORRECT: `source`
    // is attacker-reachable (a published game's scriptData.source is copied
    // verbatim into a remixer's project — see #9455) and reaches a Function()
    // constructor. This is not a false positive and must not be annotated as
    // one. The alert is dismissed in the GitHub UI as an accepted risk tracked
    // at #8700 (Realms-style isolation), NOT here: GitHub does not honour
    // `lgtm[...]` or `codeql[...]` comments unless the language's
    // AlertSuppression.ql is run alongside the analysis and its SARIF
    // `suppressions` fed to dismiss-alerts (github/codeql#11427). Two such
    // comments sat on these lines for months doing nothing.
    //
    // What actually constrains a script today — defence in depth, NOT a
    // security boundary:
    //   1. global shadowing        — SHADOWED_GLOBALS, sandboxGlobals.ts
    //   2. capability revocation   — revokeNetworkGlobalsIfWorker(), above
    //   3. command allowlist       — scriptAllowlist.ts, enforced main-thread
    //                                in scriptRunner.ts
    //   4. per-frame command cap   — MAX_COMMANDS_PER_FRAME, scriptLimits.ts,
    //                                enforced again main-thread
    //   5. loop watchdog           — injectLoopGuards(), loopGuards.ts
    //   6. source size cap         — MAX_SCRIPT_SOURCE_BYTES, above
    // There is no general rate limiter: only commands and forge.dialogue calls
    // are limited. Shadowing does not survive the
    // constructor chain — `(0).constructor.constructor('return fetch')()` still
    // resolves, as sandboxGlobals.ts states and scriptSandbox.test.ts pins.
    // See SEC-2 (Script Sandbox Hardening) in CLAUDE.md.
    const sandboxCtor = Function;
    const fn = sandboxCtor(
      'forge', 'entityId', '__loopLimit',
      ...SHADOWED_GLOBALS,
      `
      ${guardedSource}
      ${resetFn}
      return {
        onStart: typeof onStart === 'function' ? function(){__resetGuards();onStart();} : undefined,
        onUpdate: typeof onUpdate === 'function' ? function(dt){__resetGuards();onUpdate(dt);} : undefined,
        onDestroy: typeof onDestroy === 'function' ? function(){__resetGuards();onDestroy();} : undefined,
      };
      `
    );
    const result = fn(forge, entityId_, loopIterationLimit, ...SHADOWED_GLOBALS.map(() => undefined));
    instance.onStart = result.onStart;
    instance.onUpdate = result.onUpdate;
    instance.onDestroy = result.onDestroy;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    (self as unknown as Worker).postMessage({ type: 'error', entityId: entityId_, line: 0, message: `Compilation error: ${msg}` });
  }

  return instance;
}

/** Commands sent since the last tick began. All flushes share the limit, callbacks included. */
let commandsThisTick = 0;

/**
 * Says that a tick returned. The runner arms a 5 s watchdog on every tick and
 * clears it only when the worker posts something, so a script that never
 * calls forge.* made every tick silent and Play stopped as a "possible
 * infinite loop" (#10286). A tick that never returns still posts nothing,
 * which is exactly what the watchdog is there to catch. The runner also counts
 * it: a worker that is behind may still use the limits of the ticks it owes.
 */
function postTickDone() {
  (self as unknown as Worker).postMessage({ type: 'tick_done' });
}

function flushCommands() {
  const left = Math.max(MAX_COMMANDS_PER_FRAME - commandsThisTick, 0);
  commandsThisTick += pendingCommands.length;
  if (pendingCommands.length > left) {
    (self as unknown as Worker).postMessage({
      type: 'error', entityId: '', line: 0,
      message: `Command limit exceeded (${commandsThisTick}/${MAX_COMMANDS_PER_FRAME} per frame). Extra commands dropped.`,
    });
    pendingCommands = pendingCommands.slice(0, left);
  }
  if (pendingCommands.length > 0) {
    (self as unknown as Worker).postMessage({ type: 'commands', commands: pendingCommands });
    pendingCommands = [];
  }
  if (uiDirty) {
    (self as unknown as Worker).postMessage({
      type: 'ui',
      elements: Array.from(uiElements.values()),
    });
    uiDirty = false;
  }
  gameScreens.flush();
}

self.onmessage = (e: MessageEvent) => {
  const msg = e.data;

  switch (msg.type) {
    case 'init': {
      // Initialize scripts
      scripts = [];
      sharedState = Object.create(null);
      spawnCounter = 0;
      clearPendingAsyncRequests('Script re-initialized');
      entityStates = msg.entities ?? {};
      entityInfos = msg.entityInfos ?? {};
      currentInput = msg.inputState ?? { pressed: {}, justPressed: {}, justReleased: {}, axes: {} };
      tilemapStates = msg.tilemapStates ?? {};
      skeletonStates = msg.skeletonStates ?? {};
      physics2dVelocities = msg.physics2dVelocities ?? {};
      groundedStates = msg.groundedStates ?? {};
      prevEntityStates = {};
      missingBodies.clear();
      // Main thread passes touch capability so the worker doesn't need navigator access
      isTouchDeviceFlag = typeof msg.isTouchDevice === 'boolean' ? msg.isTouchDevice : false;
      // Localization bundles + the locale forge.i18n should resolve against.
      // previewLocale wins when set (matches the editor's own resolveString),
      // else the project source locale, else 'en'.
      localeBundles = (msg.locales as Record<string, LocaleBundle>) || {};
      {
        const src = typeof msg.sourceLocale === 'string' && msg.sourceLocale ? msg.sourceLocale : 'en';
        activeLocale =
          typeof msg.previewLocale === 'string' && msg.previewLocale ? msg.previewLocale : src;
      }
      uiElements.clear();
      uiDirty = false;
      resetDialogue(msg.dialogueVariables);
      buttonCallbacks.clear();
      gameScreens.reset(msg.ui);
      removedScripts.clear();
      slowScripts.reset();
      commandsThisTick = 0;

      for (const s of msg.scripts) {
        if (!s.enabled) continue;
        const instance = compileScript(s.entityId, s.source);
        scripts.push(instance);
      }

      // Call onStart on all scripts with watchdog
      pendingCommands = [];
      const startScriptsToRemove: string[] = [];
      for (const script of scripts) {
        if (script.onStart) {
          const hookStart = performance.now();
          try {
            script.onStart();
          } catch (err) {
            const msg_ = err instanceof Error ? err.message : String(err);
            if (msg_.includes('Infinite loop detected')) {
              (self as unknown as Worker).postMessage({ type: 'script_timeout', entityId: script.entityId, hookName: 'onStart', message: msg_ });
              startScriptsToRemove.push(script.entityId);
            } else {
              (self as unknown as Worker).postMessage({ type: 'error', entityId: script.entityId, line: 0, message: `onStart error: ${msg_}` });
            }
          }
          const hookElapsed = performance.now() - hookStart;
          if (hookElapsed > onStartWarnMs && !startScriptsToRemove.includes(script.entityId)) {
            // It has ended, and it does not run again.
            (self as unknown as Worker).postMessage({ type: 'log', level: 'warn', entityId: script.entityId, message: `onStart took ${Math.round(hookElapsed)} ms. Until it ends, the game does not respond.` });
          }
        }
      }
      if (startScriptsToRemove.length > 0) {
        removeScripts(startScriptsToRemove);
      }

      flushCommands();
      // Always say that init finished, even when no script called forge.* and
      // nothing above posted. In the sandboxed-origin transport the frame
      // decides whether a later uncaught error is a BOOT failure ("this browser
      // can't run scripts", Play stops) or a RUNTIME one by whether the worker
      // has posted anything yet (`started` in SANDBOX_BOOTSTRAP). Without this,
      // a quiet script that throws from a timer reads as a browser that refused
      // the worker. The runner ignores the message; it is not a command.
      (self as unknown as Worker).postMessage({ type: 'init_done' });
      break;
    }

    case 'tick': {
      commandsThisTick = 0;
      judgeSlowScripts();
      gameScreens.nextFrame();
      // Process async responses before running scripts (so promises resolve)
      if (msg.asyncResponses) {
        processAsyncResponses(msg.asyncResponses);
      }

      timeData.delta = msg.dt ?? 0;
      timeData.elapsed = msg.elapsed ?? 0;

      // Delta encoding support: if entitiesDelta is present, apply it to
      // the current entityStates to reconstruct the full state. This avoids
      // serializing the entire scene every frame.
      let newEntities: Record<string, EntityState>;
      if (msg.entitiesDelta) {
        const delta = msg.entitiesDelta as {
          changed: Record<string, Record<string, unknown>>;
          removed: string[];
          isKeyframe: boolean;
        };
        if (delta.isKeyframe) {
          // Keyframe: changed contains the full state
          newEntities = Object.assign(Object.create(null), delta.changed) as Record<string, EntityState>;
        } else {
          // Incremental delta: apply changes to current state
          newEntities = Object.assign(Object.create(null), entityStates) as Record<string, EntityState>;
          for (const eid of delta.removed) {
            delete newEntities[eid];
          }
          for (const [eid, components] of Object.entries(delta.changed)) {
            if (!Object.hasOwn(newEntities, eid)) {
              newEntities[eid] = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
            }
            newEntities[eid] = { ...newEntities[eid], ...components } as EntityState;
          }
        }
      } else {
        newEntities = msg.entities ?? {};
      }

      // Apply entityInfos delta if present
      if (msg.entityInfosDelta) {
        const delta = msg.entityInfosDelta as {
          changed: Record<string, Record<string, unknown>>;
          removed: string[];
          isKeyframe: boolean;
        };
        if (delta.isKeyframe) {
          entityInfos = Object.assign(Object.create(null), delta.changed) as Record<string, EntityInfo>;
        } else {
          const updated = Object.assign(Object.create(null), entityInfos) as Record<string, EntityInfo>;
          for (const eid of delta.removed) {
            delete updated[eid];
          }
          for (const [eid, components] of Object.entries(delta.changed)) {
            if (!Object.hasOwn(updated, eid)) {
              // 0, not a guess: an entity first seen through a delta has no
              // collider information here, and 0 makes `isGrounded` cast from
              // the transform origin rather than from a made-up offset.
              updated[eid] = { name: '', type: 'unknown', colliderRadius: 0.5, collider2dHalfHeight: 0 };
            }
            updated[eid] = { ...updated[eid], ...components } as EntityInfo;
          }
          entityInfos = updated;
        }
      } else if (msg.entityInfos) {
        entityInfos = msg.entityInfos;
      }

      // Estimate 2D velocities from position deltas when engine doesn't provide them
      if (timeData.delta > 0) {
        const newVelocities: Record<string, Physics2dVelocityState> = Object.create(null);
        const invDt = 1 / timeData.delta;
        for (const [eid, state] of Object.entries(newEntities) as [string, EntityState][]) {
          const prev = Object.hasOwn(prevEntityStates, eid) ? prevEntityStates[eid] : undefined;
          if (prev) {
            newVelocities[eid] = {
              velocity: [
                (state.position[0] - prev.position[0]) * invDt,
                (state.position[1] - prev.position[1]) * invDt,
              ],
              angularVelocity: (state.rotation[2] - prev.rotation[2]) * invDt,
            };
          }
        }
        // Use engine-provided velocities if available, otherwise use estimated
        // Check for undefined specifically since an empty {} is truthy but contains no data
        physics2dVelocities = msg.physics2dVelocities !== undefined && Object.keys(msg.physics2dVelocities).length > 0
          ? msg.physics2dVelocities
          : newVelocities;
      }
      prevEntityStates = Object.assign(Object.create(null), newEntities);

      entityStates = newEntities;
      // entityInfos already updated above (delta or full)
      currentInput = msg.inputState ?? currentInput;
      if (msg.tilemapStates) tilemapStates = msg.tilemapStates;
      if (msg.groundedStates) groundedStates = msg.groundedStates;
      if (msg.skeletonStates) skeletonStates = msg.skeletonStates;

      // Sync audio playing state from main thread (authoritative source)
      // Clear stale entries first so destroyed instances don't persist as "playing"
      if (msg.audioPlayingStates) {
        audioPlayingState.clear();
        for (const [eid, playing] of Object.entries(msg.audioPlayingStates)) {
          audioPlayingState.set(eid, playing as boolean);
        }
      }

      // Memory guard — check once per tick before running scripts
      const heapMb = getHeapUsedMb();
      if (heapMb >= 0 && heapMb > memoryLimitMb) {
        terminateDueToMemory(heapMb);
        flushCommands();
        postTickDone();
        break;
      }

      pendingCommands = [];
      const scriptsToRemove: string[] = [];
      for (const script of scripts) {
        if (script.onUpdate) {
          if (runLimited(script.entityId, 'onUpdate', () => script.onUpdate!(timeData.delta))) scriptsToRemove.push(script.entityId);
        }
      }
      if (scriptsToRemove.length > 0) {
        removeScripts(scriptsToRemove);
      }

      flushCommands();
      postTickDone();
      break;
    }

    case 'stop': {
      clearPendingAsyncRequests('Script execution stopped');
      for (const script of scripts) {
        if (script.onDestroy) {
          const destroyStart = performance.now();
          let destroyHandled = false;
          try {
            script.onDestroy();
          } catch (err) {
            const msg_ = err instanceof Error ? err.message : String(err);
            if (msg_.includes('Infinite loop detected')) {
              (self as unknown as Worker).postMessage({ type: 'script_timeout', entityId: script.entityId, hookName: 'onDestroy', message: msg_ });
              destroyHandled = true;
            } else {
              (self as unknown as Worker).postMessage({ type: 'error', entityId: script.entityId, line: 0, message: `onDestroy error: ${msg_}` });
            }
          }
          const destroyElapsed = performance.now() - destroyStart;
          if (!destroyHandled && destroyElapsed > onDestroyTimeoutMs) {
            (self as unknown as Worker).postMessage({ type: 'script_timeout', entityId: script.entityId, hookName: 'onDestroy', message: `onDestroy exceeded timeout: ${destroyElapsed.toFixed(1)} ms (limit: ${onDestroyTimeoutMs} ms). Script terminated.` });
          }
        }
      }
      scripts = [];
      sharedState = Object.create(null);
      collisionEnterCallbacks.clear();
      collisionExitCallbacks.clear();
      // The 2D callbacks live on `self` as plain ARRAYS, not per-entity maps,
      // so nothing overwrites a stale registration the way re-registering an
      // entity's 3D callback does: they only grow. Left uncleared, one
      // collision fired every 2D handler N+1 times after N restarts, silently
      // multiplying whatever the game counts -- score, lives, pickups.
      (self as unknown as Record<string, unknown>).__collision2dEnterCallbacks = [];
      (self as unknown as Record<string, unknown>).__collision2dExitCallbacks = [];
      gameWinCallbacks.clear();
      buttonCallbacks.clear();
      gameScreens.reset();
      resetDialogue();
      gameScore = 0;
      // Send final UI clear
      (self as unknown as Worker).postMessage({ type: 'ui', elements: [] });
      break;
    }

    case 'COLLISION_EVENT': {
      const { entityA, entityB, started } = msg;
      const callbacks = started ? collisionEnterCallbacks : collisionExitCallbacks;
      // Fire callback for entityA if registered
      const cbA = callbacks.get(entityA);
      if (cbA) runCallback(cbA, 'Collision', entityB);
      // Fire callback for entityB if registered
      const cbB = callbacks.get(entityB);
      if (cbB) runCallback(cbB, 'Collision', entityA);

      // THE 2D CALLBACKS TOO. `forge.physics2d.onCollisionEnter` /
      // `onCollisionExit` push into these global arrays, and nothing read them
      // — registered, never invoked, so every 2D collision handler a creator
      // wrote silently did nothing (found in review). That is the no-error,
      // no-effect pair this repo keeps finding: the API exists, the callback
      // is accepted, and the game just never responds to a collision.
      //
      // They are GLOBAL rather than per-entity, which is the shape the 2D API
      // documents, so each collision fires them once per participant — the
      // handler sees `entityId` as the entity it is reasoning about and
      // `otherEntityId` as what it hit, in both directions, exactly as the
      // per-entity 3D callbacks above behave.
      const key2d = started ? '__collision2dEnterCallbacks' : '__collision2dExitCallbacks';
      const cbs2d = ((self as unknown as Record<string, unknown>)[key2d] as
        Array<(event: { entityId: string; otherEntityId: string; otherEntityName: string }) => void>) || [];
      if (cbs2d.length > 0) {
        // A COPY, because a handler may unsubscribe itself: the unsubscribe
        // splices the live array, which would skip the next callback mid-loop.
        for (const [selfId, otherId] of [[entityA, entityB], [entityB, entityA]] as const) {
          for (const cb2d of [...cbs2d]) {
            runCallback(cb2d, 'Collision', {
              entityId: selfId,
              otherEntityId: otherId,
              // Resolved from the worker's own snapshot rather than invented.
              // An entity the worker has not seen yet yields '', which is
              // honest — the id is always right, the name is best effort.
              otherEntityName: entityInfos[otherId]?.name ?? '',
            });
          }
        }
      }
      // As in GAME_EVENT: the next tick would drop them.
      flushCommands();
      break;
    }

    case 'GAME_EVENT': {
      // Engine- or script-driven game events forwarded from the main thread.
      // Currently only `game_win` is surfaced to scripts (via forge.game.onWin).
      const eventName = msg.eventName;
      if (eventName === 'game_win') {
        runCallbacks(gameWinCallbacks, 'onWin');
      }
      // A tick starts with an empty queue, so what the callbacks asked for has to go now.
      flushCommands();
      break;
    }

    case 'DIALOGUE_EVENT': {
      const { event } = msg;
      if (event.type === 'start') {
        _sharedState.dialogueActive = true;
        runCallbacks(dialogueStartCallbacks, 'dialogue.onStart', event.treeId);
      } else if (event.type === 'end') {
        _sharedState.dialogueActive = false;
        runCallbacks(dialogueEndCallbacks, 'dialogue.onEnd');
      } else if (event.type === 'choice') {
        runCallbacks(dialogueChoiceCallbacks, 'dialogue.onChoice', event.choiceId, event.choiceText);
      }
      flushCommands();
      break;
    }

    case 'UI_SCREENS': {
      gameScreens.takeVisible(msg.visible, msg.seen, msg.provided);
      break;
    }

    case 'UI_WRITE': {
      sharedState[msg.key] = msg.value;
      gameScreens.taken(msg.count, msg.key, msg.value);
      gameScreens.flush();
      break;
    }

    case 'UI_BUTTON': {
      gameScreens.taken(msg.count);
      const callbacks = buttonCallbacks.get(msg.functionName);
      if (callbacks) {
        for (const { entityId } of [...scripts]) {
          const callback = callbacks.get(entityId);
          if (callback) runCallback(callback, 'ui.onButton');
        }
      } else gameScreens.warnOnce(`A button calls "${msg.functionName}", but no script has forge.ui.onButton for that name.`);
      flushCommands();
      break;
    }

    case 'DIALOGUE_VARIABLES': {
      takeDialogueVariables(msg.changed, msg.replace, msg.seen);
      break;
    }

    case 'scene_info': {
      (self as unknown as Record<string, unknown>).__currentScene = msg.currentScene;
      (self as unknown as Record<string, unknown>).__allSceneNames = msg.allSceneNames;
      break;
    }

    case 'set_limits': {
      // Allows tests (and advanced tooling) to override resource limits at runtime.
      if (typeof msg.memoryLimitMb === 'number') memoryLimitMb = msg.memoryLimitMb;
      if (typeof msg.frameTimeWarnMs === 'number') frameTimeWarnMs = msg.frameTimeWarnMs;
      if (typeof msg.loopIterationLimit === 'number') loopIterationLimit = msg.loopIterationLimit;
      if (typeof msg.onStartWarnMs === 'number') onStartWarnMs = msg.onStartWarnMs;
      if (typeof msg.onDestroyTimeoutMs === 'number') onDestroyTimeoutMs = msg.onDestroyTimeoutMs;
      break;
    }
  }
};
