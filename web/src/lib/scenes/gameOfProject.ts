/** The scenes of the open project that a game consists of, for the export and for what its dialog says (#10819). */
import { reachableScenes, toProjectScene, type ReachableScenes } from '@/lib/publishing/reachableScenes';
import { useEditorStore } from '@/stores/editorStore';
import { loadProjectScenes, type SceneEntry } from './sceneManager';
import { SCENE_ID_KEY } from './sceneSetKeys';

export interface GameOfProject {
  start: { id: string; name: string };
  /** Every other scene that the game can open, as its file has it, with its id. */
  others: { id: string; name: string; scene: Record<string, unknown> }[];
  reach: ReachableScenes;
}

/**
 * The game that starts with the open scene. Its scripts are read from the store, because the
 * stored scene can be older. The other scenes were stored when the author left them.
 * @throws When the stored scenes cannot be read. The message is for the author.
 */
export function gameOfProject(): GameOfProject {
  const { activeSceneId, projectId, projectType, allScripts, scenes } = useEditorStore.getState();
  const start = { id: activeSceneId ?? 'main', name: scenes.find(({ id }) => id === activeSceneId)?.name ?? 'Main' };
  const open = {
    ...start, projectType, scripts: Object.values(allScripts ?? {}).flatMap(({ enabled, source }) => (enabled ? [source] : [])),
  };
  let stored: SceneEntry[] = [];
  if (scenes.length > 1) {
    try {
      stored = loadProjectScenes(projectId).scenes;
    } catch (error) {
      console.error('[Export] The scenes of the project could not be read:', error);
      throw new Error('The other scenes of this project could not be read. Reload the page and try again.');
    }
  }
  const reach = reachableScenes(start.id, [open, ...stored.filter(({ id }) => id !== start.id).map(({ id, name, data }) => toProjectScene(id, name, data))]);
  const others = reach.ids.slice(1).flatMap((id) => {
    const entry = stored.find((each) => each.id === id);
    return entry?.data ? [{ id, name: entry.name, scene: { ...entry.data, [SCENE_ID_KEY]: id } }] : [];
  });
  return { start, others, reach };
}
