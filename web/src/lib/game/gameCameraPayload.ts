/**
 * Wire contract for the engine's `set_game_camera` command and its
 * `GAME_CAMERA_CHANGED` / `QUERY_GAME_CAMERA` events.
 *
 * The store's {@link GameCameraData} is an *authoring* vocabulary — "distance",
 * "height", "smoothing" — chosen because that is what the inspector labels read.
 * The engine speaks a different one: `GameCameraMode::from_flat`
 * (engine/src/core/game_camera.rs) reads `offset`, `damping`, `eyeHeight`,
 * `mouseSensitivity`, `zOffset`, `height`, `radius`, `autoRotateSpeed`.
 *
 * There is ZERO name overlap between the two beyond `mode`, so spreading a
 * `GameCameraData` into the dispatch — `{ entityId, ...data }` — sent the engine
 * nothing it could read. `serde` mapped every unknown key to `None` and the camera
 * silently took its defaults. `dispatchCommand` returns `void`, so no exception,
 * no log, and no failing test ever surfaced it (the PF-1097/PF-1109/PF-1111/
 * PF-1115/PF-1118 defect class).
 *
 * This module owns BOTH directions of that translation, so the two vocabularies
 * meet in exactly one place:
 *   - {@link buildSetGameCameraPayload} — authoring → engine wire (every dispatch)
 *   - {@link parseGameCameraWire}       — engine wire → authoring (every event)
 */

import type { GameCameraData, GameCameraMode } from '@/stores/slices/types';

/**
 * Every field the engine's flat wire form accepts, across all six modes.
 *
 * Mirrors `GameCameraMode::from_flat` / `to_flat`. Listed in full — including the
 * parameters no UI exposes yet — because this type is what documents the contract;
 * {@link buildSetGameCameraPayload} emits only the subset {@link GameCameraData}
 * can express.
 */
export interface GameCameraWireParams {
  /** thirdPersonFollow: camera offset from the target, engine default `[0, 2, -5]`. */
  offset?: [number, number, number];
  /** thirdPersonFollow / sideScroller / topDown: follow damping, engine default 5. */
  damping?: number;
  minDistance?: number;
  maxDistance?: number;
  lookAtTarget?: boolean;
  collisionAvoidance?: boolean;
  /** firstPerson: eye height above the target, engine default 1.7. */
  eyeHeight?: number;
  /** firstPerson: DEGREES of rotation per pixel of mouse delta, engine default 0.1. */
  mouseSensitivity?: number;
  fov?: number;
  pitchClamp?: [number, number];
  /** sideScroller: camera distance along Z, engine default 10. */
  zOffset?: number;
  followY?: boolean;
  yBounds?: [number, number];
  /** topDown: camera height above the target, engine default 15. */
  height?: number;
  followRotation?: boolean;
  lookAt?: [number, number, number];
  /** orbital: orbit radius, engine default 8. */
  radius?: number;
  autoRotate?: boolean;
  /** orbital: degrees per second, engine default 15. */
  autoRotateSpeed?: number;
}

/**
 * The value shape the engine reads for each wire parameter.
 *
 * `satisfies Record<keyof GameCameraWireParams, WireShape>` makes this complete
 * in both directions, so a parameter cannot be added to the wire interface
 * without declaring how to validate it. That matters because this table — not
 * the interface, which is erased — is what the round-trip preservation below
 * checks values against, and what the Rust-source pin in
 * `__tests__/gameCameraPayload.test.ts` compares `from_flat` against. Before it
 * existed, nothing required a `flat_f32(params, "newKey", …)` added to a Rust
 * arm to have any TypeScript counterpart at all: the completeness checks in this
 * module all ran TS→TS.
 */
const WIRE_PARAM_SHAPES = {
  offset: 'vec3',
  damping: 'number',
  minDistance: 'number',
  maxDistance: 'number',
  lookAtTarget: 'bool',
  collisionAvoidance: 'bool',
  eyeHeight: 'number',
  mouseSensitivity: 'number',
  fov: 'number',
  pitchClamp: 'pair',
  zOffset: 'number',
  followY: 'bool',
  yBounds: 'pair',
  height: 'number',
  followRotation: 'bool',
  lookAt: 'vec3',
  radius: 'number',
  autoRotate: 'bool',
  autoRotateSpeed: 'number',
} satisfies Record<keyof GameCameraWireParams, 'number' | 'bool' | 'pair' | 'vec3'>;

