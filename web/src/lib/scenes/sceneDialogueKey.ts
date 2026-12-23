/**
 * The scene-file key that holds a scene's dialogue trees (#10562).
 *
 * Its own file because the server uses it too, and must not import the editor's stores.
 */

/** The top-level scene-file key the trees are stored under, as a JSON string. */
export const DIALOGUE_SCENE_KEY = 'dialogue';

/** The saved form of a scene without dialogue. */
export const NO_DIALOGUE = '{"version":1,"trees":{}}';

/**
 * State that a new scene has no dialogue, unless it already carries some.
 *
 * A scene without the key was saved before dialogue moved into the scene, and the
 * editor gives it the trees it finds in the browser. A new project must not get those.
 * @param sceneData A scene; anything that is not an object comes back as it is.
 * @returns A copy with the key set, or `sceneData` itself when it needs no change.
 */
export function withDialogueStated<T>(sceneData: T): T {
  if (typeof sceneData !== 'object' || sceneData === null || Array.isArray(sceneData)) return sceneData;
  return Object.hasOwn(sceneData, DIALOGUE_SCENE_KEY) ? sceneData : { ...sceneData, [DIALOGUE_SCENE_KEY]: NO_DIALOGUE };
}
