/** Keeps the script worker informed about the running dialogue, for `forge.dialogue`. */

import {
  addDialogueWork, MAX_VARIABLE_SIZE, takeDialogueWork, variablesOf, type DialogueData, type DialogueEvent, type DialogueRuntime,
} from '@/lib/dialogue/runtime';
import { getTree, listTrees } from '@/lib/dialogue/trees';
import { MAX_DIALOGUE_WORK } from './scriptLimits';
import type { ScriptDialogue } from './scriptRunner';
import { countPlainData } from '@/lib/utils/plainData';

type Variables = Record<string, Record<string, unknown>>;

export type DialogueMessage =
  | { type: 'DIALOGUE_EVENT'; event: DialogueEvent }
  /**
   * Every variable of every tree when `replace` is set, and otherwise only those that differ
   * from what the scripts have. `seen` is the `count` of the last variable a script set.
   */
  | { type: 'DIALOGUE_VARIABLES'; changed: Variables; replace: boolean; seen: number };

/** Every tree's variables as the running game sees them. */
export function dialogueVariables(state: DialogueData): Variables {
  return Object.fromEntries(listTrees(state.dialogueTrees).map((tree) => [tree.id, variablesOf(state, tree.id, tree)]));
}

export interface DialogueConnection {
  /** Send the variables that changed since the last time. Call it before each tick. */
  sendVariables: () => void;
  /** A script set a variable. It has this value already, so only a different one is sent to it. */
  scriptSet: (message: { treeId: string; key: string; value: unknown; count: number }) => void;
  /** A script's variable was refused. The script believes in it, so the real value is sent. */
  scriptRefused: (message: { treeId: string; key: string; count: number }) => void;
  stop: () => void;
}

/** How many refused variables are corrected in a tick, and how large their values may be together. */
export const MAX_CORRECTIONS = 100;
const MAX_CORRECTIONS_SIZE = 10_000;
/** How many wait for that. A script that is refused more often keeps what it believes for the others. */
const MAX_REFUSED = 1000;
/** The name is all that is kept of a refused variable, so it must be short. */
const MAX_REFUSED_NAME = 200;

const sizeOf = (value: unknown) => countPlainData(value, MAX_VARIABLE_SIZE) ?? MAX_VARIABLE_SIZE;

/**
 * Report each dialogue event as it happens, and the variables before each event and each
 * tick. Sending them for every change would copy them to the worker many times in a frame.
 * Call this once the worker has its `init` message, which carries `dialogueVariables`.
 */
