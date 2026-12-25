/**
 * A conversation while it runs, for the editor's Play and for published games. It walks a tree,
 * keeps the variables that the game changes, and lets triggers wait for their turn.
 *
 * The trees come from strangers, and scripts can start one in every frame. So everything that a
 * walk does is counted, and it ends when it takes too much.
 */
import { MAX_DIALOGUE_WORK } from '@/lib/scripting/scriptLimits';
import { hasOwnKey } from '@/lib/utils/ownLookup';
import { countPlainData } from '@/lib/utils/plainData';
import {
  choicesOf, getTree, isPlainRecord, MAX_CONDITION_DEPTH,
  type Condition, type DialogueAction, type DialogueChoice, type DialogueNode, type DialogueTree,
} from './trees';

export interface DialogueRuntimeState {
  activeTreeId: string | null;
  currentNodeId: string | null;
  isActive: boolean;
  displayedText: string;
  typewriterComplete: boolean;
  currentChoices: DialogueChoice[];
  history: DialogueHistoryEntry[];
}

/** What scripts are told about the running dialogue (`lib/scripting/dialogueBridge.ts`). */
export type DialogueEvent =
  | { type: 'start'; treeId: string }
  | { type: 'end' }
  | { type: 'choice'; choiceId: string; choiceText: string };

export interface DialogueHistoryEntry {
  speaker: string;
  text: string;
}

/**
 * How many nodes one `processCurrentNode` walk may visit before it gives up and
 * ends the dialogue.
 *
 * Only `condition` and `action` nodes route onward; every `text`, `choice` and
 * `end` node ends the walk. So the budget is spent on a run of consecutive
 * routing nodes, plus the one terminal node that stops it — a walk can cross at
 * most `MAX_DIALOGUE_HOPS - 1` routing nodes and still reach something the
 * player sees. No authored conversation comes near that; the cap exists solely
 * to stop a cyclic tree from looping forever (PF-1146).
 *
 * Exported so tests assert against this value rather than a second copy of it.
 */
export const MAX_DIALOGUE_HOPS = 1000;

/** A line in the developer console is far slower than the other steps. */
const LOG_COST = 1000;

/** How many items, triggered events and spoken lines a running dialogue keeps. */
export const MAX_DIALOGUE_LIST = 1000;

/** How many triggered dialogues can wait for their turn. */
export const MAX_WAITING_DIALOGUES = 50;

/** How large one variable may be, as `countPlainData` counts: a list of 9,999 numbers, say. */
export const MAX_VARIABLE_SIZE = 10_000;

/** How much larger than authored scripts may make the variables of all trees together. */
export const MAX_VARIABLES_SIZE = 100_000;

/** The longest name of a variable that a script may set. */
const MAX_VARIABLE_NAME = 200;

/** What is left of `MAX_DIALOGUE_WORK` in this walk. */
interface Work { left: number }

/** Pay for some work. Returns false once there is nothing left, and then the walk stops. */
function spend(work: Work, steps: number): boolean {
  work.left -= steps;
  return work.left >= 0;
}

/** What looking at one node, or copying one variable, costs next to the steps of a walk. */
const LOOKUP_COST = 40;

/** What dialogue has cost since `takeDialogueWork` was last called. */
let workDone = 0;

/**
 * The steps that dialogue took since the last call. One walk has a limit of its own; this is
 * for a caller that can start many, to keep to one for all of them together.
 */
export function takeDialogueWork(): number {
  const steps = workDone;
  workDone = 0;
  return steps;
}

/** Count work that is done for scripts elsewhere, such as copying variables for them. */
export function addDialogueWork(steps: number): void {
  workDone += steps;
}

/** The size of each tree's variables. The store replaces them and does not change them, so it stays right. */
const sizes = new WeakMap<Record<string, unknown>, number>();

const sizeOf = (value: unknown) => countPlainData(value, MAX_VARIABLE_SIZE) ?? MAX_VARIABLE_SIZE;

/** How large these variables are. Counting them the first time is paid for. */
function sizeOfAll(variables: Record<string, unknown>): number {
  let size = sizes.get(variables);
  if (size === undefined) {
    size = 0;
    for (const [key, value] of Object.entries(variables)) size += textCost(key) + sizeOf(value);
    sizes.set(variables, size);
    workDone += size + LOOKUP_COST;
  }
  return size;
}

const textCost = (value: unknown) => (typeof value === 'string' ? Math.floor(value.length / 100) : 0);

