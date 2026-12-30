/**
 * The game brief in a project's scene data (idea.FR-1.OP-01, #10176). It is stored under one key
 * beside the scene, as the music and the menus are, and belongs to the project: going to another
 * scene keeps it. It never leaves the author's project (`stripAuthoringOnlySceneData`).
 */
import { BRIEF_SCENE_DATA_KEY } from '@/lib/scenes/sceneSetKeys';
import { showPersistentError, showPersistentInfo } from '@/lib/toast';
import { canonical } from '@/lib/utils/canonicalJson';
import { validateBrief, type GameBrief } from './briefSchema';
import { useBriefDraftStore } from './briefDraftStore';
import { useBriefStore } from './briefStore';

const TOAST = 'game-brief';

/** A copy of `sceneData` with this brief, or without one when it is `null`. */
export function applyBriefToSceneData(sceneData: Record<string, unknown>, brief: unknown): Record<string, unknown> {
  const { [BRIEF_SCENE_DATA_KEY]: _old, ...rest } = sceneData;
  return brief === null ? rest : { ...rest, [BRIEF_SCENE_DATA_KEY]: brief };
}

/** Add the brief to a scene that the engine exported. JSON that is no scene comes back unchanged. */
export function foldBriefIntoSceneJson(json: string, brief: unknown): string {
  if (brief === null) return json;
  try {
    const scene: unknown = JSON.parse(json);
    if (typeof scene !== 'object' || scene === null || Array.isArray(scene)) return json;
    return JSON.stringify(applyBriefToSceneData(scene as Record<string, unknown>, brief));
  } catch {
    return json;
  }
}

/**
 * The brief in parsed, untrusted scene data: `null` when there is none, and `brief: null` when it
 * is damaged or from a newer version. `stored` is then what must not get lost.
 */
export function readBriefFromSceneData(sceneData: unknown): { brief: GameBrief | null; stored: unknown } | null {
  if (typeof sceneData !== 'object' || sceneData === null || !Object.hasOwn(sceneData, BRIEF_SCENE_DATA_KEY)) return null;
  const stored = (sceneData as Record<string, unknown>)[BRIEF_SCENE_DATA_KEY];
  return stored === null ? null : { brief: validateBrief(stored).brief, stored };
}

/** A project was opened: the store has its brief from here on, or none. */
export function openBrief(sceneData: unknown): void {
  const found = readBriefFromSceneData(sceneData);
  // What the assistant writes for the last project does not belong in this one.
  useBriefDraftStore.getState().cancel();
  useBriefStore.getState().hydrate(found?.stored);
  if (found && !found.brief) {
    showPersistentError('The game brief of this project could not be read. It may be from a newer version of SpawnForge. '
      + 'It is kept as it is, and saved with the project again.', { id: TOAST });
  }
}

/** Whether scene JSON has a brief that is not the open project's. */
export function hasOtherBrief(json: string): boolean {
  try {
    const found = readBriefFromSceneData(JSON.parse(json));
    return found !== null && canonical(found.stored) !== canonical(useBriefStore.getState().serialize());
  } catch {
    return false;
  }
}

/**
 * A file or a recovery copy was opened in the project. Its brief replaces the project's, which one undo brings back.
 * @param isByAssistant The assistant opened it. A brief with locked parts is then not replaced (#10183).
 * @returns `false` when it has another brief that was refused. The author has been told then.
 */
export function takeBriefFromFile(json: string, isByAssistant = false): boolean {
  const found = hasOtherBrief(json) ? readBriefFromSceneData(JSON.parse(json)) : null;
  if (!found) return true;
  const { brief: own, unreadable, ai } = useBriefStore.getState();
  const { replaceBrief, whyNotReplace } = isByAssistant ? ai : useBriefStore.getState();
  if (own === null && unreadable === null && !found.brief) {
    openBrief({ [BRIEF_SCENE_DATA_KEY]: found.stored });
    return true;
  }
  const refused = found.brief ? whyNotReplace() : 'It could not be read.';
  if (refused !== null || !replaceBrief(found.brief).ok) {
    showPersistentError(`The game brief in the file was not opened. ${refused ?? 'It could not be read.'} The brief of this project is unchanged.`, { id: TOAST });
    return false;
  }
  if (own !== null && canonical(own) !== canonical(useBriefStore.getState().brief)) {
    showPersistentInfo('The file has a game brief, which is now the one of this project. Undo in the Game Brief panel brings yours back.', { id: TOAST });
  }
  return true;
}
