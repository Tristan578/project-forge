/**
 * The one fold that turns a raw engine scene export into a scene FILE.
 *
 * The engine serializes the ECS and nothing else, but a scene's linked prefab
 * instances (and the definitions they resolve through) live in the prefab
 * store, not the ECS (scene.FR-1 N1). Every consumer of a `SCENE_EXPORTED`
 * answer — autosave, the IndexedDB cache, the panic backup, the cloud PUT, the
 * scene-switch capture — therefore needs the same two fields grafted on, and
 * needs them grafted on BEFORE it sees the JSON.
 *
 * This lives in its own module rather than inside the `SCENE_EXPORTED` handler
 * so the handler is not the only thing that can perform it: a test standing in
 * for the engine bridge can call exactly what production calls instead of
 * restating it, which is the difference between a double that proves the
 * contract and one that pins whatever the test's author believed it was.
 */
import {
  loadPrefabInstances,
  loadPrefabs,
  getBuiltInPrefabs,
  mergeImportedPrefabDefinitions,
  savePrefabInstancesToStorage,
  savePrefabsToStorage,
  takeStagedPrefabDataForExport,
  collectTransitivePrefabDefinitions,
  type Prefab,
  type PrefabExportSnapshot,
} from '@/lib/prefabs/prefabStore';
import type { PrefabInstance } from '@/lib/prefabs/prefabInstance';
import {
  readPrefabDefinitions, readPrefabInstances, writePrefabInstances, writePrefabDefinitions, type SceneFileData,
} from '@/lib/scenes/sceneManager';

/**
 * Fold the prefab registry into an exported scene JSON, preferring the snapshot
 * staged for `requestId` over the live registry.
 *
 * The staged snapshot is the registry as it stood when this export was
 * REQUESTED, with its instances and their transitive definitions read in one
 * go. That pairing is the point: a save in flight while the user edits prefabs
 * or loads another scene must fold what was active when it was asked for, and
 * must never fold instances from one moment against definitions from another —
 * an instance whose definition is missing from the same file is dropped as
 * dangling on reopen. Callers that never staged one (autosave, the chat
 * `save_scene` tool, an engine binary too old to echo the id back) fall back to
 * a live read, which is at least internally consistent for the same reason.
 *
 * Consumes the staged entry: take-once, exactly as `takeStagedPrefabDataForExport`
 * defines it, so a second call for the same id falls back to the live registry.
 *
 * @param json Raw scene JSON as the engine serialized it.
 * @param requestId Correlation id from the export answer, if it carried one.
 * @returns The JSON with `prefabInstances`/`prefabDefinitions` folded in; the
 *   input untouched when there are no instances, or when it does not parse
 *   (fail-soft, matching `readPrefabInstances`' posture toward malformed data —
 *   an export must not be blocked by a fold that could not run).
 */
export function foldExportedSceneJson(json: string, requestId: string | undefined): string {
  const staged = takeStagedPrefabDataForExport(requestId);
  const instances = staged?.instances ?? loadPrefabInstances();
  if (instances.length === 0) return json;
  const snapshot: PrefabExportSnapshot = staged
    ?? { instances, definitions: collectTransitivePrefabDefinitions(instances) };
  try {
    const data = JSON.parse(json) as SceneFileData;
    return JSON.stringify(writePrefabDefinitions(writePrefabInstances(data, snapshot.instances), snapshot.definitions));
  } catch {
    return json;
  }
}

/** The prefab-store state a scene-load mutates, snapshotted so it can be rolled back. */
interface PrefabRestoreSnapshot {
  instances: PrefabInstance[];
  prefabs: Prefab[];
}

