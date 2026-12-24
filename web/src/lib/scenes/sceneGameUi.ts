/**
 * Saving the game UI: the screens and theme made in the UI builder (#10557). They belong to
 * the project, and every scene file carries all of them (#10571, `projectSet.ts`).
 *
 * The UI lives in `uiBuilderStore`, not in the engine. The scene file reserves
 * `gameUi` for it (`SceneFile::game_ui` in `engine/src/core/scene_file.rs`), as a
 * JSON STRING: the engine refuses a scene that puts an object there. The engine
 * reads the key, drops it, and always exports `null`, so the editor adds the UI to
 * every export and takes it back out on every load.
 *
 * `null`, or no key, is a scene without game UI, which is also what every scene
 * saved before this says.
 *
 * Reads treat the scene as untrusted (`readGameUi.ts`): a `.forge` file or a remixed project
 * can come from anyone.
 */

import { readGameUi } from '@/lib/gameUi/readGameUi';
import type { GameUIData } from '@/stores/uiBuilderTypes';
import { GAME_UI_SCENE_KEY } from './sceneSetKeys';
import { showSceneMessage, withdrawSceneMessage } from './sceneMessages';

export { GAME_UI_SCENE_KEY };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function reportUnreadable(message: string, detail: unknown): void {
  console.warn('[Scenes]', message, detail);
  showSceneMessage('game-ui-unreadable', message);
}

/**
 * Read the game UI from parsed, untrusted scene data. Never throws.
 * @param sceneData A parsed scene file or a project's `sceneData`.
 * @returns The UI, safe to draw and to save again, or `null` when the scene has none.
 */
export function readGameUiFromSceneData(sceneData: unknown): GameUIData | null {
  // A message about the scene that was open before no longer applies.
  withdrawSceneMessage('game-ui-unreadable');
  return readGameUi(isObject(sceneData) ? sceneData[GAME_UI_SCENE_KEY] : null, reportUnreadable);
}

/**
 * Copy of a scene with its game UI set. Without any, the scene comes back as it is.
 * @param scene Scene file data as the engine exported it, so without a UI; not mutated.
 * @param ui What `uiBuilderStore.serialize()` returns.
 */
export function withGameUi<T extends object>(scene: T, ui: GameUIData): T & { gameUi?: string | null } {
  if (ui.screens.length === 0 && ui.globalTheme === null) return scene;
  return { ...scene, [GAME_UI_SCENE_KEY]: JSON.stringify(ui) };
}

/**
 * Add the live game UI to a scene the engine exported. A scene without game UI
 * comes back unchanged. So does JSON that cannot be parsed: a save must not be
 * blocked here, but one that goes ahead without the UI is reported.
 */
export function foldGameUiIntoSceneJson(json: string, ui: GameUIData): string {
  if (ui.screens.length === 0 && ui.globalTheme === null) return json;
  try {
    const scene: unknown = JSON.parse(json);
    if (!isObject(scene)) throw new Error('The scene is not an object.');
    const folded = JSON.stringify(withGameUi(scene, ui));
    withdrawSceneMessage('game-ui-not-saved');
    return folded;
  } catch (error) {
    console.error('[Scenes] The game UI could not be added to the saved scene:', error);
    showSceneMessage(
      'game-ui-not-saved',
      'Your menus and HUDs could not be saved. Keep this tab open, and remove your latest UI changes before you save again.',
    );
    return json;
  }
}