/** Runtime view of {@link WIRE_PARAM_SHAPES}. */
export const GAME_CAMERA_WIRE_KEYS = Object.keys(
  WIRE_PARAM_SHAPES,
) as (keyof GameCameraWireParams)[];

/**
 * Wire keys the engine HARD-REJECTS below zero (`flat_damping`).
 *
 * A negative rate is not a slower camera, it asks the follow to move away from
 * its target. Before `follow_lerp_factor` floored the factor at 0 that
 * extrapolated and compounded the gap every frame (PF-1166); with the floor it
 * is a camera frozen where it is. Either way the engine refuses it, and
 * `set_game_camera` is a full-replace command, so one bad rate loses `mode`,
 * `targetEntity` and `offset` along with it. Screening the key here keeps the
 * rest of the command dispatchable, which is the whole reason the tightening
 * needs a matching guard on this side.
 *
 * Pinned against the Rust readers by `__tests__/gameCameraPayload.test.ts`, so a
 * second field adopting a sign policy cannot leave this set behind.
 */
export const NON_NEGATIVE_WIRE_KEYS = new Set<keyof GameCameraWireParams>([
  'damping',
]);

/** Is `value` a well-formed value for the wire parameter `key`? */
function isWireValue(key: keyof GameCameraWireParams, value: unknown): boolean {
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  switch (WIRE_PARAM_SHAPES[key]) {
    case 'number':
      // A sign policy is part of being well-formed, not a separate later check:
      // this predicate is what decides whether a preserved `engineParams` value
      // is copied forward, and `parseGameCameraWire` round-trips a `.forge`
      // scene through that field. Admitting a negative `damping` here would let
      // one bad scene file hard-reject every later `set_game_camera`.
      return (
        finite(value) &&
        (!NON_NEGATIVE_WIRE_KEYS.has(key) || (value as number) >= 0)
      );
    case 'bool':
      return typeof value === 'boolean';
    case 'pair':
      return Array.isArray(value) && value.length === 2 && value.every(finite);
    case 'vec3':
      return Array.isArray(value) && value.length === 3 && value.every(finite);
  }
}

/** The exact object shape `dispatchCommand('set_game_camera', …)` accepts. */
export type SetGameCameraPayload = {
  entityId: string;
  mode: GameCameraMode;
  targetEntity: string | null;
} & GameCameraWireParams;

/**
 * Every authoring field this module knows how to translate.
 *
 * The `satisfies Record<keyof GameCameraData, true>` is load-bearing in BOTH
 * directions: a key that is not on `GameCameraData` fails excess-property
 * checking, and a `GameCameraData` field missing from here fails the
 * missing-property check. So adding a camera parameter to the store type breaks
 * the build until its engine mapping is decided here.
 *
 * An object, not an array: `as const satisfies readonly (keyof GameCameraData)[]`
 * would only prove the listed keys are VALID, never that the list is COMPLETE.
 */
const TRANSLATED_FIELDS = {
  mode: true,
  targetEntity: true,
  followDistance: true,
  followHeight: true,
  followOffsetX: true,
  followSmoothing: true,
  firstPersonHeight: true,
  firstPersonMouseSensitivity: true,
  sideScrollerDistance: true,
  topDownHeight: true,
  orbitalDistance: true,
  orbitalAutoRotateSpeed: true,
  engineParams: true,
} satisfies Record<keyof GameCameraData, true>;

/** Runtime view of {@link TRANSLATED_FIELDS}. */
export const TRANSLATED_CAMERA_FIELDS = Object.keys(TRANSLATED_FIELDS) as (keyof GameCameraData)[];

/**
 * The authoring fields that hold a plain number.
 *
 * Every caller that reads model-authored camera parameters wants exactly this
 * list, so it is derived once here rather than re-filtered per call site: three
 * places used to strip `mode` and `targetEntity` with their own inline
 * `key === … || key === …` guards, and each would have needed editing again for
 * `engineParams`. A missed one is not a type error — it is a `number` field
 * quietly assigned a non-number.
 */
export type NumericCameraField = Exclude<
  keyof GameCameraData,
  'mode' | 'targetEntity' | 'engineParams'
>;

const NON_NUMERIC_FIELDS = new Set<string>(['mode', 'targetEntity', 'engineParams']);

