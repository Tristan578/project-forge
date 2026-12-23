/** Keeps the script worker informed about the running dialogue, for `forge.dialogue`. */

import {
  getTree, listTrees, onDialogueEvent, useDialogueStore, variablesOf, type DialogueEvent,
} from '@/stores/dialogueStore';

type Variables = Record<string, Record<string, unknown>>;

export type DialogueMessage =
  | { type: 'DIALOGUE_EVENT'; event: DialogueEvent }
  /**
   * Every variable of every tree when `replace` is set, and otherwise only those that differ
   * from what the scripts have. `seen` is the `count` of the last variable a script set.
   */
  | { type: 'DIALOGUE_VARIABLES'; changed: Variables; replace: boolean; seen: number };

/** Every tree's variables as the running game sees them. */
export function dialogueVariables(state = useDialogueStore.getState()): Variables {
  return Object.fromEntries(listTrees(state.dialogueTrees).map((tree) => [tree.id, variablesOf(state, tree.id, tree)]));
}

export interface DialogueConnection {
  /** Send the variables that changed since the last time. Call it before each tick. */
  sendVariables: () => void;
  /**
   * A script asked to set a variable, whether or not that was allowed. It already believes
   * in this value, so only a different one is sent to it.
   */
  scriptSet: (message: { treeId: string; key: string; value: unknown; count: number }) => void;
  stop: () => void;
}

/** Past this many, everything is sent instead. */
const MAX_TRACKED = 1000;

/**
 * Report each dialogue event as it happens, and the variables before each event and each
 * tick. Sending them for every change would copy them to the worker many times in a frame.
 * Call this once the worker has its `init` message, which carries `dialogueVariables()`.
 */
export function connectDialogue(post: (message: DialogueMessage) => void): DialogueConnection {
  const start = useDialogueStore.getState();
  let sentTrees = start.dialogueTrees;
  let sent = start.runtimeVariables;
  /** What scripts believe they have set since then, by tree and key. */
  let scriptValues = new Map<string, Map<string, unknown>>();
  let tracked = 0;
  let sendAll = false;
  let seen = 0;

  const sendVariables = () => {
    const state = useDialogueStore.getState();
    const { dialogueTrees, runtimeVariables } = state;
    if (dialogueTrees === sentTrees && runtimeVariables === sent && tracked === 0) return;
    const before = sent;
    const fromScripts = scriptValues;
    // Variables are only ever added or changed, unless they are all dropped.
    const replace = sendAll || dialogueTrees !== sentTrees
      || Object.keys(before).some((id) => !Object.hasOwn(runtimeVariables, id));
    sentTrees = dialogueTrees;
    sent = runtimeVariables;
    scriptValues = new Map();
    tracked = 0;
    sendAll = false;
    if (replace) {
      post({ type: 'DIALOGUE_VARIABLES', changed: dialogueVariables(state), replace: true, seen });
      return;
    }

    const changed: Array<[string, Record<string, unknown>]> = [];
    for (const id of new Set([...Object.keys(runtimeVariables), ...fromScripts.keys()])) {
      const tree = getTree(dialogueTrees, id);
      if (!tree) continue;
      const now = variablesOf(state, id, tree);
      const old = Object.hasOwn(before, id) ? before[id] : tree.variables;
      const own = fromScripts.get(id);
      const differs = (key: string) => {
        if (own?.has(key)) return !Object.is(own.get(key), now[key]);
        return !Object.hasOwn(old, key) || old[key] !== now[key];
      };
      const candidates = new Set([...(now === old ? [] : Object.keys(now)), ...(own?.keys() ?? [])]);
      const keys = [...candidates].filter(differs);
      if (keys.length > 0) {
        changed.push([id, Object.fromEntries(keys.map((key) => [key, Object.hasOwn(now, key) ? now[key] : undefined]))]);
      }
    }
    if (changed.length > 0) post({ type: 'DIALOGUE_VARIABLES', changed: Object.fromEntries(changed), replace: false, seen });
  };

  const scriptSet: DialogueConnection['scriptSet'] = ({ treeId, key, value, count }) => {
    seen = Math.max(seen, count);
    // The script has no value of its own for these.
    if (key === '__proto__' || !Object.hasOwn(useDialogueStore.getState().dialogueTrees, treeId)) return;
    if (tracked >= MAX_TRACKED) {
      sendAll = true;
      return;
    }
    let own = scriptValues.get(treeId);
    if (!own) scriptValues.set(treeId, own = new Map());
    if (!own.has(key)) tracked += 1;
    own.set(key, value);
  };

  // A trigger can fire before the worker exists.
  const { isActive, activeTreeId } = start.runtime;
  if (isActive && activeTreeId !== null) post({ type: 'DIALOGUE_EVENT', event: { type: 'start', treeId: activeTreeId } });
  const stop = onDialogueEvent((event) => {
    sendVariables();
    post({ type: 'DIALOGUE_EVENT', event });
  });
  return { sendVariables, scriptSet, stop };
}