/**
 * Restore a loaded scene's prefab-instance registry into the prefab store
 * (scene.FR-1 N1) so `PrefabLibraryPanel` and the AI instance commands see the
 * instances the scene was saved with. The registry mirrors the ACTIVE scene, so
 * a scene with no instances resets it to empty rather than
 * carrying the previous scene's instances forward. Also merges any prefab
 * DEFINITIONS the scene embedded (`readPrefabDefinitions`) into the local
 * library first, so a linked instance from a portable scene (another browser,
 * a remixed project) resolves instead of dangling.
 *
 * Returns how to put BOTH storage keys back as they stood BEFORE this call, or
 * `null` when the scene cannot be opened, or storage refused, and nothing changed.
 * `stageEditorData` installs the new state eagerly — before the engine confirms the
 * load, for the same reason audio is staged early — so a caller whose dispatch
 * then REJECTS can put the previous
 * scene's registry AND library back, rather than leave either one installed
 * over a scene that never actually changed (scene.FR-1 N1 BUG-2/BUG-5): the
 * library snapshot matters too, because `mergeImportedPrefabDefinitions` is
 * NOT part of the rejected dispatch and would otherwise permanently install a
 * foreign scene's definitions even though the engine never loaded it.
 */
export function installScenePrefabs(scene: unknown): (() => void) | null {
  const snapshot: PrefabRestoreSnapshot = { instances: loadPrefabInstances(), prefabs: loadPrefabs() };
  try {
    const parsed = scene as SceneFileData;
    if (parsed.prefabDefinitions !== undefined && !Array.isArray(parsed.prefabDefinitions)) {
      throw new Error('Invalid prefab definitions');
    }
    // Sanitize/bound the embedded definitions through `readPrefabDefinitions`
    // BEFORE merging. That funnel is fail-SOFT on an individual entry (a
    // malformed or oversized definition is dropped, e.g. a prefab snapshot
    // carrying a >256 KiB `script`), so one bad entry no longer rejects the
    // ENTIRE scene load the way passing the raw array to
    // `mergeImportedPrefabDefinitions` did (`prepareImportedDefinitions`
    // returns null on the first `sanitizePrefabDefinition` rejection). The
    // merge still fail-HARD rejects graph-level problems (missing references,
    // cycles); a dropped entry that others depend on surfaces there.
    if (!mergeImportedPrefabDefinitions(readPrefabDefinitions(parsed))) {
      throw new Error('Invalid prefab dependency graph');
    }
    const availableIds = new Set([...loadPrefabs(), ...getBuiltInPrefabs()].map((prefab) => prefab.id));
    // Deleted and otherwise missing sources cannot become dangling scene links.
    savePrefabInstancesToStorage(readPrefabInstances(parsed).filter((instance) => availableIds.has(instance.prefabId)));
  } catch (error) {
    console.error('[Scenes] The prefab registry of a scene could not be put in place:', error);
    rollbackPrefabState(snapshot);
    return null;
  }
  return () => rollbackPrefabState(snapshot);
}

/**
 * Roll BOTH prefab-store storage keys back to a snapshot `installScenePrefabs`
 * took. It is called either inside a
 * `catch` block or right before returning a rejection — no caller expects
 * (or is wrapped to handle) a SECOND exception from the rollback write
 * itself, so a `localStorage.setItem` failure here (quota exceeded, private
 * browsing) must not propagate: that would replace the original, already
 * diagnosed rejection with an unhandled exception loadScene's own callers
 * never see coming. Logged, not silent, so a real storage failure is still
 * visible; the prefab store may be left only partially rolled back.
 */
function rollbackPrefabState(snapshot: PrefabRestoreSnapshot): void {
  // Guarded INDEPENDENTLY so a throw from the instances write does not skip the
  // library rollback. Wrapping both in one `try` let a `localStorage.setItem`
  // failure on the first write abandon the second, leaving a rejected scene's
  // embedded prefab DEFINITIONS installed permanently even though the engine
  // never loaded it (scene.FR-1 N1 BUG-5 / #10079). Each write logs its own
  // failure so a real storage fault is still visible.
  try {
    savePrefabInstancesToStorage(snapshot.instances);
  } catch (error) {
    console.error('[Scenes] Failed to roll back prefab instances after a scene was refused; storage may be inconsistent:', error);
  }
  try {
    savePrefabsToStorage(snapshot.prefabs);
  } catch (error) {
    console.error('[Scenes] Failed to roll back prefab library; storage may be inconsistent:', error);
  }
}
