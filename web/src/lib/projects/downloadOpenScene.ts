import { isSceneExportResponseFor, newSceneExportRequestId, SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';
import { loadPrefabInstances, stagePrefabInstancesForExport } from '@/lib/prefabs/prefabStore';
import { downloadSceneFile } from '@/lib/sceneFile';
import { showError } from '@/lib/toast';
import { applyPendingEdits } from '@/lib/workspace/pendingEdits';
import { getCommandDispatcher, useEditorStore } from '@/stores/editorStore';

/** The engine answers within a frame. A tab in the background draws none. */
const EXPORT_TIMEOUT_MS = 15_000;
const NOT_DOWNLOADED = 'The editor did not hand over the scene, so no file was made. Try again.';

/** Download the open scene as a file. @returns Whether the file was made. The author is told when it was not. */
export function downloadOpenScene(): Promise<boolean> {
  const { sceneLoadError } = useEditorStore.getState();
  if (sceneLoadError) {
    showError(`${sceneLoadError.reason} Saving is disabled until a scene loads successfully.`);
    return Promise.resolve(false);
  }
  // What the author is still typing, and script drafts, belong to the file (#10643).
  const committed = applyPendingEdits(getCommandDispatcher());
  return committed ? committed.then(exportAndDownload) : exportAndDownload();
}

function exportAndDownload(): Promise<boolean> {
  const { saveScene } = useEditorStore.getState();
  return new Promise((resolve) => {
    const requestId = newSceneExportRequestId();
    const stop = (isDone: boolean) => {
      clearTimeout(timer);
      window.removeEventListener(SCENE_EXPORTED_EVENT, onExported);
      if (!isDone) showError(NOT_DOWNLOADED);
      resolve(isDone);
    };
    const onExported = (event: Event) => {
      const { detail } = event as CustomEvent<SceneExportedDetail>;
      if (!isSceneExportResponseFor(requestId, detail)) return;
      downloadSceneFile(detail.json, detail.name);
      // Without a project the file is the author's only save. The copy that auto-save makes is not one.
      const { projectId, setCloudModified, setOpenSceneModified } = useEditorStore.getState();
      if (projectId === null) {
        setCloudModified(false);
        setOpenSceneModified(false);
      }
      stop(true);
    };
    const timer = setTimeout(() => stop(false), EXPORT_TIMEOUT_MS);
    window.addEventListener(SCENE_EXPORTED_EVENT, onExported);
    try {
      // The registry as it stands RIGHT NOW, and not what it holds when the answer lands (scene.FR-1 N1 BUG-3).
      stagePrefabInstancesForExport(requestId, loadPrefabInstances());
      saveScene(requestId);
    } catch (error) {
      console.error('[Save] The engine did not export the scene:', error);
      stop(false);
    }
  });
}
