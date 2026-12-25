/** What the game that is about to be published has, and its link leaves out today (#10653). */

import { foldDialogueIntoSceneJson } from '@/lib/scenes/sceneDialogue';
import { foldGameUiIntoSceneJson } from '@/lib/scenes/sceneGameUi';
import { conversationsOfGame } from '@/lib/play/gameConversations';
import { DIALOGUE_SCENE_KEY, foldSceneIdIntoSceneJson } from '@/lib/scenes/sceneSetKeys';
import { captureActiveScene } from '@/lib/scenes/captureScene';
import { loadProjectScenes } from '@/lib/scenes/sceneManager';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { requestSceneExport } from '@/stores/slices/sceneSlice';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { missingWhenPublished, PUBLISHED_GAMES_TODAY, type MissingWhenPublished } from './missingWhenPublished';
import type { PublicConversation } from './linesArePublic';
import { sceneToPublish } from './publishProject';

/** For a game that cannot be looked at. */
export const MISSING_IN_ANY_GAME = 'Published games do not have imported models or images, scripts, sound, menus, HUDs or conversations yet.';

/** The question about a game asks two things about its scene at once, and the engine hands it over once. */
let reading: { sceneId: string | undefined; scene: Promise<Record<string, unknown> | null> } | null = null;

/** The scene that would be published, with the project's menus and conversations, or `null` when it cannot be read. */
function sceneOfGame(sceneId: string | undefined): Promise<Record<string, unknown> | null> {
  if (reading !== null && reading.sceneId === sceneId) return reading.scene;
  const mine = { sceneId, scene: readScene(sceneId) };
  reading = mine;
  void mine.scene.finally(() => { if (reading === mine) reading = null; });
  return mine.scene;
}

async function readScene(sceneId: string | undefined): Promise<Record<string, unknown> | null> {
  try {
    const { projectId, activeSceneId } = useEditorStore.getState();
    const scene = sceneToPublish(sceneId);
    if (scene === null || scene.id === activeSceneId) {
      const capture = await captureActiveScene(() => requestSceneExport());
      return capture.status === 'captured' ? capture.data as unknown as Record<string, unknown> : null;
    }
    const data = loadProjectScenes(projectId).scenes.find(({ id }) => id === scene.id)?.data;
    if (!data) return null;
    // The menus and conversations of the project go with whichever scene is published.
    const json = foldSceneIdIntoSceneJson(foldDialogueIntoSceneJson(
      foldGameUiIntoSceneJson(JSON.stringify(data), useUIBuilderStore.getState().serialize()),
      useDialogueStore.getState().dialogueTrees,
    ), scene.id);
    return JSON.parse(json) as Record<string, unknown>;
  } catch (error) {
    console.error('[Publish] The game could not be read:', error);
    return null;
  }
}

/** @returns What this game will lack, the most noticeable first, or `null` when its scene cannot be read. Never throws. */
export async function missingFromGame(sceneId?: string): Promise<MissingWhenPublished[] | null> {
  const scene = await sceneOfGame(sceneId);
  return scene && missingWhenPublished(scene, PUBLISHED_GAMES_TODAY);
}

/**
 * @param others The other scenes of the game, which can start conversations too.
 * @returns The conversations that are stored with the published game, and that others can read
 * therefore: the same that the server keeps. All of the project when the scene cannot be read. Never throws.
 */
export async function conversationsInGame(sceneId?: string, others: readonly unknown[] = []): Promise<PublicConversation[]> {
  const scene = await sceneOfGame(sceneId);
  const trees = scene ? conversationsOfGame(scene[DIALOGUE_SCENE_KEY], [scene, ...others]).trees : useDialogueStore.getState().dialogueTrees;
  return Object.values(trees).map(({ id, name }) => ({ id, name }));
}