export const NUMERIC_CAMERA_FIELDS = TRANSLATED_CAMERA_FIELDS.filter(
  (field): field is NumericCameraField => !NON_NUMERIC_FIELDS.has(field),
);

/**
 * The engine's own per-field defaults, mirrored from `GameCameraMode::from_flat`.
 *
 * These are what the camera actually uses for any parameter the payload omits,
 * so they are also the only correct placeholder for an unset field in the UI.
 * The inspector used to carry its own copy and had drifted on two of them —
 * orbital distance read 5 against the engine's 8, and orbital auto-rotate speed
 * read 0 against the engine's 15 — so an orbital camera the user never touched
 * ran at a distance and speed the panel never showed. Import from here rather
 * than re-typing a number next to a `??`.
 */
export const ENGINE_CAMERA_DEFAULTS = {
  followDistance: 5,
  followHeight: 2,
  followOffsetX: 0,
  followSmoothing: 5,
  firstPersonHeight: 1.7,
  firstPersonMouseSensitivity: 0.1,
  sideScrollerDistance: 10,
  topDownHeight: 15,
  orbitalDistance: 8,
  orbitalAutoRotateSpeed: 15,
} as const satisfies Record<NumericCameraField, number>;

/**
 * Which authoring fields accept a negative number, and which do not.
 *
 * `Number.isFinite()` alone is not the whole guard. A negative `followSmoothing`
 * reaches the engine as a negative `damping`, and the follow step is a `lerp`
 * toward the target by `damping * delta`. `lerp` does not bound its parameter,
 * so before the engine floored the factor (PF-1166) a negative one extrapolated:
 * the view receded from the target a fixed fraction of the gap every frame
 * while still pointing at it. The engine now clamps the factor to `[0, 1]` in
 * `follow_lerp_factor`, so a negative rate is a camera frozen where it is, and
 * `flat_damping` refuses it outright. A value that can only ever mean "the
 * author made a mistake" should not be dispatched in the first place.
 * The remaining seven are incoherent rather than divergent: a negative
 * `followDistance` puts the camera in front of what it follows, a negative
 * `topDownHeight` puts it under the floor.
 *
 * Three are deliberately SIGNED, and a blanket non-negative rule would silently
 * break all three:
 *   - `followHeight` is `offset.y`, so a negative one places the camera below
 *     the target — the low-angle hero shot, a real framing choice.
 *   - `followOffsetX` is `offset.x`, the lateral shoulder offset. Its sign picks
 *     WHICH shoulder the camera sits over, so forcing it non-negative would pin
 *     every over-the-shoulder camera in the product to the right shoulder.
 *   - `orbitalAutoRotateSpeed` is degrees per second applied as
 *     `angle += speed.to_radians() * dt`, so a negative one orbits the other
 *     way. There is no separate direction flag; the sign IS the direction.
 *
 * `firstPersonMouseSensitivity` is the near miss: inverted look is a real
 * preference, but this is ONE scalar applied to both axes, so negating it would
 * invert horizontal too, which no game does. No invert-look convention exists
 * anywhere in this codebase, and every sensitivity value in the tree is
 * positive, so a negative one here is a mistake rather than a preference.
 *
 * `satisfies Record<NumericCameraField, …>` for the usual reason: a new numeric
 * authoring field cannot be added without a decision about its sign.
 */
const CAMERA_FIELD_SIGN = {
  followDistance: 'nonNegative',
  followHeight: 'signed',
  followOffsetX: 'signed',
  followSmoothing: 'nonNegative',
  firstPersonHeight: 'nonNegative',
  firstPersonMouseSensitivity: 'nonNegative',
  sideScrollerDistance: 'nonNegative',
  topDownHeight: 'nonNegative',
  orbitalDistance: 'nonNegative',
  orbitalAutoRotateSpeed: 'signed',
} as const satisfies Record<NumericCameraField, 'nonNegative' | 'signed'>;

/** Does `field` accept a negative value? See {@link CAMERA_FIELD_SIGN}. */
export function acceptsNegative(field: NumericCameraField): boolean {
  return CAMERA_FIELD_SIGN[field] === 'signed';
}

/**
 * Read one authored camera parameter, or `undefined` if the field cannot hold it.
 *
 * The single spelling of the sign policy for every surface that accepts camera
 * parameters from something other than a typed store write — generated cutscene
 * keyframes, GDD camera config, the inspector. Each of those used its own
 * `typeof val === 'number' && Number.isFinite(val)`, which is the same check
 * three times and none of them the whole check.
 *
 * Out of range is DROPPED, not clamped, matching the rest of the sanitizing
 * boundary: the engine default then applies, which is a value the camera was
 * designed around. Clamping would invent an opinion — pinning a negative
 * `orbitalDistance` to 0 asks for a camera sitting exactly on its target.
 */
