/** `SceneToolbar`, which does the saving, listens for it. */
export const SAVE_PROJECT_EVENT = 'forge:save-project';

/**
 * Save the open project to the cloud, as its Save shortcut does.
 *
 * Two frames later, because the engine carries commands out once a frame and in no fixed order: a
 * scene that is exported in the frame in which its scripts arrive can be without them.
 */
export function requestProjectSave(): void {
  requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new Event(SAVE_PROJECT_EVENT))));
}
