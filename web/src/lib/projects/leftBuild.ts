/** What a build leaves behind that was stopped because its project was closed (#10663). */

import { loadProjectScenes, saveOpenedProjectScenes } from '@/lib/scenes/sceneManager';
import { readSceneId } from '@/lib/scenes/sceneSetKeys';
import { deleteAutoSaveEntry, loadAutoSaveEntry } from '@/lib/storage/autoSave';
import { isSceneInCloud } from './cloudScenes';

/**
 * Take the unfinished scenes of a build out of the project's list, and drop a recovery copy of
 * them. A scene that the author has saved to the cloud meanwhile stays. Never throws: the author
 * is leaving, and can still delete the scenes.
 *
 * @param openBefore The scene that was open before the build.
 */
export function forgetBuiltScenes(projectId: string | null, sceneIds: readonly string[], openBefore: string | null): void {
  const unfinished = new Set(sceneIds.filter((id) => projectId === null || !isSceneInCloud(projectId, id)));
  if (unfinished.size === 0) return;
  try {
    const list = loadProjectScenes(projectId);
    const scenes = list.scenes.filter(({ id }) => !unfinished.has(id));
    if (scenes.length > 0 && scenes.length < list.scenes.length) {
      const has = (id: string | null) => scenes.some((entry) => entry.id === id);
      const activeSceneId = [list.activeSceneId, openBefore].find(has) ?? scenes[0].id;
      saveOpenedProjectScenes({ ...list, scenes, activeSceneId }, projectId);
    }
  } catch (error) {
    console.error('[Scenes] The unfinished scenes of a stopped build are still in the list:', error);
  }
  if (projectId !== null) void forgetRecoveryCopyOf(projectId, unfinished);
}

/** A copy from before the build is of another scene, and can be the only one of that work. */
async function forgetRecoveryCopyOf(projectId: string, sceneIds: ReadonlySet<string>): Promise<void> {
  try {
    const copy = await loadAutoSaveEntry(projectId);
    const id = copy && readSceneId(JSON.parse(copy.sceneJson));
    if (id && sceneIds.has(id)) await deleteAutoSaveEntry(projectId);
  } catch (error) {
    console.error('[Scenes] The recovery copy of a stopped build could not be checked:', error);
  }
}