export function readCameraFieldValue(
  field: NumericCameraField,
  value: unknown,
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value < 0 && !acceptsNegative(field)) return undefined;
  return value;
}

const DEFAULT_FOLLOW_HEIGHT = ENGINE_CAMERA_DEFAULTS.followHeight;
const DEFAULT_FOLLOW_DISTANCE = ENGINE_CAMERA_DEFAULTS.followDistance;
const DEFAULT_FOLLOW_OFFSET_X = ENGINE_CAMERA_DEFAULTS.followOffsetX;

/**
 * Read one own, finite number off an authoring object.
 *
 * `Object.hasOwn`, not a bare read: `data[key]` walks the prototype chain, so an
 * object carrying a `__proto__:` key would contribute values the caller never set.
 * Non-finite values are dropped rather than dispatched — `JSON.stringify` turns
 * `NaN` into `null`, which `from_flat` reads as "absent, take the default", so a
 * mistyped input would silently reset the parameter instead of erroring.
 */
function num(data: Partial<GameCameraData>, key: keyof GameCameraData): number | undefined {
  if (!Object.hasOwn(data, key)) return undefined;
  const value = data[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Coerce a follow target to the one shape the engine and the store agree on.
 *
 * An empty string is not a target. The engine resolves `targetEntity` by name
 * and finds nothing, so the camera reports a target it can never follow, and
 * every JS consumer that asks `if (targetEntity)` gets `true` for it. The read
 * side has always collapsed `''` to `null`; the write side used `?? null`, which
 * passes `''` straight through — so a target cleared in the inspector went out
 * on the wire as `''` and came back as `null`, and the two sides disagreed about
 * what the camera was doing. Both directions go through here now.
 */
export function normalizeTargetEntity(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Interpolate a camera's numeric parameters from one authored state toward another.
 *
 * `set_game_camera` is an absolute set — the engine holds no notion of a
 * transition, so a camera move that is supposed to take three seconds has to be
 * stepped JS-side and dispatched frame by frame. This produces the state for one
 * such step; `t` is already-eased progress, not raw time.
 *
 * A blend needs a start state, and there is exactly one case where this module
 * can honestly name it: the previous keyframe on the same track, in the same
 * mode. Without a predecessor the camera's prior state is whatever the rest of
 * the app last set — unknowable from here — and across a mode change the two
 * sides do not even share a parameter vocabulary, so blending `orbitalDistance`
 * into `topDownHeight` would be arithmetic on unrelated quantities. Both cases
 * return `to` unchanged: a cut, which is what already happens today and is at
 * least not a lie about where the camera was.
 *
 * A field EITHER side leaves unset blends from {@link ENGINE_CAMERA_DEFAULTS}.
 * That side's own dispatch omits the field, and `GameCameraMode::from_flat`
 * reads every parameter as `flat_f32(params, key, DEFAULT)` — so sending the
 * default and omitting the key are the same command, and the default is where
 * the camera genuinely sits. Dropping the field instead, because the target
 * happens not to name it, would let the engine apply that default on the FIRST
 * frame of the move: a cut in the middle of an ease, which is the whole defect
 * this function exists to remove. It would also break the invariant that
 * `blend(from, to, 1)` behaves exactly like dispatching `to` alone.
 */
export function blendGameCameraData(
  from: Partial<GameCameraData> | null,
  to: Partial<GameCameraData> & { mode: GameCameraMode },
  t: number,
): Partial<GameCameraData> & { mode: GameCameraMode } {
  if (!from || from.mode !== to.mode) return to;

  // A non-finite `t` (a zero-length keyframe divided into elapsed time, say)
  // would otherwise make every field NaN. `buildSetGameCameraPayload` drops a
  // non-finite number, the engine falls back to its defaults, and the camera
  // silently resets mid-move. Land on the destination instead — the end of the
  // move is the one state that is definitely correct once time is meaningless.
  const progress = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 1;

  // Built key by key rather than spread. `to` is an authoring object, and the
  // result feeds `buildSetGameCameraPayload` — the one place a stray key would
  // be silently dropped by the engine instead of rejected here.
  const blended: Partial<GameCameraData> & { mode: GameCameraMode } = {
    mode: to.mode,
    targetEntity: normalizeTargetEntity(to.targetEntity),
  };
  if (Object.hasOwn(to, 'engineParams') && to.engineParams) {
    blended.engineParams = to.engineParams;
  }

  for (const key of NUMERIC_CAMERA_FIELDS) {
    const start = num(from, key);
    const target = num(to, key);
    // Neither side names it: leave it off the payload entirely, so the engine
    // keeps resolving it to the same default both keyframes were relying on.
    if (start === undefined && target === undefined) continue;
    const a = start ?? ENGINE_CAMERA_DEFAULTS[key];
    const b = target ?? ENGINE_CAMERA_DEFAULTS[key];
    blended[key] = a + (b - a) * progress;
  }

  return blended;
}

/**
 * The modes whose engine arm reads `damping` — every one that FOLLOWS a target.
 *
 * `GameCameraMode::from_flat` calls `flat_damping(params, "damping", 5.0)` in
 * its `thirdPersonFollow`, `sideScroller` AND `topDown` arms, and all three
 * follow systems step with `follow_lerp_factor(damping, delta)`. The builder
 * used to translate `followSmoothing` in the `thirdPersonFollow` case only, so
 * a side-scroller or top-down camera silently kept the engine's 5.0 whatever
 * the author set — and PF-1134's GDD `smoothing` -> `followSmoothing`
 * conversion made that reachable from a real fixture (`cozy-farming.json` is
 * `top-down` with `smoothing`). An object with `satisfies`, not a `Set`, so a
 * mode added to the union has to be classified here rather than defaulting to
 * "does not follow".
 *
 * Exported because it is the ONE answer to "which modes have a follow rate":
 * `GameCameraInspector` renders its Smoothing row and seeds the default from
 * this table, and the cutscene generator's prompt is pinned against it, so
 * neither surface can drift from the wire the way the inspector did while it
 * kept its own `mode === 'thirdPersonFollow'` guard.
 */
export const MODE_READS_DAMPING = {
  thirdPersonFollow: true,
  sideScroller: true,
  topDown: true,
  firstPerson: false,
  orbital: false,
  fixed: false,
} as const satisfies Record<GameCameraMode, boolean>;

/**
 * Read `followSmoothing` as a dispatchable `damping`, or `undefined` to omit it.
 *
 * One helper for the three follow modes, so the mapping cannot drift between
 * them the way it already did once (see {@link MODE_READS_DAMPING}).
 *
 * `num` proves finiteness; `isWireValue` adds the engine's sign policy, so the
 * two write paths into `damping` — this mapping and the `engineParams`
 * passthrough in {@link buildSetGameCameraPayload} — cannot disagree about
 * what the engine will take. Omission is how the builder says "engine default"
 * (PF-1126), so a refused rate keeps the rest of the full-replace command
 * intact rather than losing mode/targetEntity/offset to a hard reject. The
 * signal a human or the AI can act on lives at the input surfaces instead:
 * `min={0}` on the inspector field, and a non-negative schema on the chat tool.
 */
function followDamping(data: Partial<GameCameraData>): number | undefined {
  const smoothing = num(data, 'followSmoothing');
  return smoothing !== undefined && isWireValue('damping', smoothing) ? smoothing : undefined;
}

/**
 * Build a `set_game_camera` payload in the engine's own vocabulary.
 *
 * Use this instead of spreading a store object into the dispatch. A `satisfies
 * SetGameCameraPayload` on a spread is inert — TypeScript's excess-property
 * (freshness) check applies to properties written literally, not to properties
 * introduced by a spread — so `{ entityId, ...data } satisfies SetGameCameraPayload`
 * type-checks happily while carrying keys the engine drops on the floor.
 * Annotating the variable instead is equally inert. Picking is the only
 * construction that actually constrains the result.
 *
 * `entityId` is the CAMERA entity; `targetEntity` is what it follows.
 */
export function buildSetGameCameraPayload(
  entityId: string,
  data: Partial<GameCameraData> & { mode: GameCameraMode },
): SetGameCameraPayload {
  const payload: SetGameCameraPayload = {
    entityId,
    mode: data.mode,
    targetEntity: normalizeTargetEntity(data.targetEntity),
  };

  switch (data.mode) {
    case 'thirdPersonFollow': {
      const distance = num(data, 'followDistance');
      const height = num(data, 'followHeight');
      const offsetX = num(data, 'followOffsetX');
      // `offset` is a single vector, so it is all-or-nothing on the wire: sending
      // it with only one component known would reset the others to 0 rather than
      // leave them alone. Fill each gap with the engine's own default — which is
      // exactly `[0, 2, -5]`, i.e. this UI's height 2 / distance 5.
      //
      // The X slot was a literal `0` until PF-1125: it is the one component this
      // vocabulary has no control for, so a shoulder offset from an MCP client or
      // a scene file was reset the first time a user touched either of the other
      // two. `followOffsetX` carries it through instead.
      if (distance !== undefined || height !== undefined || offsetX !== undefined) {
        payload.offset = [
          offsetX ?? DEFAULT_FOLLOW_OFFSET_X,
          height ?? DEFAULT_FOLLOW_HEIGHT,
          -(distance ?? DEFAULT_FOLLOW_DISTANCE),
        ];
      }
      // `followSmoothing` -> `damping` is written below the switch, for every
      // mode in `MODE_READS_DAMPING`, not here: it used to live in this arm
      // alone, and the other two follow modes silently dropped it.
      break;
    }
    case 'firstPerson': {
      const eyeHeight = num(data, 'firstPersonHeight');
      if (eyeHeight !== undefined) payload.eyeHeight = eyeHeight;
      const sensitivity = num(data, 'firstPersonMouseSensitivity');
      if (sensitivity !== undefined) payload.mouseSensitivity = sensitivity;
      break;
    }
    case 'sideScroller': {
      const distance = num(data, 'sideScrollerDistance');
      if (distance !== undefined) payload.zOffset = distance;
      break;
    }
    case 'topDown': {
      const height = num(data, 'topDownHeight');
      if (height !== undefined) payload.height = height;
      break;
    }
    case 'orbital': {
      const radius = num(data, 'orbitalDistance');
      if (radius !== undefined) payload.radius = radius;
      // Only the speed is exposed to the author; `autoRotate` is derived from it
      // rather than left out. The two are behaviourally interchangeable — the
      // update is `angle += speed.to_radians() * dt`, so speed 0 is an exact
      // no-op — but leaving the flag unwritten means this vocabulary does not
      // OWN it, and an unowned wire key is one the round-trip preservation below
      // keeps verbatim. A camera the engine reported as `autoRotate: false` would
      // then carry that flag forward forever, silently defeating the next
      // nonzero speed the author sets. Writing it makes the ownership real.
      const speed = num(data, 'orbitalAutoRotateSpeed');
      if (speed !== undefined) {
        payload.autoRotateSpeed = speed;
        payload.autoRotate = speed !== 0;
      }
      break;
    }
    case 'fixed':
      // Position comes from the camera entity's own transform.
      break;
  }

  // One write site for `damping`, gated by the mode table rather than repeated
  // per arm — three copies of the same three lines is how the side-scroller and
  // top-down arms came to lack it in the first place.
  if (MODE_READS_DAMPING[data.mode]) {
    const damping = followDamping(data);
    if (damping !== undefined) payload.damping = damping;
  }

  // Re-emit engine parameters this authoring vocabulary cannot express, so a
  // round trip through the store does not quietly reset them. `set_game_camera`
  // replaces the whole component — every parameter the payload omits comes back
  // as `from_flat`'s default — so dropping a value here is not "leave it alone",
  // it is "reset it".
  //
  // Authoring wins: a key the switch above already wrote is never overwritten,
  // which is what keeps a user edit authoritative over the last engine report.
  // Values are checked key by key against the wire shape table rather than
  // spread: this bag comes from the engine today, but it lands in the store,
  // and the store is written by things this module does not control.
  const preserved = data.engineParams;
  if (preserved) {
    for (const key of GAME_CAMERA_WIRE_KEYS) {
      if (Object.hasOwn(payload, key)) continue;
      if (!Object.hasOwn(preserved, key)) continue;
      const value = preserved[key];
      if (!isWireValue(key, value)) continue;
      // Each branch of `isWireValue` proves the property's declared type, but it
      // proves it for a key the compiler only knows as a union, so the write
      // cannot be expressed as a direct indexed assignment. `Object.assign` of a
      // one-key object is the narrowing-free way to say it; casting the payload
      // to an index signature would also erase every real key from the checker.
      Object.assign(payload, { [key]: value });
    }
  }

  return payload;
}

/**
 * Whether a camera in `mode` sends `field` to the engine at all.
 *
 * Asked of {@link buildSetGameCameraPayload} itself rather than kept in a
 * second table, so the answer cannot drift from the builder's switch (#10324).
 */
export function modeReadsCameraField(mode: GameCameraMode, field: NumericCameraField): boolean {
  const withField = buildSetGameCameraPayload('', { mode, [field]: 1 });
  return Object.keys(withField).length > Object.keys(buildSetGameCameraPayload('', { mode })).length;
}

/**
 * Read one well-formed number out of an engine wire payload.
 *
 * Screened by {@link isWireValue}, not a local finiteness check, so the mode arms
 * below cannot admit a value the `engineParams` passthrough refuses. That matters
 * for `damping`: a `.forge` scene file deserializes straight into the camera
 * struct without passing through `from_flat`, so a negative rate really can
 * arrive here, and letting it into the store would put a value on the inspector
 * that hard-rejects the entity's every later `set_game_camera` (PF-1166).
 * Omitting it instead means the authoring layer sees the engine's own default.
 */
function wireNum(
  params: Record<string, unknown>,
  key: keyof GameCameraWireParams,
): number | undefined {
  if (!Object.hasOwn(params, key)) return undefined;
  const value = params[key];
  // The `typeof` is what narrows — `isWireValue` returns a plain boolean, and a
  // cast here would keep type-checking if a caller ever passed a `pair`/`vec3`
  // key, handing an array back as a `number`.
  return typeof value === 'number' && isWireValue(key, value) ? value : undefined;
}

/**
 * Every mode the engine's `from_flat` recognizes, and the module's single copy
 * of that list.
 *
 * An object with `satisfies Record<GameCameraMode, true>` rather than an array:
 * on an array, `satisfies readonly GameCameraMode[]` only proves each entry is a
 * valid mode, never that the list is complete, so a mode added to the union
 * would silently go unrecognized at runtime. On an object the check runs both
 * ways — a missing key fails the build.
 *
 * Three call sites re-typed this list before PF-1126. They agreed, but nothing
 * made them agree, and the parameter lists beside them had already drifted.
 */
export const CAMERA_MODES = {
  thirdPersonFollow: true,
  firstPerson: true,
  sideScroller: true,
  topDown: true,
  fixed: true,
  orbital: true,
} satisfies Record<GameCameraMode, true>;

/** Narrow an arbitrary string to a camera mode the engine will accept. */
export function isCameraMode(value: unknown): value is GameCameraMode {
  return typeof value === 'string' && Object.hasOwn(CAMERA_MODES, value);
}

/**
 * Translate an engine wire payload back into the store's authoring vocabulary.
 *
 * The engine emits the same flat form `set_game_camera` accepts, so this is the
 * exact inverse of {@link buildSetGameCameraPayload}.
 *
 * `GAME_CAMERA_CHANGED` carries those keys at the top level and can be passed
 * here directly. `QUERY_GAME_CAMERA` does NOT: it nests them one level down
 * under `gameCameraData` (and sends `null` there when the entity has no camera),
 * so a caller must unwrap that key first — handing this the event payload would
 * find no `mode` and return `null`. Nothing on the JS side reads
 * `QUERY_GAME_CAMERA` today, which is why the difference has never been felt.
 *
 * Returns `null` for an unrecognized mode
 * rather than casting a string into the union — the previous handler asserted
 * `payload.mode as GameCameraData['mode']`, which made every engine-side rename
 * invisible to the type checker.
 */
export function parseGameCameraWire(payload: Record<string, unknown>): GameCameraData | null {
  // Own keys only, matching `wireNum` below and the keyframe/GDD readers. This
  // is defense-in-depth, NOT a fix: today's input is engine-produced JSON, and
  // `mode`/`targetEntity`/`offset` are not names `Object.prototype` carries, so
  // no reachable call can differ. The parameter promises only
  // `Record<string, unknown>` though, so a second call site reading a payload
  // from elsewhere would inherit a bare read rather than a type error — the
  // same reasoning `player.readCameraData` records for its guards.
  const rawMode = Object.hasOwn(payload, 'mode') ? payload.mode : undefined;
  if (!isCameraMode(rawMode)) return null;
  const mode = rawMode;

  // Own key, for the same reason as `mode` above. `normalizeTargetEntity` folds
  // an empty string to null: nothing downstream distinguishes "" from "no
  // target", and leaving it a string would make `targetEntity`
  // truthy-but-unresolvable in every consumer.
  const rawTarget = Object.hasOwn(payload, 'targetEntity') ? payload.targetEntity : undefined;
  const targetEntity = normalizeTargetEntity(rawTarget);
  const data: GameCameraData = { mode, targetEntity };

  switch (mode) {
    case 'thirdPersonFollow': {
      const offset = Object.hasOwn(payload, 'offset') ? payload.offset : undefined;
      if (Array.isArray(offset) && offset.length === 3) {
        // X is read even though no control edits it. It used to be discarded here
        // and hardcoded to 0 on the way back out, so reading a camera and then
        // nudging its height silently straightened a shoulder offset.
        const [x, y, z] = offset as unknown[];
        if (typeof x === 'number' && Number.isFinite(x)) data.followOffsetX = x;
        if (typeof y === 'number' && Number.isFinite(y)) data.followHeight = y;
        if (typeof z === 'number' && Number.isFinite(z)) data.followDistance = -z;
      }
      // `damping` -> `followSmoothing` is read below the switch for every mode
      // in `MODE_READS_DAMPING`, mirroring the builder.
      break;
    }
    case 'firstPerson': {
      const eyeHeight = wireNum(payload, 'eyeHeight');
      if (eyeHeight !== undefined) data.firstPersonHeight = eyeHeight;
      const sensitivity = wireNum(payload, 'mouseSensitivity');
      if (sensitivity !== undefined) data.firstPersonMouseSensitivity = sensitivity;
      break;
    }
    case 'sideScroller': {
      const zOffset = wireNum(payload, 'zOffset');
      if (zOffset !== undefined) data.sideScrollerDistance = zOffset;
      break;
    }
    case 'topDown': {
      const height = wireNum(payload, 'height');
      if (height !== undefined) data.topDownHeight = height;
      break;
    }
    case 'orbital': {
      const radius = wireNum(payload, 'radius');
      if (radius !== undefined) data.orbitalDistance = radius;
      // `autoRotate: false` and `autoRotateSpeed: 0` are behaviourally identical,
      // and the authoring type has no on/off field — so a disabled orbital camera
      // reads back as speed 0 rather than losing the distinction silently.
      const speed = wireNum(payload, 'autoRotateSpeed');
      if (speed !== undefined) data.orbitalAutoRotateSpeed = payload.autoRotate === false ? 0 : speed;
      break;
    }
    case 'fixed':
      break;
  }

  // The exact inverse of the builder's single `damping` write site. If this read
  // covered fewer modes than that write, a side-scroller camera's `damping`
  // would land in `engineParams` on the way in and be re-emitted from there on
  // the way out — preserved, but not in `followSmoothing`, which is the field
  // the inspector's Smoothing row (rendered for every mode in this table)
  // displays and edits. The row would show the engine default over a value
  // that was in fact set.
  if (MODE_READS_DAMPING[mode]) {
    const damping = wireNum(payload, 'damping');
    if (damping !== undefined) data.followSmoothing = damping;
  }

  // Keep the wire parameters this authoring vocabulary has no field for. Twelve
  // of the engine's twenty-one are in that position, and every one of them used
  // to be dropped here — which is not "leave it alone" but "reset it", because
  // `set_game_camera` replaces the whole component and every parameter the next
  // payload omits comes back as `from_flat`'s default.
  //
  // Which keys the switch above already covers is asked of the BUILDER rather
  // than written down: round-tripping the authoring data reproduces exactly the
  // keys the authoring path owns for this mode, so the two directions cannot
  // disagree about the split. A hand-maintained "unmapped keys" list would be a
  // third vocabulary to keep in step with the other two — and a key that fell
  // off it would be silently reset, the very failure this exists to stop.
  //
  // The entityId is irrelevant to that question, hence the placeholder.
  const authoringOwns = buildSetGameCameraPayload('', data);
  const engineParams: Record<string, unknown> = {};
  for (const key of GAME_CAMERA_WIRE_KEYS) {
    if (Object.hasOwn(authoringOwns, key)) continue;
    if (!Object.hasOwn(payload, key)) continue;
    const value = payload[key];
    if (isWireValue(key, value)) engineParams[key] = value;
  }
  if (Object.keys(engineParams).length > 0) data.engineParams = engineParams;

  return data;
}
