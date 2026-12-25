/** Getting the open scene out of an editor that is no longer on the screen (#10789). */

import { isSceneExportResponseFor, newSceneExportRequestId, SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { discardStagedPrefabInstancesForExport, loadPrefabInstances, stagePrefabInstancesForExport } from '@/lib/prefabs/prefabStore';
import { downloadSceneFile } from '@/lib/sceneFile';
import { useEditorStore } from '@/stores/editorStore';
import { saveSceneToCloud } from './cloudSave';

/** The engine answers within a frame. If it has failed, too, it never does. */
const EXPORT_TIMEOUT_MS = 10_000;

const NO_ANSWER = 'The engine does not answer any more, so your latest changes cannot be read. '
  + 'Reload the editor: it offers its last recovery copy, if there is one.';

/** Whether the engine holds a scene of the author's that could be rescued. */
export function canRescueWork(): boolean {
  const { isEngineAttached, sceneLoadError } = useEditorStore.getState();
  return isEngineAttached() && !sceneLoadError;
}

function exportOpenScene(): Promise<SceneExportedDetail | null> {
  return new Promise((resolve) => {
    const requestId = newSceneExportRequestId();
    const finish = (detail: SceneExportedDetail | null) => {
      clearTimeout(timer);
      window.removeEventListener(SCENE_EXPORTED_EVENT, onExported);
      discardStagedPrefabInstancesForExport(requestId);
      resolve(detail);
    };
    const onExported = (event: Event) => {
      const { detail } = event as CustomEvent<SceneExportedDetail>;
      if (isSceneExportResponseFor(requestId, detail)) finish(detail);
    };
    const timer = setTimeout(() => finish(null), EXPORT_TIMEOUT_MS);
    window.addEventListener(SCENE_EXPORTED_EVENT, onExported);
    try {
      stagePrefabInstancesForExport(requestId, loadPrefabInstances());
      useEditorStore.getState().saveScene(requestId);
    } catch (error) {
      console.error('[Rescue] The engine did not export the scene:', error);
      finish(null);
    }
  });
}

/** @returns What happened, for the author. Never throws. */
export async function saveRescuedWork(): Promise<{ ok: boolean; message: string }> {
  const { projectId } = useEditorStore.getState();
  const scene = await exportOpenScene();
  if (!scene || projectId === null) return { ok: false, message: NO_ANSWER };
  const result = await saveSceneToCloud(projectId, scene.name, scene.json, useMusicArrangementStore.getState().serialize());
  if (result.ok) return { ok: true, message: result.message ?? 'Your project is saved. You can reload the editor now.' };
  if (result.conflict) {
    return { ok: false, message: 'There is a newer version of this project, saved somewhere else, so nothing was replaced. Download your scene to keep it.' };
  }
  return { ok: false, message: `${result.message ?? 'Your project was not saved.'} Download your scene to keep it.` };
}

/** @returns What happened, for the author. Never throws. */
export async function downloadRescuedWork(): Promise<{ ok: boolean; message: string }> {
  const scene = await exportOpenScene();
  if (!scene) return { ok: false, message: NO_ANSWER };
  downloadSceneFile(scene.json, scene.name);
  return { ok: true, message: 'Your scene is downloaded. Open the file with "Load scene" to go on with it.' };
}
