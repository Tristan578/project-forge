/**
 * Saving the dialogue trees (#10562). They belong to the project, and every scene file
 * carries all of them (#10571, `projectSet.ts`).
 *
 * The trees live in `dialogueStore`, not in the engine. The engine drops scene keys it
 * does not know (`SceneFile` in `engine/src/core/scene_file.rs`), so the editor adds
 * them to every export and takes them back out on every load. They are stored as a JSON
 * string, like the game UI, so that nothing on the way reorders or limits them.
 *
 * A scene without the key has no dialogue. Before this, one browser key held the trees
 * of every project. Those are never loaded into a scene by themselves: the dialogue
 * panel offers them (`BrowserDialogueOffer`). That key is only read, never changed.
 *
 * Reads treat the scene as untrusted: it can come from anyone.
 */

import { readDialogueTrees, type DialogueTree } from '@/stores/dialogueStore';
import { DIALOGUE_SCENE_KEY } from './sceneSetKeys';
import { showSceneMessage, withdrawSceneMessage } from './sceneMessages';

export { DIALOGUE_SCENE_KEY };

/** The browser key that held the trees of every project. */
const OLD_BROWSER_KEY = 'forge_dialogue_trees';

const ON_SAVE = 'Saving removes what could not be read for good.';

type Trees = Record<string, DialogueTree>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Read the dialogue trees from parsed, untrusted scene data. Never throws.
 * @param sceneData A parsed scene file or a project's `sceneData`.
 */
export function readDialogueFromSceneData(sceneData: unknown): Trees {
  // A message about the scene that was open before no longer applies.
  withdrawSceneMessage('dialogue-unreadable');
  const raw = isObject(sceneData) ? sceneData[DIALOGUE_SCENE_KEY] : null;
  if (raw === null || raw === undefined) return {};
  try {
    const data: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!isObject(data)) throw new Error('It is not an object.');
    const { trees, dropped } = readDialogueTrees(data.trees);
    if (dropped.length > 0) {
      showSceneMessage(
        'dialogue-unreadable',
        `${dropped.length} dialogue tree(s) in this file could not be read and were left out: `
        + `${dropped.join(', ').slice(0, 200)}. ${ON_SAVE}`,
      );
    }
    return trees;
  } catch (error) {
    console.warn('[Scenes] The dialogue in this scene could not be read:', error);
    showSceneMessage('dialogue-unreadable', `The dialogue in this file could not be read and was left out. ${ON_SAVE}`);
    return {};
  }
}

/** The trees this browser kept for all projects together, and whether some cannot be read. */
export function readBrowserDialogue(): { trees: Trees; unreadable: boolean } {
  try {
    const raw = localStorage.getItem(OLD_BROWSER_KEY);
    if (raw === null) return { trees: {}, unreadable: false };
    const { trees, dropped } = readDialogueTrees(JSON.parse(raw));
    return { trees, unreadable: dropped.length > 0 };
  } catch (error) {
    console.warn('[Scenes] The dialogue in this browser could not be read:', error);
    return { trees: {}, unreadable: true };
  }
}

/**
 * Copy of a scene with its dialogue trees set. Without any, the scene comes back as it is.
 * @param scene Scene file data as the engine exported it, so without trees; not mutated.
 */
export function withDialogue<T extends object>(scene: T, trees: Trees): T & { dialogue?: string } {
  if (Object.keys(trees).length === 0) return scene;
  return { ...scene, [DIALOGUE_SCENE_KEY]: JSON.stringify({ version: 1, trees }) };
}

/**
 * Add the live dialogue trees to a scene the engine exported. A scene without dialogue
 * comes back unchanged. So does JSON that cannot be parsed: a save must not be blocked
 * here, but one that goes ahead without the trees is reported.
 */
export function foldDialogueIntoSceneJson(json: string, trees: Trees): string {
  if (Object.keys(trees).length === 0) return json;
  try {
    const scene: unknown = JSON.parse(json);
    if (!isObject(scene)) throw new Error('The scene is not an object.');
    const folded = JSON.stringify(withDialogue(scene, trees));
    withdrawSceneMessage('dialogue-not-saved');
    return folded;
  } catch (error) {
    console.error('[Scenes] The dialogue could not be added to the saved scene:', error);
    showSceneMessage(
      'dialogue-not-saved',
      'Your dialogue could not be saved. Keep this tab open, and take back your latest dialogue changes before you save again.',
    );
    return json;
  }
}
