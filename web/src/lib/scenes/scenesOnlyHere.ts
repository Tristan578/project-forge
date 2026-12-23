/**
 * Versions of scenes that only this browser has, because the project was saved somewhere else
 * in the meantime (#10600). They are offered in the Scene Browser. Nothing adds or deletes
 * them but the author. Stored apart from the scene list, which a checkpoint replaces.
 */

import { useScenesOnlyHereStore } from '@/stores/scenesOnlyHereStore';
import { useEditorStore } from '@/stores/editorStore';
import { canonical } from '@/lib/utils/canonicalJson';
import { showScreensInCopy } from './projectSet';
import { generateSceneId, isStoredSceneEntry, loadProjectScenes, saveProjectScenes, type SceneEntry } from './sceneManager';

const storageKey = (projectId: string) => `forge-scenes-only-here:v1:project:${encodeURIComponent(projectId)}`;

function read(projectId: string): SceneEntry[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey(projectId)) ?? '[]');
    return Array.isArray(stored) ? stored.filter(isStoredSceneEntry) : [];
  } catch (error) {
    console.error('[Scenes] The scenes that only this browser has could not be read:', error);
    return [];
  }
}

/** @throws When the browser cannot store it. Nothing has changed then. */
function write(projectId: string, scenes: SceneEntry[]): void {
  if (scenes.length === 0) localStorage.removeItem(storageKey(projectId));
  else localStorage.setItem(storageKey(projectId), JSON.stringify(scenes));
  useScenesOnlyHereStore.setState({ scenes });
}

/** Show what is stored for a project that is being opened. `null` for the workspace without one. */
export function showScenesOnlyHere(projectId: string | null): void {
  useScenesOnlyHereStore.setState({ scenes: projectId === null ? [] : read(projectId) });
}

/** Keep these, unless the same content is kept already. @throws When the browser cannot store it. */
export function keepScenesHere(projectId: string, scenes: SceneEntry[]): void {
  const kept = read(projectId);
  const contents = new Set(kept.map(({ data }) => canonical(data)));
  const more = scenes.filter(({ data }) => !contents.has(canonical(data)));
  // One scene can be kept in several versions, so each gets an id of its own.
  if (more.length > 0) write(projectId, [...kept, ...more.map((entry) => ({ ...entry, id: `${entry.id}:${generateSceneId()}`, isStartScene: false }))]);
}

/** Delete one for good. @throws When the browser cannot store it. */
export function deleteSceneHere(projectId: string, keptId: string): void {
  write(projectId, read(projectId).filter(({ id }) => id !== keptId));
}

/**
 * Add one to the project, as a scene of its own. It shows the screens that the scene it is a
 * version of shows.
 * @returns The new scene's name.
 * @throws When the engine does not accept it, or the browser cannot store it.
 */
export function addSceneFromHere(projectId: string, keptId: string): string {
  const entry = read(projectId).find(({ id }) => id === keptId);
  if (!entry) throw new Error('The scene is not there any more');
  const project = loadProjectScenes(projectId);
  const taken = new Set(project.scenes.map(({ name }) => name));
  let name = entry.name;
  for (let n = 1; taken.has(name); n += 1) name = `${entry.name} (from this browser${n > 1 ? ` ${n}` : ''})`;
  // Under its old id, screens that show only there and menus that it had find it again.
  const [oldId] = entry.id.split(':');
  const id = project.scenes.some((scene) => scene.id === oldId) ? generateSceneId() : oldId;
  const list = { ...project, scenes: [...project.scenes, { ...entry, id, name, isStartScene: false, updatedAt: new Date().toISOString() }] };
  // Before the screens change, because the engine checks the scene here.
  saveProjectScenes(list, projectId);
  if (id !== oldId) saveProjectScenes(showScreensInCopy(list, oldId, id), projectId);
  useEditorStore.getState().setScenes(list.scenes.map((scene) => ({ id: scene.id, name: scene.name, isStartScene: scene.isStartScene })), list.activeSceneId);
  deleteSceneHere(projectId, keptId);
  return name;
}
