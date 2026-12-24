import { waitForEngineFrame } from '@/lib/game-creation/executors/engineDispatch';
import { useEditorStore } from '@/stores/editorStore';
import { starterSceneFile } from './starterScene';

/**
 * Put light and ground into the scene that `newScene()` has just emptied. A frame later,
 * because the engine applies a new scene and a load of the same frame in no fixed order.
 * @returns False when the scene stays empty: in 2D, or when the engine did not take it.
 */
export async function loadStarterScene(): Promise<boolean> {
  if (useEditorStore.getState().projectType === '2d') return false;
  await waitForEngineFrame();
  const { sceneName, loadScene } = useEditorStore.getState();
  // Menus and conversations belong to the project, which goes on.
  return loadScene(JSON.stringify(starterSceneFile(sceneName)), { rejectionStrandsEditor: false, projectSet: 'ignore' });
}
