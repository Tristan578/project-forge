/**
 * The one place that decides whether something the author did would be lost, and asks (#10677, #10708).
 *
 * Whatever puts another scene in place of the open one, or leaves the project, calls
 * `askBeforeLosingWork` first. `unsavedWork.callers.test.ts` keeps the list of them.
 */
import { isOpenSceneOnlyHere } from '@/lib/projects/cloudScenes';
import { downloadOpenScene } from '@/lib/projects/downloadOpenScene';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { useEditorStore } from '@/stores/editorStore';
import { useUnsavedWorkStore, type UnsavedScope } from '@/stores/unsavedWorkStore';

/** What is known at once. A save that is under way can still fail, and then the work is in no other place. */
export function hasUnsavedMark(scope: UnsavedScope): boolean {
  const { sceneModified, openSceneModified, cloudModified, cloudSaveStatus } = useEditorStore.getState();
  return sceneModified || openSceneModified || cloudSaveStatus === 'saving' || (scope === 'project' && cloudModified);
}

/**
 * Ask, when there is something to lose, and save first when the author wants that.
 * @returns Whether to go on. `true` at once when nothing can be lost, so that a click then acts as before.
 *   `false` when the author cancels, or when the save fails, which they have been told.
 */
export function askBeforeLosingWork(scope: UnsavedScope): true | Promise<boolean> {
  const { projectId } = useEditorStore.getState();
  if (hasUnsavedMark(scope)) return ask(scope);
  if (!projectId) return true;
  // Edited and left, and opened again since: then only the browser's list has it.
  return isOpenSceneOnlyHere(projectId).then((isOnlyHere) => !isOnlyHere || ask(scope));
}

async function ask(scope: UnsavedScope): Promise<boolean> {
  const answer = await useUnsavedWorkStore.getState().ask(scope);
  if (answer !== 'save') return answer === 'lose';
  if (!useEditorStore.getState().projectId) return downloadOpenScene();
  return (await saveOpenProject()).status === 'saved';
}

/** For the assistant, when the author has kept the open scene. */
export const KEPT_OPEN_SCENE = 'The user kept the open scene, because it has changes that are not saved. Nothing was changed. Do not try again unless they ask for it.';
