import { createInitialProject, createScene, saveOpenedProjectScenes, type SceneFileData } from '@/lib/scenes/sceneManager';
import { emptySceneFile } from '@/lib/scenes/sceneValidation';
import { useEditorStore } from '@/stores/editorStore';

const OBJECT = { entityType: 'cube', name: 'A', visible: true, parentId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } };

/**
 * Open a project in the real stores: the first scene is the open one.
 * @param scripts What the open scene runs.
 * @param others What is in the other scenes, by name. `null` for an empty one.
 * @returns The id of each scene by its name.
 */
export function openProjectOfLevels(scripts: string, others: Record<string, { entities: object[] } | null>): Record<string, string> {
  let project = createInitialProject();
  for (const [name, data] of Object.entries(others)) {
    const added = createScene(project, name, '3d');
    project = { ...added.project, scenes: added.project.scenes.map((scene) => (scene.id === added.sceneId ? { ...scene, data: data && ({ ...data, ...emptySceneFile(name, '3d'), entities: data.entities.map((entity) => ({ ...OBJECT, ...entity })) } as SceneFileData) } : scene)) };
  }
  saveOpenedProjectScenes(project, null);
  useEditorStore.setState({
    projectId: null, projectType: '3d', activeSceneId: project.scenes[0].id,
    scenes: project.scenes.map(({ id, name, isStartScene }) => ({ id, name, isStartScene })),
    allScripts: { hero: { source: scripts, enabled: true } },
  });
  return Object.fromEntries(project.scenes.map(({ id, name }) => [name, id]));
}
