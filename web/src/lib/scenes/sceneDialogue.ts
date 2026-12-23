/**
 * Saving a scene's dialogue trees (#10562).
 *
 * The trees live in `dialogueStore`, not in the engine. The engine drops scene keys it
 * does not know (`SceneFile` in `engine/src/core/scene_file.rs`), so the editor adds
 * them to every export and takes them back out on every load. They are stored as a JSON
 * string, like the game UI, so that nothing on the way reorders or limits them.
 *
 * Before this, one browser key held the trees of every project. A scene without the
 * scene key was saved then, and gets the trees from the browser key. So every save
 * writes the scene key, even without trees: otherwise trees the user has deleted would
 * come back. The browser key is only read, never changed or removed.
 *
 * Reads treat the scene as untrusted: it can come from anyone.
 */

import { readDialogueTrees, type DialogueTree } from '@/stores/dialogueStore';
import { DIALOGUE_SCENE_KEY, withDialogueStated } from './sceneDialogueKey';
import { showSceneMessage, withdrawSceneMessage } from './sceneMessages';

/** The browser key that held the trees of every project. */
const OLD_BROWSER_KEY = 'forge_dialogue_trees';

type Trees = Record<string, DialogueTree>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readTrees(readRaw: () => unknown, where: string, consequence: string): Trees {
  try {
    const { trees, dropped } = readDialogueTrees(readRaw());
    if (dropped.length > 0) {
      showSceneMessage(
        'dialogue-unreadable',
        `${dropped.length} dialogue tree(s) in ${where} could not be read and were left out: `
        + `${dropped.join(', ').slice(0, 200)}.${consequence}`,
      );
    }
    return trees;
  } catch (error) {
    console.warn(`[Scenes] The dialogue in ${where} could not be read:`, error);
    showSceneMessage('dialogue-unreadable', `The dialogue in ${where} could not be read, so the scene opened without it.${consequence}`);
    return {};
  }
}

/**
 * Read the dialogue trees from parsed, untrusted scene data. Never throws.
 * @param sceneData A parsed scene file or a project's `sceneData`.
 * @returns The scene's trees, or the trees in this browser when the scene was saved
 *   before scenes held them.
 */
export function readDialogueFromSceneData(sceneData: unknown): Trees {
  // A message about the scene that was open before no longer applies.
  withdrawSceneMessage('dialogue-unreadable');
  if (!isObject(sceneData)) return {};
  if (!Object.hasOwn(sceneData, DIALOGUE_SCENE_KEY)) {
    return readTrees(() => JSON.parse(localStorage.getItem(OLD_BROWSER_KEY) ?? '{}'), 'this browser', '');
  }
  const raw = sceneData[DIALOGUE_SCENE_KEY];
  if (raw === null) return {};
  return readTrees(() => {
    const data: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!isObject(data)) throw new Error('It is not an object.');
    return data.trees;
  }, 'this scene', ' Saving the scene removes what could not be read for good.');
}

/**
 * Copy of a scene with its dialogue trees set, even when there are none.
 * @param scene Scene file data as the engine exported it; not mutated.
 */
export function withDialogue<T extends object>(scene: T, trees: Trees): T & { dialogue: string } {
  return { ...scene, [DIALOGUE_SCENE_KEY]: JSON.stringify({ version: 1, trees }) } as T & { dialogue: string };
}

/**
 * Add the live dialogue trees to a scene the engine exported. A save must not be
 * blocked here, but one that goes ahead without the trees is reported. JSON that is
 * not a scene comes back unchanged.
 */
export function foldDialogueIntoSceneJson(json: string, trees: Trees): string {
  let scene: unknown = null;
  try {
    scene = JSON.parse(json);
    if (!isObject(scene)) throw new Error('The scene is not an object.');
    const folded = JSON.stringify(withDialogue(scene, trees));
    withdrawSceneMessage('dialogue-not-saved');
    return folded;
  } catch (error) {
    if (Object.keys(trees).length > 0) {
      console.error('[Scenes] The dialogue could not be added to the saved scene:', error);
      showSceneMessage(
        'dialogue-not-saved',
        'Your dialogue could not be saved with the scene. Keep this tab open, and take back your latest dialogue changes before you save again.',
      );
    }
    // Without the key, the next load would bring back old trees from the browser.
    return isObject(scene) ? JSON.stringify(withDialogueStated(scene)) : json;
  }
}
