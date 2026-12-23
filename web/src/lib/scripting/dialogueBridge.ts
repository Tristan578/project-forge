/** Keeps the script worker informed about the running dialogue, for `forge.dialogue`. */

import {
  getTree, listTrees, onDialogueEvent, useDialogueStore, variablesOf, type DialogueEvent,
} from '@/stores/dialogueStore';

type Variables = Record<string, Record<string, unknown>>;

export type DialogueMessage =
  | { type: 'DIALOGUE_EVENT'; event: DialogueEvent }
  /** Every variable of every tree when `replace` is set, and otherwise only those that changed. */
  | { type: 'DIALOGUE_VARIABLES'; changed: Variables; replace: boolean };

/** Every tree's variables as the running game sees them. */
export function dialogueVariables(state = useDialogueStore.getState()): Variables {
  return Object.fromEntries(listTrees(state.dialogueTrees).map((tree) => [tree.id, variablesOf(state, tree.id, tree)]));
}

export interface DialogueConnection {
  /** Send the variables that changed since the last time. Call it before each tick. */
  sendVariables: () => void;
  stop: () => void;
}

/**
 * Report each dialogue event as it happens, and the variables before each event and each
 * tick. Sending them for every change would copy them to the worker many times in a frame.
 * Call this once the worker has its `init` message, which carries `dialogueVariables()`.
 */
export function connectDialogue(post: (message: DialogueMessage) => void): DialogueConnection {
  const start = useDialogueStore.getState();
  let sentTrees = start.dialogueTrees;
  let sent = start.runtimeVariables;

  const sendVariables = () => {
    const state = useDialogueStore.getState();
    const { dialogueTrees, runtimeVariables } = state;
    if (dialogueTrees === sentTrees && runtimeVariables === sent) return;
    // Variables are only ever added or changed, unless they are all dropped.
    const dropped = Object.keys(sent).some((id) => !Object.hasOwn(runtimeVariables, id));
    if (dialogueTrees !== sentTrees || dropped) {
      post({ type: 'DIALOGUE_VARIABLES', changed: dialogueVariables(state), replace: true });
    } else {
      const changed: Array<[string, Record<string, unknown>]> = [];
      for (const [id, now] of Object.entries(runtimeVariables)) {
        const old = Object.hasOwn(sent, id) ? sent[id] : getTree(dialogueTrees, id)?.variables;
        if (old === undefined || old === now) continue;
        const keys = Object.keys(now).filter((key) => !Object.hasOwn(old, key) || old[key] !== now[key]);
        if (keys.length > 0) changed.push([id, Object.fromEntries(keys.map((key) => [key, now[key]]))]);
      }
      if (changed.length > 0) post({ type: 'DIALOGUE_VARIABLES', changed: Object.fromEntries(changed), replace: false });
    }
    sentTrees = dialogueTrees;
    sent = runtimeVariables;
  };

  // A trigger can fire before the worker exists.
  const { isActive, activeTreeId } = start.runtime;
  if (isActive && activeTreeId !== null) post({ type: 'DIALOGUE_EVENT', event: { type: 'start', treeId: activeTreeId } });
  const stop = onDialogueEvent((event) => {
    sendVariables();
    post({ type: 'DIALOGUE_EVENT', event });
  });
  return { sendVariables, stop };
}
