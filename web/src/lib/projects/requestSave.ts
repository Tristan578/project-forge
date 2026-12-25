import { useEditorStore } from '@/stores/editorStore';

/** `SceneToolbar`, which does the saving, listens for it. */
export const SAVE_PROJECT_EVENT = 'forge:save-project';

let waitingFor: string | null = null;

/**
 * Save the open project to the cloud, as its Save shortcut does.
 *
 * Two frames later, because the engine carries commands out once a frame and in no fixed order: a
 * scene that is exported in the frame in which its scripts arrive can be without them.
 */
export function requestProjectSave(): void {
  waitingFor = useEditorStore.getState().projectId;
  requestAnimationFrame(() => requestAnimationFrame(startRequestedSave));
}

/**
 * Start a save that still waits for its frames. The editor page calls it when it is left, while
 * the engine still has the project. Does nothing when another project is open by now.
 */
export function startRequestedSave(): void {
  const projectId = waitingFor;
  waitingFor = null;
  if (projectId === null || useEditorStore.getState().projectId !== projectId) return;
  window.dispatchEvent(new Event(SAVE_PROJECT_EVENT));
}
