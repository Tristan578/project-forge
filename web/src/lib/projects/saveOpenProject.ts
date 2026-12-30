/** Saving the open project to the cloud, for whoever asks: the toolbar, the shortcut and publishing (#10651). */

import { isSceneExportResponseFor, newSceneExportRequestId, SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { loadPrefabInstances, stagePrefabInstancesForExport } from '@/lib/prefabs/prefabStore';
import { rememberAddedSets } from '@/lib/scenes/projectSet';
import { dropRecoveryCopy } from '@/lib/storage/autoSave';
import { dismissToast, showError, showPersistentError, showPersistentInfo } from '@/lib/toast';
import { applyPendingEdits } from '@/lib/workspace/pendingEdits';
import { getCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { useSaveConflictStore } from '@/stores/saveConflictStore';
import { replaceNewerSave, saveSceneToCloud, type CloudSaveResult } from './cloudSave';

const CLOUD_SAVE_TOAST = 'cloud-save';
/** The engine answers within a frame. A tab in the background draws none. */
const EXPORT_TIMEOUT_MS = 15_000;

export type SaveOutcome =
  | { status: 'saved'; result: CloudSaveResult }
  /** There is a newer version, and the author has not decided between the two. */
  | { status: 'cancelled' }
  | { status: 'failed'; message: string };

interface SaveOptions {
  /** Whoever asked tells the author what happened. */
  quiet?: boolean;
}

/**
 * Export the open scene and save the project. When there is a newer version in the cloud, the
 * author is asked, and "Replace" saves again.
 */
export function saveOpenProject({ quiet = false }: SaveOptions = {}): Promise<SaveOutcome> {
  const { projectId, sceneLoadError, isEngineAttached } = useEditorStore.getState();
  const fail = (message: string): SaveOutcome => {
    if (!quiet) showError(message);
    return { status: 'failed', message };
  };
  if (projectId === null) return Promise.resolve(fail('This scene is not part of a project in the cloud.'));
  // Without this the engine is never asked, and the indicator would show "saving" for ever (#10056).
  if (sceneLoadError) return Promise.resolve(fail(`${sceneLoadError.reason} Your saved project was left untouched.`));
  if (!isEngineAttached()) return Promise.resolve(fail('The editor is still loading. Try again in a moment.'));
  // What the author is still typing, and script drafts, belong to the save (#10643). Whoever
  // waits for the outcome must get one while the tab is hidden, too.
  const committed = applyPendingEdits(getCommandDispatcher(), quiet ? 'stop' : 'wait');
  return committed ? committed.then(() => exportAndStore(projectId, quiet, fail)) : exportAndStore(projectId, quiet, fail);
}

function exportAndStore(projectId: string, quiet: boolean, fail: (message: string) => SaveOutcome): Promise<SaveOutcome> {
  const { projectId: openId, saveToCloud } = useEditorStore.getState();
  if (openId !== projectId) return Promise.resolve(fail('Another project was opened before this one was saved.'));
  return new Promise((resolve) => {
    const requestId = newSceneExportRequestId();
    const stopWaiting = () => {
      clearTimeout(timer);
      window.removeEventListener(SCENE_EXPORTED_EVENT, onExported);
    };
    const onExported = (event: Event) => {
      const { detail } = event as CustomEvent<SceneExportedDetail>;
      if (!isSceneExportResponseFor(requestId, detail)) return;
      stopWaiting();
      if (useEditorStore.getState().projectId !== projectId) resolve(fail('Another project was opened before this one was saved.'));
      else {
        store(projectId, detail, quiet).then(resolve, (error: unknown) => {
          console.error('[Save] The project was not saved:', error);
          useEditorStore.setState({ cloudSaveStatus: 'error', cloudModified: true, openSceneModified: true });
          resolve(fail('Your project was not saved to the cloud. Try again.'));
        });
      }
    };
    const timer = setTimeout(() => {
      stopWaiting();
      resolve(fail('The editor did not hand over the scene, so nothing was saved. Try again.'));
    }, EXPORT_TIMEOUT_MS);
    window.addEventListener(SCENE_EXPORTED_EVENT, onExported);
    // As they are now, and not when the answer arrives (scene.FR-1 N1 BUG-3).
    try {
      stagePrefabInstancesForExport(requestId, loadPrefabInstances());
      saveToCloud(requestId);
    } catch (error) {
      stopWaiting();
      console.error('[Save] The engine did not export the scene:', error);
      resolve(fail('The editor could not hand over the scene, so nothing was saved. Try again, or reload the page.'));
    }
  });
}

async function store(projectId: string, { json, name }: SceneExportedDetail, quiet: boolean): Promise<SaveOutcome> {
  const { setCloudSaveStatus, setCloudModified, setOpenSceneModified, setLastCloudSave } = useEditorStore.getState();
  setCloudSaveStatus('saving');
  // What changes from here on is not in this save.
  setCloudModified(false);
  setOpenSceneModified(false);
  const forgetAdded = rememberAddedSets(projectId);
  // The music goes with the scene (#9854).
  const result = await saveSceneToCloud(projectId, name, json, useMusicArrangementStore.getState().serialize());
  // Another project can be open by now.
  const isOpen = useEditorStore.getState().projectId === projectId;
  if (result.ok && result.savedAt) {
    if (isOpen) {
      setCloudSaveStatus('saved');
      setLastCloudSave(result.savedAt);
      forgetAdded();
      if (result.isPartial) setCloudModified(true);
      void dropRecoveryCopy(projectId, () => {
        const { sceneModified, cloudModified } = useEditorStore.getState();
        return sceneModified || cloudModified;
      });
      dismissToast(CLOUD_SAVE_TOAST);
      if (result.message && !quiet) showPersistentInfo(result.message, { id: CLOUD_SAVE_TOAST });
    }
    return { status: 'saved', result };
  }
  const message = result.message ?? 'Your project was not saved to the cloud. Try again.';
  if (!isOpen) return { status: 'failed', message };
  setCloudSaveStatus('error');
  setCloudModified(true);
  setOpenSceneModified(true);
  if (!result.conflict) {
    if (!quiet) showPersistentError(message, { id: CLOUD_SAVE_TOAST });
    return { status: 'failed', message };
  }
  if (await useSaveConflictStore.getState().ask({ projectId, ...result.conflict }) === 'cancel') return { status: 'cancelled' };
  if (useEditorStore.getState().projectId !== projectId) return { status: 'failed', message: 'Another project was opened before this one was saved.' };
  replaceNewerSave(projectId, result.conflict.newest);
  // Exported again, because the author can have gone on working.
  return saveOpenProject({ quiet });
}
