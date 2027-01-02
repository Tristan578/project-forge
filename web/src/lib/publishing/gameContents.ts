/** What the game that is about to be published has, and its link leaves out today (#10653). */

import { foldDialogueIntoSceneJson } from '@/lib/scenes/sceneDialogue';
import { foldGameUiIntoSceneJson } from '@/lib/scenes/sceneGameUi';
import { foldSceneIdIntoSceneJson } from '@/lib/scenes/sceneSetKeys';
import { captureActiveScene } from '@/lib/scenes/captureScene';
import { loadProjectScenes } from '@/lib/scenes/sceneManager';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { requestSceneExport } from '@/stores/slices/sceneSlice';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { missingWhenPublished, type MissingWhenPublished, type PublishedGamesToday } from './missingWhenPublished';
import { sceneToPublish } from './publishProject';

/** What the page of a published game can do. The pull requests that teach it more change this. */
const PUBLISHED_GAMES_TODAY: PublishedGamesToday = { scriptsOn: false, drawsGameUi: false };

/** For a game that cannot be looked at. */
export const MISSING_IN_ANY_GAME = 'Published games do not have imported models or images, scripts, sound, menus, HUDs or conversations yet.';

/** @returns What this game will lack, the most noticeable first, or `null` when its scene cannot be read. Never throws. */
export async function missingFromGame(sceneId?: string): Promise<MissingWhenPublished[] | null> {
  try {
    const { projectId, activeSceneId } = useEditorStore.getState();
    const scene = sceneToPublish(sceneId);
    if (scene === null || scene.id === activeSceneId) {
      const capture = await captureActiveScene(() => requestSceneExport());
      return capture.status === 'captured' ? missingWhenPublished(capture.data, PUBLISHED_GAMES_TODAY) : null;
    }
    const data = loadProjectScenes(projectId).scenes.find(({ id }) => id === scene.id)?.data;
    if (!data) return null;
    // The menus and conversations of the project go with whichever scene is published.
    const json = foldSceneIdIntoSceneJson(foldDialogueIntoSceneJson(
      foldGameUiIntoSceneJson(JSON.stringify(data), useUIBuilderStore.getState().serialize()),
      useDialogueStore.getState().dialogueTrees,
    ), scene.id);
    return missingWhenPublished(JSON.parse(json), PUBLISHED_GAMES_TODAY);
  } catch (error) {
    console.error('[Publish] The game could not be checked for what will be missing:', error);
    return null;
  }
}
