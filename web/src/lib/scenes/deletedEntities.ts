/**
 * Keeping the store's per-entity data in step with objects that go away (#10574).
 *
 * The engine sends no event for a removed entity. It sends the whole scene graph again
 * without it, whatever removed it: a delete, the undo of a spawn, a merge. So the two
 * graphs are compared. Comparing the store with the new graph instead would drop data
 * that was just written for an entity the engine has not spawned yet.
 *
 * Undo needs nothing here for most data, because the engine reports each component of
 * an entity it brings back (`resyncs_for_snapshot` in
 * `engine/src/core/component_resync.rs`). It does not report game cameras, so those are
 * set aside and put back.
 */
import type { AudioData, GameCameraData, SceneGraph } from '@/stores/slices/types';
import type { ScenePlayData } from './scenePlayData';

// Not the 2D skeletal animations: the engine reports their removal itself.
type EntityData = Omit<ScenePlayData, 'primaryScript' | 'primaryGameComponents' | 'skeletalAnimations2d'> & {
  entityAudio: Record<string, AudioData>;
};

const PER_ENTITY = [
  'allScripts', 'allGameComponents', 'allGameCameras', 'physics2d', 'physics2dEnabled', 'tilemaps', 'skeletons2d',
  'sprites', 'joints2d', 'reverbZones', 'reverbZonesEnabled', 'terrainData', 'entityAudio',
] as const satisfies readonly (keyof EntityData)[];

/** Cameras of deleted entities, in case an undo brings the entity back. */
const deletedCameras = new Map<string, { camera: GameCameraData; active: boolean }>();

/** The ids that `before` has and `after` does not. */
export function removedEntityIds(before: SceneGraph, after: SceneGraph): string[] {
  return Object.keys(before.nodes).filter((id) => !Object.hasOwn(after.nodes, id));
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

/** Another scene is open: its entities can have the same ids, and undo cannot reach the last one. */
export function forgetDeletedCameras(): void {
  deletedCameras.clear();
}
