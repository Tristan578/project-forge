/**
 * Keeping the store's per-entity data in step with objects that go away (#10574).
 *
 * The engine sends no event for a removed entity. It sends the whole scene graph again
 * without it, whatever removed it: a delete, the undo of a spawn, a merge. So the two
 * graphs are compared. Comparing the store with the new graph instead would drop data
 * that was just written for an entity the engine has not spawned yet.
 *
 * Undo needs nothing here for most data, because the engine reports what it brings back:
 * most components through `resyncs_for_snapshot` (`engine/src/core/component_resync.rs`),
 * reverb zones and 2D skeletons through queues of their own, and terrain because its
 * component changed (`collect_terrain_changes`). It does not report game cameras, so those
 * are set aside and put back.
 */
import type { GameComponentAdjustments } from '@/lib/engine/gameComponentCorrections';
import type { AudioData, GameCameraData, SceneGraph } from '@/stores/slices/types';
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

/** The engine accepted a scene and has not opened it. A graph that arrives now is of the last scene. */
let sceneOpening = false;

/** Play is starting on `graph`. */
export function rememberEntitiesBeforePlay(graph: SceneGraph): void {
  idsBeforePlay = new Set([...(idsBeforePlay ?? []), ...Object.keys(graph.nodes)]);
}

/** Entities that Play started with and that `graph` does not have. */
export function entitiesGoneSincePlay(graph: SceneGraph): string[] {
  return [...(idsBeforePlay ?? [])].filter((id) => !Object.hasOwn(graph.nodes, id));
}

/** The store now has the data of a scene that the engine accepted and opens on a later frame. */
export function sceneAccepted(): void {
  sceneOpening = true;
}

/** Another scene is open: its entities can have the same ids, and undo cannot reach the last one. */
export function sceneOpened(): void {
  sceneOpening = false;
  idsBeforePlay = null;
  deletedCameras.clear();
}

/** Whether a graph is of the scene that the store has the data of. */
export const isGraphOfOpenScene = (): boolean => !sceneOpening;

/** Cameras of deleted entities, in case an undo brings the entity back. */
const deletedCameras = new Map<string, { camera: GameCameraData; active: boolean }>();

/** The ids that were there in `before`, or when Play started, and that `after` does not have. Call it in edit mode. */
export function takeRemovedEntityIds(before: SceneGraph, after: SceneGraph): string[] {
  const ids = new Set([...(idsBeforePlay ?? []), ...Object.keys(before.nodes)]);
  idsBeforePlay = null;
  return [...ids].filter((id) => !Object.hasOwn(after.nodes, id));
}

/** The changes to `state` that forget `ids`. A map without any of them is left alone. */
export function forgetEntities(state: EntityData, ids: readonly string[]): Partial<EntityData> {
  const changes: Record<string, unknown> = {};
  for (const id of ids) {
    if (!Object.hasOwn(state.allGameCameras, id)) continue;
    deletedCameras.set(id, { camera: state.allGameCameras[id], active: state.activeGameCameraId === id });
  }
  const gone = new Set(ids);
  for (const key of PER_ENTITY) {
    const entries = Object.entries(state[key]);
    const kept = entries.filter(([id]) => !gone.has(id));
    if (kept.length < entries.length) changes[key] = Object.fromEntries(kept);
  }
  if (state.activeGameCameraId !== null && gone.has(state.activeGameCameraId)) changes.activeGameCameraId = null;
  return changes as Partial<EntityData>;
}

/** The changes to `state` that give entities of `graph` back the cameras they were deleted with, if any. */
export function restoreCameras(state: EntityData, graph: SceneGraph): Partial<EntityData> | null {
  const back = [...deletedCameras].filter(([id]) => Object.hasOwn(graph.nodes, id));
  if (back.length === 0) return null;
  for (const [id] of back) deletedCameras.delete(id);
  const active = back.find(([, { active: wasActive }]) => wasActive)?.[0] ?? null;
  return {
    allGameCameras: { ...Object.fromEntries(back.map(([id, { camera }]) => [id, camera])), ...state.allGameCameras },
    activeGameCameraId: state.activeGameCameraId ?? active,
  };
}