/** `===`, paid for. Only text of the same length is compared character by character. */
function isSame(a: unknown, b: unknown, work: Work): boolean {
  if (typeof a === 'string' && typeof b === 'string' && a.length === b.length) spend(work, textCost(a));
  return a === b;
}

/** Where an item is in a list, or -1. Looks at the first `MAX_DIALOGUE_LIST` only. */
function findItem(items: readonly unknown[], item: unknown, work: Work): number {
  const end = Math.min(items.length, MAX_DIALOGUE_LIST);
  for (let i = 0; i < end && spend(work, 1); i += 1) {
    if (isSame(items[i], item, work)) return i;
  }
  return -1;
}

/**
 * Variable names that must never be written through, because assigning them
 * mutates the object's shape rather than storing a value. `variables.__proto__ =
 * x` invokes the inherited setter and re-points the prototype, after which the
 * bag's inherited shape is whatever the tree author put there. The keys come from
 * `set_state` / `increment` actions, i.e. straight out of a generated tree.
 *
 * `constructor` and `prototype` are deliberately NOT here. On a plain object both
 * are ordinary writes that create an own property, and `readVariable` below reads
 * own properties only — so a variable named either one stores and reads back
 * exactly what the author wrote. Refusing them would make an ordinary name
 * silently unwritable, and (before `readVariable`) would have left an unset
 * `constructor` reading back as `Object`, which is strictly worse than storing it.
 */
const UNSAFE_VARIABLE_KEYS = new Set(['__proto__']);

/**
 * The key is typed `string`, but it is a value out of a parsed action, so its
 * runtime type is whatever the JSON said. That matters here and nowhere else in
 * this file, because a `Set<string>` compares by SameValueZero: `has(['__proto__'])`
 * is `false` for the one-element array, and the write below then runs
 * ToPropertyKey on it, which stringifies to exactly `"__proto__"` and invokes the
 * inherited setter the Set exists to stop. So the refusal is on the TYPE first —
 * a bigger Set could never close this, since every non-string spelling of the
 * same key is a different value.
 *
 * Refusing every non-string outright rather than coercing-then-checking is the
 * conservative half: a key that is not a string is not a name an author wrote,
 * so there is nothing to preserve by accepting it.
 */
function isUnsafeVariableKey(key: string): boolean {
  if (typeof key !== 'string') {
    console.warn(
      `[dialogue] refusing a variable name that is not a string (got ${typeof key})`,
    );
    return true;
  }
  if (!UNSAFE_VARIABLE_KEYS.has(key)) return false;
  console.warn(`[dialogue] refusing to write the reserved variable "${key}"`);
  return true;
}

/**
 * Read a variable the way an author means it: one that was never written is
 * unset, whatever it is called. A bare `variables[key]` walks the prototype
 * chain, so an unset variable named `toString` reads back as a function and one
 * named `constructor` as `Object` — and a condition on either then turns on a
 * name the author never set. Variable names come out of a generated tree, so
 * this is reachable without anyone choosing it deliberately.
 */
function readVariable(variables: Record<string, unknown>, key: string, work?: Work): unknown {
  if (work) spend(work, textCost(key));
  // A condition's `variable` can be anything in a file, and an object can refuse to be a key.
  return typeof key === 'string' && Object.hasOwn(variables, key) ? variables[key] : undefined;
}

/** A tree's variables in the running game: as the game changed them, or else as authored. */
export function variablesOf(
  state: Pick<DialogueData, 'runtimeVariables'>,
  treeId: string,
  tree: DialogueTree,
): Record<string, unknown> {
  return Object.hasOwn(state.runtimeVariables, treeId) ? state.runtimeVariables[treeId] : tree.variables;
}

/**
 * `and` / `or` over a nested condition list, written as indexed loops.
 *
 * `.every` and `.some` SKIP holes, so `[c1, , c2]` reported the whole AND-group
 * satisfied without the missing slot ever being evaluated — the fail-OPEN
 * direction for something whose only job is to gate. An indexed read is the only
 * form that sees every slot. Holes reach a condition list through `addNode` /
 * `updateNode`, which take a caller-built `ConditionNode`; `JSON.parse` cannot
 * produce a hole, but it readily produces a `null`, and `evaluateCondition`
 * dereferences its argument — which `evaluateCondition` now answers for itself,
 * so these loops no longer repeat the per-element check.
 *
 * The list itself is still checked here: an imported tree can carry
 * `"conditions": null` or omit the key, and reading `.length` off that throws
 * mid-playback — the same symptom, one level up, and one the head guard cannot
 * see. An unusable list is unsatisfied in both groups: it cannot open an `and`,
 * and it cannot satisfy an `or`.
 */
