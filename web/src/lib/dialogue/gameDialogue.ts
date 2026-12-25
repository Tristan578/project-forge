/** The conversations of a game that is played outside the editor, read from its scene. */
import { createDialogueRuntime, IDLE, type DialogueData, type DialogueRuntime } from './runtime';
import { isPlainRecord, readDialogueTrees, type DialogueTree } from './trees';

/** @param raw What the scene has under `DIALOGUE_SCENE_KEY`. It can come from anyone. */
function readTrees(raw: unknown, report: (message: string) => void): Record<string, DialogueTree> {
  if (typeof raw !== 'string') return {};
  try {
    const data: unknown = JSON.parse(raw);
    const { trees, dropped } = readDialogueTrees(isPlainRecord(data) ? data.trees : null);
    if (dropped.length > 0) report(`${dropped.length} conversation(s) could not be read.`);
    return trees;
  } catch {
    report('The conversations of this game could not be read.');
    return {};
  }
}

export function createGameDialogue(raw: unknown, report: (message: string) => void): DialogueRuntime {
  let data: DialogueData = { dialogueTrees: readTrees(raw, report), runtime: IDLE, runtimeVariables: {}, waitingDialogues: [] };
  return createDialogueRuntime({
    get: () => data,
    set: (change) => { data = { ...data, ...(typeof change === 'function' ? change(data) : change) }; },
    stopped: report,
    note: report,
  });
}
