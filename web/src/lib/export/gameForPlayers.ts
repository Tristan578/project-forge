/**
 * What a player of an exported file may have, which is what a visitor of a published game gets:
 * no names of uploaded files, no prompts, and only the scenes, screens and conversations of
 * the game.
 */
import { makePlayerUi } from '@/lib/play/playerGameUi';
import { gameOfProject } from '@/lib/scenes/gameOfProject';
import { DIALOGUE_SCENE_KEY, GAME_UI_SCENE_KEY } from '@/lib/scenes/sceneSetKeys';
import { toPlayerScene } from '@/lib/security/sceneForOthers';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';

type Fields = Record<string, unknown>;

export interface GameForPlayers {
  /** The scene that the game starts with. It holds the conversations of all scenes. */
  scene: Fields;
  /** All scenes, the first one included. */
  list: { id: string; name: string }[];
  /** The scenes after the first, in the order of the list. */
  levels: Fields[];
}

/**
 * @param openScene The open scene, as the engine exports it.
 * @throws When the game cannot be exported. The message is for the author.
 */
export function gameForPlayers(openScene: Fields): GameForPlayers {
  const { start, others } = gameOfProject();
  const gameUi = JSON.stringify(useUIBuilderStore.getState().serialize());
  const scenes = [openScene, ...others.map(({ scene }) => scene)];
  const ready = (scene: Fields, name: string): Fields => {
    const playerUi = makePlayerUi({ ...scene, [GAME_UI_SCENE_KEY]: gameUi }, scenes);
    if (!playerUi) throw new Error(`The menus and HUDs of the scene "${name}" are too big to export. Use smaller or fewer images in them.`);
    return { ...toPlayerScene(scene), ...playerUi.keys };
  };
  return {
    scene: ready(openScene, start.name),
    list: [start, ...others.map(({ id, name }) => ({ id, name }))],
    levels: others.map(({ scene, name }) => {
      // The project's conversations are in the first scene.
      const { [DIALOGUE_SCENE_KEY]: _dialogue, ...rest } = scene;
      return ready(rest, name);
    }),
  };
}