function allOf(
  conditions: Condition[],
  variables: Record<string, unknown>,
  work: Work,
  depth: number
): boolean {
  if (!Array.isArray(conditions)) return false;
  for (let i = 0; i < conditions.length; i += 1) {
    if (!evaluateCondition(conditions[i], variables, work, depth)) return false;
  }
  return true;
}

function anyOf(
  conditions: Condition[],
  variables: Record<string, unknown>,
  work: Work,
  depth: number
): boolean {
  if (!Array.isArray(conditions)) return false;
  for (let i = 0; i < conditions.length && work.left >= 0; i += 1) {
    if (evaluateCondition(conditions[i], variables, work, depth)) return true;
  }
  return false;
}

/** A file can hold an object here, and comparing with one can throw. */
const isComparable = (value: unknown) => typeof value === 'number' || typeof value === 'string';

/**
 * An absent or unusable condition is unsatisfied.
 *
 * Every condition in the tree flows through here — a `condition` node's own
 * condition, a nested member of an `and`/`or` group, and a choice's `condition`
 * — so the guard belongs at this head rather than at each caller. It was at
 * three of the four call sites and not at the fourth (`case 'condition'`), which
 * is a shape that reads as covered in review: the guard is visible nearby, just
 * not on the path that throws.
 *
 * The declared `Condition` type is a promise the runtime does not keep.
 * `importTree` and `readDialogueTrees` both hand a raw `JSON.parse` result to
 * `set()`, and `repairIngestedTree` drops null NODES without descending into a
 * node's condition — so `null`, a missing key, and a hand-edited `"gold > 5"` all
 * arrive here. `null.type` throws mid-playback; the string does not, but it is
 * no more satisfiable, and both answer the same way.
 */
function evaluateCondition(
  condition: Condition | null | undefined,
  variables: Record<string, unknown>,
  work: Work,
  depth = 0
): boolean {
  // The caller stops the dialogue when the work has run out, so this answer is not used.
  if (!spend(work, 1)) return false;
  if (!isPlainRecord(condition)) return false;
  // `condition` is whatever the tree's JSON put there. The `and`/`or` arms below
  // check that `conditions` is an array but cannot vouch for its elements, so
  // `{ type: 'and', conditions: [null] }` clears that check and arrives here.
  if (!isPlainRecord(condition)) return false;
  switch (condition.type) {
    case 'equals':
      return isSame(readVariable(variables, condition.variable, work), condition.value, work);
    case 'not_equals':
      return !isSame(readVariable(variables, condition.variable, work), condition.value, work);
    case 'greater':
    case 'less': {
      const current = readVariable(variables, condition.variable, work);
      if (typeof current !== 'number' || !isComparable(condition.value)) return false;
      // Text is read as a number.
      spend(work, textCost(condition.value));
      return condition.type === 'greater' ? current > condition.value : current < condition.value;
    }
    case 'has_item': {
      const items = readVariable(variables, 'items');
      return Array.isArray(items) && findItem(items, condition.itemId, work) !== -1;
    }
    case 'and':
      if (depth >= MAX_CONDITION_DEPTH) return false;
      return allOf(condition.conditions, variables, work, depth + 1);
    case 'or':
      if (depth >= MAX_CONDITION_DEPTH) return false;
      return anyOf(condition.conditions, variables, work, depth + 1);
    default:
      // Also the over-depth answer, and for the same reason: a condition this
      // runtime cannot evaluate is not a condition it should treat as met.
      // Unsatisfied is the safe reading — it routes to `onFalse` and hides a
      // gated choice rather than opening one the author meant to keep shut.
      return false;
  }
}

/** Where a running dialogue keeps the names of the events it triggered. */
const EVENTS_KEY = '_triggeredEvents';

/**
 * A list in `variables` that this walk may change in place.
 *
 * It is copied the first time only, because the authored list must stay as it is. A copy
 * for each action would let a small tree that loops freeze the tab.
 */
function ownList(variables: Record<string, unknown>, key: string, owned: WeakSet<unknown[]>, work: Work): unknown[] {
  const current = readVariable(variables, key);
  if (Array.isArray(current) && owned.has(current)) return current;
  // Of the events, the newest count.
  const [start, end] = key === EVENTS_KEY ? [-MAX_DIALOGUE_LIST, undefined] : [0, MAX_DIALOGUE_LIST];
  const copy: unknown[] = Array.isArray(current) ? current.slice(start, end) : [];
  spend(work, copy.length);
  owned.add(copy);
  variables[key] = copy;
  return copy;
}

