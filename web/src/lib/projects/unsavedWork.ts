/**
 * The one place that decides whether something the author did would be lost, and asks (#10677, #10708).
 *
 * Whatever puts another scene in place of the open one, or leaves the project, calls
 * `askBeforeLosingWork` first. `unsavedWork.callers.test.ts` keeps the list of them.
 */
import { isOpenSceneOnlyHere } from '@/lib/projects/cloudScenes';
import { downloadOpenScene } from '@/lib/projects/downloadOpenScene';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { hasDraftsToLose } from '@/lib/scripting/scriptDrafts';
import { useEditorStore, type EditorState } from '@/stores/editorStore';
import { useUnsavedWorkStore, type UnsavedAsker, type UnsavedScope } from '@/stores/unsavedWorkStore';

type Marks = Pick<EditorState, 'sceneModified' | 'openSceneModified' | 'cloudModified' | 'cloudSaveStatus'>;

/** What is known at once. Script code that is not saved goes with its scene (#10643). A save that is under way can still fail, and then the work is in no other place. */
export function hasUnsavedMark(scope: UnsavedScope, marks: Marks = useEditorStore.getState()): boolean {
  const { sceneModified, openSceneModified, cloudModified, cloudSaveStatus } = marks;
  return sceneModified || openSceneModified || hasDraftsToLose() || cloudSaveStatus === 'saving' || (scope === 'project' && cloudModified);
}

/**
 * Ask, when there is something to lose, and save first when the author wants that.
 * @returns Whether to go on. `true` at once when nothing can be lost, so that a click then acts as before.
 *   `false` when the author cancels, when the save fails or leaves something out, which they have been
 *   told, or when another project is open by then.
 */
export function askBeforeLosingWork(scope: UnsavedScope, asker: UnsavedAsker = 'author'): true | Promise<boolean> {
  const { projectId } = useEditorStore.getState();
  if (hasUnsavedMark(scope)) return askInTurn(scope, asker);
  if (!projectId) return true;
  // Edited and left, and opened again since: then only the browser's list has it.
  return isOpenSceneOnlyHere(projectId).then((isOnlyHere) => !isOnlyHere || askInTurn(scope, asker));
}

let lastTurn: Promise<unknown> = Promise.resolve();
let turns = 0;

/** The assistant can want something while the author is being asked. Its question comes after that answer. */
function askInTurn(scope: UnsavedScope, asker: UnsavedAsker): Promise<boolean> {
  const { projectId } = useEditorStore.getState();
  const isWaiting = turns > 0;
  turns += 1;
  const turn = lastTurn.then(() => askNow(scope, asker, projectId, isWaiting)).finally(() => { turns -= 1; });
  lastTurn = turn.catch(() => {});
  return turn;
}

async function askNow(scope: UnsavedScope, asker: UnsavedAsker, projectId: string | null, hasWaited: boolean): Promise<boolean> {
  const isStillOpen = () => useEditorStore.getState().projectId === projectId;
  if (!isStillOpen()) return false;
  // The answer before this one can have saved it.
  if (hasWaited && !hasUnsavedMark(scope) && !(projectId && await isOpenSceneOnlyHere(projectId))) return true;
  const answer = await useUnsavedWorkStore.getState().ask(scope, asker);
  if (answer === 'cancel' || !isStillOpen()) return false;
  return answer === 'lose' || (await saveWork(scope) && isStillOpen());
}

/** While the game runs, a save leaves script drafts where they are, and tells the author. */
const areDraftsHeldBack = () => useEditorStore.getState().engineMode !== 'edit' && hasDraftsToLose();

/** Save the project, or download the scene when it is in none. @returns Whether all that would be lost is saved. */
export async function saveWork(scope: UnsavedScope): Promise<boolean> {
  const { projectId, activeSceneId } = useEditorStore.getState();
  if (!projectId) return await downloadOpenScene() && !areDraftsHeldBack();
  const outcome = await saveOpenProject();
  if (outcome.status !== 'saved' || areDraftsHeldBack()) return false;
  const { isPartial, leftOut } = outcome.result;
  if (!isPartial) return true;
  // The message of the save says what was left out.
  return scope === 'scene' && !(Array.isArray(leftOut) && activeSceneId !== null && leftOut.includes(activeSceneId));
}

/** For the assistant, when the author has kept the open scene. */
export const KEPT_OPEN_SCENE = 'The user kept the open scene, because it has changes that are not saved. Nothing was changed. Do not try again unless they ask for it.';
