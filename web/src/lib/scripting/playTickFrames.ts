/**
 * Full Play frames out of the engine's deltas (#10375).
 *
 * The engine's per-frame Play system emits ONLY `PLAY_TICK_DELTA`
 * (`emit_play_tick_system`, engine/src/bridge/scripts.rs): the entities whose
 * transform or info changed since its previous frame, the ids that vanished,
 * and the input state. Scripts need the FULL frame: one that saw only the delta
 * would lose every entity that did not move.
 *
 * The merge mirrors the engine's own cache (`core/play_tick_delta.rs`): the
 * first frame after entering (or resuming) Play lists every entity, so it is a
 * keyframe for an empty snapshot; later frames list only what changed plus
 * what was removed.
 *
 * Whoever owns one of these must `reset()` it on every transition out of Play
 * and whenever the engine starts again, because the engine's cache is empty
 * then too. Otherwise an entity that no longer exists stays in every frame.
 *
 * Each frame gets a FRESH `entities`/`entityInfos` object rather than an
 * in-place merge: consumers keep frames by reference and read them after the
 * fact, so mutating in place would silently rewrite every frame a subscriber
 * kept into the newest one.
 *
 * Imports nothing, so that the editor and the published-game player can share it.
 */

export type PlayTickVec3 = [number, number, number];

export interface PlayTickEntityState {
  position: PlayTickVec3;
  rotation: PlayTickVec3;
  scale: PlayTickVec3;
  /** Units per second. Only a 3D body has one. */
  velocity?: PlayTickVec3;
  /** Radians per second. */
  angularVelocity?: PlayTickVec3;
}

export interface PlayTickEntityInfo {
  name: string;
  type: string;
  colliderRadius: number;
}

export interface PlayTickInputState {
  pressed: Record<string, boolean>;
  justPressed: Record<string, boolean>;
  justReleased: Record<string, boolean>;
  axes: Record<string, number>;
}

/** The full frame `firePlayTick` hands on — the shape `PLAY_TICK` carries. */
export interface PlayTickFrame {
  entities: Record<string, PlayTickEntityState>;
  entityInfos: Record<string, PlayTickEntityInfo>;
  inputState: PlayTickInputState;
}

/** The engine's `PLAY_TICK_DELTA` payload (`emit_play_tick_delta`, camelCase). */
export interface PlayTickDeltaPayload {
  changedEntities?: Record<string, PlayTickEntityState>;
  changedEntityInfos?: Record<string, PlayTickEntityInfo>;
  removedEntityIds?: string[];
  inputState: PlayTickInputState;
}

/**
 * A map with NO prototype, keyed by entity id.
 *
 * A scene file keeps its entity ids, so a crafted one can name an entity
 * `__proto__`, `constructor` or `prototype`. On a `{}`-based map,
 * `map['__proto__'] = state` is `Object.prototype`'s inherited setter: it
 * swaps the map's prototype instead of adding an entry, the entity never
 * appears in `Object.keys`, and every later lookup resolves through whatever
 * the hostile state carries (Devin security review on #10390). With no
 * prototype in the chain there is no setter to hit, so those three names are
 * ordinary own keys and `Object.prototype` is never involved. Every consumer
 * downstream reads these maps through `Object.keys`/`Object.entries`/
 * `Object.hasOwn` or by id, all of which work on a prototype-less object, and
 * `postMessage`'s structured clone turns one into a plain object.
 */
function emptyMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/**
 * A prototype-less copy of `source`'s own enumerable entries. `Object.assign`
 * reads own enumerable keys only and writes through `[[Set]]`, which on a
 * target with no prototype creates an own property for `__proto__` too.
 */
function copyMap<T>(source: Record<string, T>): Record<string, T> {
  return Object.assign(emptyMap<T>(), source);
}

/** One engine's frames. The editor keeps one for the page, and a player one for its game. */
export interface PlayTickFrames {
  /** Forget everything, so the next delta is treated as a keyframe. */
  reset: () => void;
  /**
   * A full frame is a keyframe: whatever it does not list no longer exists, so
   * it REPLACES the snapshot rather than merging into it.
   */
  replace: (frame: Partial<Pick<PlayTickFrame, 'entities' | 'entityInfos'>>) => void;
  /**
   * Merge one delta onto the snapshot and return the full frame.
   *
   * Remove, then apply — the same order `DeltaSerializer.applyDelta` uses. The
   * engine never lists one id in both (removed = in its cache but gone; changed
   * = present), so the order is a convention, not a tie-break. Always returns a
   * frame, even for an empty delta: the engine emits every frame because the
   * script runtime needs input state each frame, and a static scene is all
   * empty deltas after the first.
   */
  merge: (delta: PlayTickDeltaPayload) => PlayTickFrame;
}

export function createPlayTickFrames(): PlayTickFrames {
  let entities: Record<string, PlayTickEntityState> = emptyMap();
  let entityInfos: Record<string, PlayTickEntityInfo> = emptyMap();
  return {
    reset: () => {
      entities = emptyMap();
      entityInfos = emptyMap();
    },
    replace: (frame) => {
      entities = copyMap(frame.entities ?? {});
      entityInfos = copyMap(frame.entityInfos ?? {});
    },
    merge: (delta) => {
      const next = copyMap(entities);
      const nextInfos = copyMap(entityInfos);
      for (const id of delta.removedEntityIds ?? []) {
        delete next[id];
        delete nextInfos[id];
      }
      for (const [id, state] of Object.entries(delta.changedEntities ?? {})) {
        next[id] = state;
      }
      for (const [id, info] of Object.entries(delta.changedEntityInfos ?? {})) {
        nextInfos[id] = info;
      }
      entities = next;
      entityInfos = nextInfos;
      return { entities: next, entityInfos: nextInfos, inputState: delta.inputState };
    },
  };
}