/**
 * Run the actions on `variables`, which must be a copy the caller owns.
 * @param owned The lists in it that were copied during this walk.
 */
function executeActions(
  actions: DialogueAction[],
  variables: Record<string, unknown>,
  owned: WeakSet<unknown[]>,
  work: Work,
): void {
  // A non-array `actions` is not merely skipped work: `for…of` over a number
  // throws, and over a string it silently iterates characters.
  if (!Array.isArray(actions)) return;
  for (const action of actions) {
    if (!spend(work, 1)) return;
    if (!isPlainRecord(action)) continue;
    switch (action.type) {
      case 'set_state':
        if (isUnsafeVariableKey(action.key)) {
          spend(work, LOG_COST);
          break;
        }
        spend(work, textCost(action.key));
        variables[action.key] = action.value;
        break;
      case 'add_item': {
        const items = ownList(variables, 'items', owned, work);
        if (items.length < MAX_DIALOGUE_LIST && findItem(items, action.itemId, work) === -1) items.push(action.itemId);
        break;
      }
      case 'remove_item': {
        if (Array.isArray(readVariable(variables, 'items'))) {
          const items = ownList(variables, 'items', owned, work);
          const index = findItem(items, action.itemId, work);
          if (index !== -1) items.splice(index, 1);
        }
        break;
      }
      case 'increment': {
        if (isUnsafeVariableKey(action.key)) {
          spend(work, LOG_COST);
          break;
        }
        // A file can hold an object here, and adding one can throw.
        if (!Number.isFinite(action.amount)) break;
        const current = readVariable(variables, action.key, work);
        if (typeof current === 'number') {
          variables[action.key] = current + action.amount;
        } else {
          variables[action.key] = action.amount;
        }
        break;
      }
      case 'trigger_event': {
        // Event triggering would be handled by external system
        // For now, just store the event name
        const events = ownList(variables, EVENTS_KEY, owned, work);
        events.push(action.eventName);
        // Not one at a time, which moves the whole list for each event. `stopAt` does the rest.
        if (events.length >= 2 * MAX_DIALOGUE_LIST) events.splice(0, MAX_DIALOGUE_LIST);
        break;
      }
    }
  }
}

export const IDLE: DialogueRuntimeState = {
  activeTreeId: null,
  currentNodeId: null,
  isActive: false,
  displayedText: '',
  typewriterComplete: false,
  currentChoices: [],
  history: [],
};

