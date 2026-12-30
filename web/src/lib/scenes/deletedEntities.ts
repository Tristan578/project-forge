/**
 * Keeping the store's per-entity data in step with objects that go away (#10574).
 *
 * The engine sends no event for a removed entity. It sends the whole scene graph again
 * without it, whatever removed it: a delete, the undo of a spawn, a merge. So the two
 * graphs are compared. Comparing the store with the new graph instead would drop data
 * that was just written for an entity the engine has not spawned yet.
 *
 * Undo needs nothing here, because the engine reports what it brings back: most components
 * through `resyncs_for_snapshot` (`engine/src/core/component_resync.rs`), reverb zones and
 * 2D skeletons through queues of their own, and terrain because its component changed
 * (`collect_terrain_changes`).
 */
import type { GameComponentAdjustments } from '@/lib/engine/gameComponentCorrections';
import type { AudioData, SceneGraph, ScriptData } from '@/stores/slices/types';
import type { ScenePlayData } from './scenePlayData';

// Not the 2D skeletal animations: the engine reports their removal itself.
type PerEntityData = Omit<
  ScenePlayData, 'primaryScript' | 'primaryGameComponents' | 'activeGameCameraId' | 'skeletalAnimations2d'
> & {
  entityAudio: Record<string, AudioData>;
  /** Not brought back by undo: it only says which values were adjusted when they were set. */
  gameComponentAdjustments: GameComponentAdjustments;
};
type EntityData = PerEntityData & Pick<ScenePlayData, 'activeGameCameraId'>;

// An object, so that a key added to the type and not here fails the type check.
const PER_ENTITY = Object.keys({
  allScripts: true, allGameComponents: true, allGameCameras: true, physics2d: true, physics2dEnabled: true,
  tilemaps: true, skeletons2d: true, sprites: true, joints2d: true, reverbZones: true, reverbZonesEnabled: true,
  terrainData: true, entityAudio: true, gameComponentAdjustments: true,
} satisfies Record<keyof PerEntityData, true>) as (keyof PerEntityData)[];

/**
 * The entities there were when Play started, until the first graph after Stop. While a game
 * runs nothing is forgotten, because Stop restores what the game removed. But a delete and
 * Play can share a frame, and the engine then reports Play first and the graph without the
 * object second. Stop does not restore that object.
 */
let idsBeforePlay: ReadonlySet<string> | null = null;

/** The store when Play started. Stop puts the same back in the engine, and reports none of it. */
let beforePlay: (EntityData & { sceneGraph: SceneGraph }) | null = null;

/** The engine accepted a scene and has not opened it. A graph that arrives now is of the last scene. */
let sceneOpening = false;

/** Play is starting on `graph`. */
export function rememberEntitiesBeforePlay(graph: SceneGraph): void {
  idsBeforePlay = new Set([...(idsBeforePlay ?? []), ...Object.keys(graph.nodes)]);
}

/** Play is starting. What `stateAfterStop` goes back to. */
export function rememberDataBeforePlay(state: EntityData & { sceneGraph: SceneGraph }): void {
  beforePlay = state;
}

/**
 * The changes that make `state` agree with the engine after Stop (#10584), or `null` when another
 * scene was opened meanwhile. A script that was written during Play is kept, because Stop would
 * throw away work: the caller sends `writtenScripts` to the engine again. A game cannot write scripts.
 */
export function stateAfterStop(state: EntityData): {
  changes: EntityData; writtenScripts: [entityId: string, script: ScriptData][]; hadEntity: (id: string) => boolean;
} | null {
  if (beforePlay === null) return null;
  const before = beforePlay;
  beforePlay = null;
  const hadEntity = (id: string) => Object.hasOwn(before.sceneGraph.nodes, id);
  const writtenScripts = Object.entries(state.allScripts).filter(([id, { source, enabled }]) => {
    const old = Object.hasOwn(before.allScripts, id) ? before.allScripts[id] : undefined;
    return hadEntity(id) && (source !== old?.source || enabled !== old.enabled);
  });
  const changes = Object.fromEntries([...PER_ENTITY, 'activeGameCameraId' as const].map((key) => [key, before[key]])) as unknown as EntityData;
  changes.allScripts = { ...before.allScripts, ...Object.fromEntries(writtenScripts) };
  return { changes, writtenScripts, hadEntity };
}

/** Entities that Play started with and that `graph` does not have. */
export function entitiesGoneSincePlay(graph: SceneGraph): string[] {
  return [...(idsBeforePlay ?? [])].filter((id) => !Object.hasOwn(graph.nodes, id));
}

/** The store now has the data of a scene that the engine accepted and opens on a later frame. */
export function sceneAccepted(): void {
  sceneOpening = true;
  beforePlay = null;
}

/** Another scene is open: its entities can have the same ids, and undo cannot reach the last one. */
export function sceneOpened(): void {
  sceneOpening = false;
  idsBeforePlay = null;
}

/** Whether a graph is of the scene that the store has the data of. */
export const isGraphOfOpenScene = (): boolean => !sceneOpening;

/** The ids that were there in `before`, or when Play started, and that `after` does not have. Call it in edit mode. */
export function takeRemovedEntityIds(before: SceneGraph, after: SceneGraph): string[] {
  const ids = new Set([...(idsBeforePlay ?? []), ...Object.keys(before.nodes)]);
  idsBeforePlay = null;
  return [...ids].filter((id) => !Object.hasOwn(after.nodes, id));
}

/** The changes to `state` that forget `ids`. A map without any of them is left alone. */
export function forgetEntities(state: EntityData, ids: readonly string[]): Partial<EntityData> {
  const changes: Record<string, unknown> = {};
  const gone = new Set(ids);
  for (const key of PER_ENTITY) {
    const entries = Object.entries(state[key]);
    const kept = entries.filter(([id]) => !gone.has(id));
    if (kept.length < entries.length) changes[key] = Object.fromEntries(kept);
  }
  if (state.activeGameCameraId !== null && gone.has(state.activeGameCameraId)) changes.activeGameCameraId = null;
  return changes as Partial<EntityData>;
}