export function connectDialogue(dialogue: DialogueRuntime, post: (message: DialogueMessage) => void): DialogueConnection {
  const start = dialogue.get();
  let sentTrees = start.dialogueTrees;
  let sent = start.runtimeVariables;
  /** What scripts have set since then, by tree and key. The limits per frame keep it small. */
  let scriptValues = new Map<string, Map<string, unknown>>();
  /** Refused variables whose real value has not been sent. */
  const refused = new Map<string, { treeId: string; key: string }>();
  const nameOf = (treeId: string, key: string) => JSON.stringify([treeId, key]);
  let seen = 0;

  /** Take the refused variables to correct in this tick, by tree. */
  const takeCorrections = (state: DialogueData) => {
    const taken = new Map<string, Set<string>>();
    let count = 0;
    let size = 0;
    for (const [name, { treeId, key }] of refused) {
      if (count >= MAX_CORRECTIONS || size >= MAX_CORRECTIONS_SIZE) break;
      refused.delete(name);
      const tree = getTree(state.dialogueTrees, treeId);
      if (!tree) continue;
      const variables = variablesOf(state, treeId, tree);
      size += Object.hasOwn(variables, key) ? sizeOf(variables[key]) : 1;
      count += 1;
      taken.set(treeId, (taken.get(treeId) ?? new Set()).add(key));
    }
    return taken;
  };

  const sendVariables = () => {
    const state = dialogue.get();
    const { dialogueTrees, runtimeVariables } = state;
    if (dialogueTrees === sentTrees && runtimeVariables === sent && scriptValues.size === 0 && refused.size === 0) return;
    const before = sent;
    const fromScripts = scriptValues;
    // Variables are only ever added or changed, unless they are all dropped. No script can
    // cause that, so none can have everything sent again.
    const replace = dialogueTrees !== sentTrees || Object.keys(before).some((id) => !Object.hasOwn(runtimeVariables, id));
    sentTrees = dialogueTrees;
    sent = runtimeVariables;
    scriptValues = new Map();
    if (replace) {
      refused.clear();
      post({ type: 'DIALOGUE_VARIABLES', changed: dialogueVariables(state), replace: true, seen });
      return;
    }

    const corrections = takeCorrections(state);
    const changed: Array<[string, Record<string, unknown>]> = [];
    let work = 0;
    for (const id of new Set([...Object.keys(runtimeVariables), ...fromScripts.keys(), ...corrections.keys()])) {
      const tree = getTree(dialogueTrees, id);
      if (!tree) continue;
      const now = variablesOf(state, id, tree);
      const old = Object.hasOwn(before, id) ? before[id] : tree.variables;
      const own = fromScripts.get(id);
      const corrected = corrections.get(id);
      const differs = (key: string) => {
        if (corrected?.has(key)) return true;
        if (own?.has(key)) return !Object.is(own.get(key), now[key]);
        return !Object.hasOwn(old, key) || old[key] !== now[key];
      };
      const candidates = new Set([...(now === old ? [] : Object.keys(now)), ...(own?.keys() ?? []), ...(corrected ?? [])]);
      const values = [...candidates].filter(differs).map((key) => [key, Object.hasOwn(now, key) ? now[key] : undefined] as const);
      work += candidates.size + values.reduce((sum, [, value]) => sum + sizeOf(value), 0);
      if (values.length > 0) changed.push([id, Object.fromEntries(values)]);
    }
    // Copying them to the worker is work that dialogue makes, like the rest.
    addDialogueWork(work);
    if (changed.length > 0) post({ type: 'DIALOGUE_VARIABLES', changed: Object.fromEntries(changed), replace: false, seen });
  };

  /** Note the message, and return whether the script now has a value of its own for it. */
  const note = ({ treeId, key, count }: { treeId: string; key: string; count: number }) => {
    seen = Math.max(seen, count);
    return key !== '__proto__' && Object.hasOwn(dialogue.get().dialogueTrees, treeId);
  };
  const scriptSet: DialogueConnection['scriptSet'] = (message) => {
    if (!note(message)) return;
    const { treeId, key, value } = message;
    refused.delete(nameOf(treeId, key));
    let own = scriptValues.get(treeId);
    if (!own) scriptValues.set(treeId, own = new Map());
    own.set(key, value);
  };
  const scriptRefused: DialogueConnection['scriptRefused'] = (message) => {
    if (message.key.length > MAX_REFUSED_NAME || !note(message)) return;
    const { treeId, key } = message;
    scriptValues.get(treeId)?.delete(key);
    if (refused.size < MAX_REFUSED) refused.set(nameOf(treeId, key), { treeId, key });
  };

  // A trigger can fire before the worker exists.
  const { isActive, activeTreeId } = start.runtime;
  if (isActive && activeTreeId !== null) post({ type: 'DIALOGUE_EVENT', event: { type: 'start', treeId: activeTreeId } });
  const stop = dialogue.onEvent((event) => {
    sendVariables();
    post({ type: 'DIALOGUE_EVENT', event });
  });
  return { sendVariables, scriptSet, scriptRefused, stop };
}

/** A running dialogue as the scripts of its game see it. */
export const scriptDialogue = (dialogue: DialogueRuntime): ScriptDialogue => ({
  variables: () => dialogueVariables(dialogue.get()),
  connect: (post) => connectDialogue(dialogue, post),
  takeWork: takeDialogueWork,
  workPerFrame: MAX_DIALOGUE_WORK,
  handle: (message) => {
    switch (message.type) {
      case 'dialogue_start':
        dialogue.startDialogue(message.treeId);
        break;
      case 'dialogue_end':
        dialogue.endDialogue();
        break;
      case 'dialogue_advance':
        dialogue.advanceDialogue();
        break;
      case 'dialogue_skip':
        dialogue.skipTypewriter();
        break;
      case 'dialogue_set_variable':
        // The running game's value, never the authored one, which is saved with the
        // scene. It ignores an id that names no tree, `__proto__` included.
        return dialogue.setRuntimeVariable(message.treeId, message.key, message.value);
    }
    return true;
  },
});