/** A name or id short enough for a message. */
function brief(name: unknown): string {
  const text = String(name);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

/** A script can name a new tree each time, and must not fill the console with it. */
const MAX_TOLD = 20;

/** What a running conversation reads and changes. Every change makes new objects. */
export interface DialogueData {
  readonly dialogueTrees: Record<string, DialogueTree>;
  readonly runtime: DialogueRuntimeState;
  /**
   * Each tree's variables as the running game has changed them, by tree id. Kept apart
   * from the authored `variables`, because those are saved. Read with `variablesOf`.
   */
  readonly runtimeVariables: Record<string, Record<string, unknown>>;
  /** Trees whose trigger fired while another dialogue was running, or another trigger had this frame. */
  readonly waitingDialogues: { treeId: string; onlyTime: string | null }[];
}
type Change = Partial<Omit<DialogueData, 'dialogueTrees'>>;

export interface DialogueHost {
  get: () => DialogueData;
  set: (change: Change | ((data: DialogueData) => Change)) => void;
  /** A dialogue had to be stopped. */
  stopped: (message: string) => void;
  /** Something else that the author should know, said once in a game. */
  note: (message: string) => void;
}

export interface DialogueRuntime {
  get: () => DialogueData;
  startDialogue: (treeId: string, objectName?: string) => void;
  /**
   * Start a tree because its Dialogue Trigger fired. It waits for a dialogue that is
   * running, because a trigger can be set to fire only once.
   *
   * At most one trigger starts a dialogue in a frame, so that a scene full of triggers
   * costs no more than one walk for each frame. `nextFrame` starts the ones that wait.
   *
   * A tree that is running or waiting already is left out, because its trigger can fire again.
   * @param onlyTime The object, when its trigger fires only once in a game. Its dialogue then
   *   waits also behind the same one of another object, which would otherwise use it up (#10732).
   */
  triggerDialogue: (treeId: string, objectName?: string, onlyTime?: string) => void;
  /** Call this once for each frame of the running game. */
  nextFrame: () => void;
  advanceDialogue: () => void;
  selectChoice: (choiceId: string) => void;
  skipTypewriter: () => void;
  endDialogue: () => void;
  /**
   * Set a variable in the running game. The authored value stays as it is.
   * Nothing is set, and it returns `false`, when the tree does not exist, when the value is
   * not plain data, which could not be sent to the scripts, or when it is too large.
   */
  setRuntimeVariable: (treeId: string, key: string, value: unknown) => boolean;
  /** End the dialogue and drop what the game changed, when Play starts or stops. `keepsVariables` for the next level of a game. */
  resetRuntime: (keepsVariables?: boolean) => void;
  processCurrentNode: () => void;
  /** Hear about each dialogue that starts or ends, and each choice. Returns a function that stops it. */
  onEvent: (listener: (event: DialogueEvent) => void) => () => void;
  /** Called after each change of the running dialogue. Returns a function that ends it. */
  onChange: (listener: () => void) => () => void;
}

export function createDialogueRuntime({ get, set: write, stopped, note }: DialogueHost): DialogueRuntime {
  const changeListeners = new Set<() => void>();
  const set: DialogueHost['set'] = (change) => {
    write(change);
    for (const listener of changeListeners) listener();
  };
  /** What the author has been told in this session. */
  const told = new Set<string>();
  /** Say something in the script console, once per session for each `about`. */
  function tellOnce(about: string, message: string): void {
    if (told.has(about) || told.size >= MAX_TOLD) return;
    told.add(about);
    note(message);
  }

  /** Whether a trigger has started a dialogue in this frame. */
  let triggerStarted = false;
  /** The object whose only dialogue is running. */
  let runningOnlyTime: string | null = null;

  const listeners = new Set<(event: DialogueEvent) => void>();
  function announce(event: DialogueEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        // The caller may be loading a scene, which must not stop halfway.
        console.error(`[dialogue] a listener failed on '${event.type}':`, error);
      }
    }
  }

  const processCurrentNode = (): void => {
    // `condition` and `action` nodes route straight on to another node without
    // waiting for the player, so a tree that cycles through only those two
    // types never yields. This used to recurse, which meant such a cycle blew
    // the JS stack with a RangeError and took the whole play session with it —
    // and nothing upstream guarantees a tree is acyclic: they are authored by
    // the AI (`dialogueHandlers.ts`), imported from arbitrary JSON without
    // validation (`importTree`), or converted from Twine, Yarn and Ink, where
    // a "go back" link is ordinary authoring. Walk iteratively under a hop cap
    // instead.
    //
    // A hop cap rather than a visited-node set: `executeActions` changes
    // the variables that `evaluateCondition` reads, so "increment
    // a counter, loop back, stop once it reaches three" is a legitimate authored pattern that terminates on its own. A
    // visited-set would refuse it the second time through.
    //
    // The walk keeps its own state and puts it in the store when it stops. What it needs
    // from the tree is looked up once: a check or a search of all the nodes for each hop
    // would let a large tree freeze the tab.
    const { runtime, dialogueTrees } = get();
    const { activeTreeId } = runtime;
    if (!activeTreeId || !runtime.currentNodeId) return;
    const tree = getTree(dialogueTrees, activeTreeId);
    if (!tree) return;

    const nodes = new Map<string, DialogueNode>();
    // The first of two nodes with one id counts, as it does for `find`.
    for (const node of tree.nodes) if (!nodes.has(node.id)) nodes.set(node.id, node);

    const authored = variablesOf(get(), activeTreeId, tree);
    /** The variables, once an action changes them. The lists in `owned` are copies too. */
    let changed: Record<string, unknown> | null = null;
    const owned = new WeakSet<unknown[]>();
    const work: Work = { left: MAX_DIALOGUE_WORK };
    let nodeId: string = runtime.currentNodeId;

    /** Leave the walk at `nodeId`, showing what `update` says. */
    const stopAt = (update: Partial<DialogueRuntimeState>) => {
      const copied = changed ? Object.keys(changed).length : 0;
      workDone += MAX_DIALOGUE_WORK - work.left + LOOKUP_COST * (tree.nodes.length + copied);
      const events = changed?.[EVENTS_KEY];
      if (Array.isArray(events) && owned.has(events) && events.length > MAX_DIALOGUE_LIST) {
        events.splice(0, events.length - MAX_DIALOGUE_LIST);
      }
      set(state => ({
        runtime: { ...state.runtime, currentNodeId: nodeId, ...update },
        ...(changed ? { runtimeVariables: { ...state.runtimeVariables, [activeTreeId]: changed } } : {}),
      }));
    };
    const end = () => {
      stopAt({});
      endDialogue();
    };

    for (let hops = 0; hops < MAX_DIALOGUE_HOPS && work.left >= 0; hops++) {
      const variables: Record<string, unknown> = changed ?? authored;
      // An id can be any text, and finding it compares all of it.
      spend(work, textCost(nodeId));
      const currentNode: DialogueNode | undefined = nodes.get(nodeId);
      if (!currentNode) {
        // A `next`/`onTrue`/`onFalse`/`nextNodeId` naming a node that is not in
        // the tree — trivially producible by `importTree`, or by deleting a
        // node another one still points at. Returning here would leave the
        // dialogue active on a node that can never render: the overlay paints
        // an empty box with no text, no choices and no way on but Esc. That is
        // the same stuck state the `default` arm below exists to avoid, so it
        // gets the same treatment.
        console.error('Dialogue routed to a node that is not in the tree; ending dialogue:', nodeId);
        stopped(`Dialogue "${brief(tree.name)}" stopped: it leads to a node "${brief(nodeId)}" that does not exist.`);
        end();
        return;
      }

      // Captured while the node is still the full union — inside `default` it
      // narrows to `never`, and reading through a cast there is how a guard for
      // malformed data ends up unable to name the malformed data.
      const { type: nodeType } = currentNode;

      switch (currentNode.type) {
        case 'text': {
          // Add to history and set displayed text
          stopAt({
            displayedText: currentNode.text,
            typewriterComplete: false,
            history: [
              ...get().runtime.history.slice(1 - MAX_DIALOGUE_LIST),
              { speaker: currentNode.speaker, text: currentNode.text },
            ],
          });
          return;
        }

        case 'choice': {
          // Filter choices by condition
          const currentChoices = choicesOf(currentNode).filter(c =>
            !c.condition || evaluateCondition(c.condition, variables, work));
          // Without the work to check them all, some would be hidden for no reason.
          if (work.left < 0) break;
          stopAt({ currentChoices });
          return;
        }

        case 'condition': {
          // Evaluate and route
          const result = evaluateCondition(currentNode.condition, variables, work);
          if (work.left < 0) break;
          const next = result ? currentNode.onTrue : currentNode.onFalse;
          if (!next) {
            end();
            return;
          }
          nodeId = next;
          break;
        }

        case 'action': {
          // Execute actions and route
          const own: Record<string, unknown> = changed ?? { ...variables };
          changed = own;
          executeActions(currentNode.actions, own, owned, work);
          if (work.left < 0) break;
          if (!currentNode.next) {
            end();
            return;
          }
          nodeId = currentNode.next;
          break;
        }

        case 'end': {
          end();
          return;
        }

        default: {
          // Nothing validates `node.type` at write time — `importTree` and
          // `readDialogueTrees` both cast arbitrary JSON, and the chat
          // handlers write model output verbatim. Without this arm an unknown
          // type matches no case, leaves `currentNodeId` untouched, and the loop
          // re-enters with byte-identical state: a synchronous spin that wedges
          // the tab with no error and no Sentry event. `MAX_DIALOGUE_HOPS` bounds
          // it regardless; this ends it at the node that caused it, and says so.
          console.error(
            'Dialogue node has an unrecognized type; ending dialogue:',
            nodeType,
          );
          // The console line above is for Sentry; this one is for the author,
          // who is playtesting in the editor and not watching a devtools tab.
          // It names the node as well as the type — the console line cannot,
          // because it is the pair Sentry groups on.
          stopped(
            `Dialogue stopped: node "${brief(nodeId)}" has an unrecognised type `
            + `"${brief(nodeType)}".`,
          );
          end();
          return;
        }
      }
    }

    // The limits are a backstop for a cycle that never resolves, not something any
    // real conversation should approach. End the dialogue rather than leave
    // the player stuck on a node that will never render.
    const reason = work.left < 0
      ? 'it takes too many actions and condition checks'
      : `it passes ${MAX_DIALOGUE_HOPS} condition and action nodes`;
    console.error(
      `Dialogue exceeded ${work.left < 0 ? `${MAX_DIALOGUE_WORK} steps` : `${MAX_DIALOGUE_HOPS} node transitions`} `
      + 'without reaching text, a choice, or an end. Ending dialogue.',
    );
    // Console is not a channel an author playtesting in the editor watches.
    // `useScriptRunner` already toasts the sibling failure — a script that would
    // not terminate — and this is the same shape: a runtime hazard we detected
    // and gave up on. A dialogue that closes itself with nothing said is
    // indistinguishable from one that ended normally.
    stopped(
      `Dialogue "${brief(tree.name)}" stopped at node "${brief(nodeId)}": ${reason} before it reaches anything to show. `
      + 'If its nodes lead back to each other, give the loop a way out. Otherwise put a text node in between.',
    );
    end();
  };

  const endDialogue = (): void => {
    const wasActive = get().runtime.isActive;
    set({ runtime: IDLE });
    if (wasActive) announce({ type: 'end' });
  };

  const startDialogue = (treeId: string, objectName?: string): void => {
    runningOnlyTime = null;
    const { dialogueTrees } = get();
    const tree = getTree(dialogueTrees, treeId);
    if (!tree) {
      const from = objectName ? ` from the Dialogue Trigger on "${brief(objectName)}"` : '';
      tellOnce(`tree:${treeId}`, `Dialogue "${brief(treeId)}"${from} did not start: ${hasOwnKey(dialogueTrees, treeId)
        ? 'it could not be read.'
        : 'this scene has no dialogue with that ID. Choose another in the Dialogue Trigger or the script. '
          + 'If you made it in an older version, add it to this scene in the Dialogue Editor.'}`);
      return;
    }

    workDone += LOOKUP_COST * tree.nodes.length;
    const startNode = tree.nodes.find(n => n.id === tree.startNodeId);
    if (!startNode) {
      tellOnce(`tree:${treeId}`, `Dialogue "${brief(tree.name)}" did not start: its first node does not exist. `
        + 'Choose one with "Set as Start Node" in the Dialogue Editor.');
      return;
    }

    // The one that this replaces, if any.
    if (get().runtime.isActive) {
      set({ runtime: IDLE });
      announce({ type: 'end' });
    }
    set({
      runtime: {
        activeTreeId: treeId,
        currentNodeId: tree.startNodeId,
        isActive: true,
        displayedText: '',
        typewriterComplete: false,
        currentChoices: [],
        history: [],
      },
    });

    announce({ type: 'start', treeId });

    // Process the start node
    processCurrentNode();
  };

  const triggerDialogue = (treeId: string, objectName?: string, onlyTime?: string): void => {
    const { runtime, waitingDialogues, dialogueTrees } = get();
    // It does not wait its turn to say that it is not there.
    if (!getTree(dialogueTrees, treeId)) {
      startDialogue(treeId, objectName);
      return;
    }
    const isRunning = runtime.activeTreeId === treeId && (onlyTime === undefined || runningOnlyTime === onlyTime);
    if (isRunning || waitingDialogues.some((one) => one.treeId === treeId && (onlyTime === undefined || one.onlyTime === onlyTime))) return;
    if (!runtime.isActive && !triggerStarted && waitingDialogues.length === 0) {
      triggerStarted = true;
      startDialogue(treeId);
      runningOnlyTime = onlyTime ?? null;
    } else if (waitingDialogues.length < MAX_WAITING_DIALOGUES) {
      set({ waitingDialogues: [...waitingDialogues, { treeId, onlyTime: onlyTime ?? null }] });
    } else {
      tellOnce('waiting', `More than ${MAX_WAITING_DIALOGUES} triggered dialogues are waiting. The others were left out.`);
    }
  };

  const nextFrame = (): void => {
    // Not in the frame after a start: a trigger may have made it after the last call.
    if (triggerStarted) {
      triggerStarted = false;
      return;
    }
    const { runtime, waitingDialogues } = get();
    if (runtime.isActive || waitingDialogues.length === 0) return;
    const [next, ...others] = waitingDialogues;
    set({ waitingDialogues: others });
    triggerStarted = true;
    startDialogue(next.treeId);
    runningOnlyTime = next.onlyTime;
  };

  const advanceDialogue = (): void => {
    const { runtime, dialogueTrees } = get();
    if (!runtime.activeTreeId || !runtime.currentNodeId) return;

    const tree = getTree(dialogueTrees, runtime.activeTreeId);
    if (!tree) return;

    workDone += LOOKUP_COST * tree.nodes.length;
    const currentNode = tree.nodes.find(n => n.id === runtime.currentNodeId);
    if (!currentNode) return;

    if (currentNode.type === 'text') {
      if (currentNode.next) {
        set(state => ({
          runtime: {
            ...state.runtime,
            currentNodeId: currentNode.next,
            displayedText: '',
            typewriterComplete: false,
          },
        }));
        processCurrentNode();
      } else {
        endDialogue();
      }
    } else if (currentNode.type === 'end') {
      endDialogue();
    }
  };

  const selectChoice = (choiceId: string): void => {
    const { runtime, dialogueTrees } = get();
    if (!runtime.activeTreeId || !runtime.currentNodeId) return;

    const tree = getTree(dialogueTrees, runtime.activeTreeId);
    if (!tree) return;

    workDone += LOOKUP_COST * tree.nodes.length;
    const currentNode = tree.nodes.find(n => n.id === runtime.currentNodeId);
    if (!currentNode || currentNode.type !== 'choice') return;

    const choice = choicesOf(currentNode).find(c => c.id === choiceId);
    if (!choice) return;
    announce({ type: 'choice', choiceId: choice.id, choiceText: choice.text });
    // The editor offers this as "(End)".
    if (!choice.nextNodeId) {
      endDialogue();
      return;
    }

    set(state => ({
      runtime: {
        ...state.runtime,
        currentNodeId: choice.nextNodeId,
        displayedText: '',
        typewriterComplete: false,
        currentChoices: [],
      },
    }));

    processCurrentNode();
  };

  const skipTypewriter = (): void => {
    const { runtime, dialogueTrees } = get();
    if (!runtime.activeTreeId || !runtime.currentNodeId) return;

    const tree = getTree(dialogueTrees, runtime.activeTreeId);
    if (!tree) return;

    workDone += LOOKUP_COST * tree.nodes.length;
    const currentNode = tree.nodes.find(n => n.id === runtime.currentNodeId);
    if (!currentNode || currentNode.type !== 'text') return;

    set(state => ({
      runtime: {
        ...state.runtime,
        displayedText: currentNode.text,
        typewriterComplete: true,
      },
    }));
  };

  const setRuntimeVariable = (treeId: string, key: string, value: unknown): boolean => {
    const state = get();
    const tree = getTree(state.dialogueTrees, treeId);
    if (!tree || isUnsafeVariableKey(key)) return false;
    const variables = variablesOf(state, treeId, tree);
    const size = key.length > MAX_VARIABLE_NAME ? null : countPlainData(value, MAX_VARIABLE_SIZE);
    workDone += (size ?? MAX_VARIABLE_SIZE) + LOOKUP_COST * (tree.nodes.length + Object.keys(variables).length);
    if (size === null) {
      tellOnce('value', `The dialogue variable "${brief(key)}" was not set. It can hold text, numbers, true or false, `
        + `and lists and objects of these, up to ${MAX_VARIABLE_SIZE} values, or ${MAX_VARIABLE_SIZE * 100} characters. `
        + `Its name can have ${MAX_VARIABLE_NAME} characters.`);
      return false;
    }
    const before = sizeOfAll(variables);
    const old = Object.hasOwn(variables, key) ? textCost(key) + sizeOf(variables[key]) : 0;
    workDone += old;
    const after = before - old + textCost(key) + size;
    let grown = after - sizeOfAll(tree.variables);
    for (const [id, others] of Object.entries(state.runtimeVariables)) {
      const authored = getTree(state.dialogueTrees, id)?.variables;
      if (id !== treeId && authored) grown += sizeOfAll(others) - sizeOfAll(authored);
    }
    // One that makes them smaller is always allowed, or there would be no way back.
    if (grown > MAX_VARIABLES_SIZE && after > before) {
      tellOnce('variables', `The dialogue variable "${brief(key)}" was not set: all dialogue variables together have become too large.`);
      return false;
    }
    const next = { ...variables, [key]: value };
    sizes.set(next, after);
    set({ runtimeVariables: { ...state.runtimeVariables, [treeId]: next } });
    return true;
  };

  const resetRuntime = (keepsVariables = false): void => {
    endDialogue();
    set({ waitingDialogues: [], ...(keepsVariables ? {} : { runtimeVariables: {} }) });
    triggerStarted = false;
    told.clear();
  };

  return {
    get, startDialogue, triggerDialogue, nextFrame, advanceDialogue, selectChoice, skipTypewriter, endDialogue, setRuntimeVariable, resetRuntime, processCurrentNode,
    onEvent: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onChange: (listener) => {
      changeListeners.add(listener);
      return () => { changeListeners.delete(listener); };
    },
  };
}
