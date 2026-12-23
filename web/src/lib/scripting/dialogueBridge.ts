/** Keeps the script worker informed about the running dialogue, for `forge.dialogue`. */

import {
  listTrees, onDialogueEvent, useDialogueStore, variablesOf, type DialogueEvent,
} from '@/stores/dialogueStore';

type Variables = Record<string, Record<string, unknown>>;

export type DialogueMessage =
  | { type: 'DIALOGUE_EVENT'; event: DialogueEvent }
  /** Trees that are not in `changed` keep their variables, unless this replaces them all. */
  | { type: 'DIALOGUE_VARIABLES'; changed: Variables; replace: boolean };

/** Every tree's variables as the running game sees them. */
export function dialogueVariables(state = useDialogueStore.getState()): Variables {
  return Object.fromEntries(listTrees(state.dialogueTrees).map((tree) => [tree.id, variablesOf(state, tree.id, tree)]));
}

/**
 * Report every dialogue event and variable change from now on. Call it once the worker
 * has its `init` message, which carries `dialogueVariables()`.
 * @returns A function that stops the reports.
 */
export function connectDialogue(post: (message: DialogueMessage) => void): () => void {
  const { isActive, activeTreeId } = useDialogueStore.getState().runtime;
  // A trigger can fire before the worker exists.
  if (isActive && activeTreeId !== null) post({ type: 'DIALOGUE_EVENT', event: { type: 'start', treeId: activeTreeId } });

  const stopEvents = onDialogueEvent((event) => post({ type: 'DIALOGUE_EVENT', event }));
  const stopVariables = useDialogueStore.subscribe((now, before) => {
    if (now.dialogueTrees !== before.dialogueTrees) {
      post({ type: 'DIALOGUE_VARIABLES', changed: dialogueVariables(now), replace: true });
    } else if (now.runtimeVariables !== before.runtimeVariables) {
      const old = dialogueVariables(before);
      const changed = Object.entries(dialogueVariables(now)).filter(([id, variables]) => variables !== old[id]);
      if (changed.length > 0) post({ type: 'DIALOGUE_VARIABLES', changed: Object.fromEntries(changed), replace: false });
    }
  });
  return () => {
    stopEvents();
    stopVariables();
  };
}
