import { create } from 'zustand';
import { MAX_DIALOGUE_WORK } from '@/lib/scripting/scriptLimits';
import { showError } from '@/lib/toast';

import { nestsDeeperThan } from '@/lib/utils/nesting';
import { hasOwnKey } from '@/lib/utils/ownLookup';
import { countPlainData } from '@/lib/utils/plainData';

// ============================================================================
// Types
// ============================================================================

export interface DialogueTree {
  id: string;
  name: string;
  nodes: DialogueNode[];
  startNodeId: string;
  variables: Record<string, unknown>;
}

export type DialogueNode = TextNode | ChoiceNode | ConditionNode | ActionNode | EndNode;

interface BaseNode {
  id: string;
  position?: { x: number; y: number };
}

export interface TextNode extends BaseNode {
  type: 'text';
  speaker: string;
  text: string;
  portrait?: string;
  voiceAsset?: string;
  next: string | null;
}

export interface ChoiceNode extends BaseNode {
  type: 'choice';
  // Exact on purpose (#10306): `updateNode` merges with a bare spread, so
  // admitting `undefined` here would let a patch erase the speaker or prompt.
  speaker?: string;
  text?: string;
  choices: DialogueChoice[];
}

export interface DialogueChoice {
  id: string;
  text: string;
  nextNodeId: string | null;
  condition?: Condition;
}

export interface ConditionNode extends BaseNode {
  type: 'condition';
  condition: Condition;
  onTrue: string | null;
  onFalse: string | null;
}

export interface ActionNode extends BaseNode {
  type: 'action';
  actions: DialogueAction[];
  next: string | null;
}

export interface EndNode extends BaseNode {
  type: 'end';
}

export type Condition =
  | { type: 'equals'; variable: string; value: unknown }
  | { type: 'not_equals'; variable: string; value: unknown }
  | { type: 'greater'; variable: string; value: number }
  | { type: 'less'; variable: string; value: number }
  | { type: 'has_item'; itemId: string }
  | { type: 'and'; conditions: Condition[] }
  | { type: 'or'; conditions: Condition[] };

export type DialogueAction =
  | { type: 'set_state'; key: string; value: unknown }
  | { type: 'add_item'; itemId: string }
  | { type: 'remove_item'; itemId: string }
  | { type: 'increment'; key: string; amount: number }
  | { type: 'trigger_event'; eventName: string };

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

// ============================================================================
// Store Interface
// ============================================================================

interface DialogueStore {
  // Data - the project's, saved with every scene (`lib/scenes/projectSet.ts`)
  dialogueTrees: Record<string, DialogueTree>;
  /** `dialogueTrees` as they were last loaded or saved, to tell whether they were edited since. */
  loadedTrees: Record<string, DialogueTree>;
  /** `dialogueTrees` as they were last loaded. Saving does not change it. */
  openedTrees: Record<string, DialogueTree>;

  // Runtime
  runtime: DialogueRuntimeState;
  /**
   * Each tree's variables as the running game has changed them, by tree id. Kept apart
   * from the authored `variables`, because those are saved. Read with `variablesOf`.
   */
  runtimeVariables: Record<string, Record<string, unknown>>;
  /** Those whose trigger fired while another dialogue was running, or another trigger had this frame. */
  waitingDialogues: { treeId: string; onlyTime: string | null }[];

  // Editor
  selectedTreeId: string | null;
  selectedNodeId: string | null;

  // Tree CRUD
  addTree: (name: string, startNodeText?: string) => string;
  removeTree: (treeId: string) => void;
  updateTree: (
    treeId: string,
    updates: Partial<Pick<DialogueTree, 'name' | 'variables' | 'startNodeId'>>,
  ) => void;
  duplicateTree: (treeId: string) => string | null;

  // Node CRUD
  addNode: (treeId: string, node: DialogueNode) => void;
  updateNode: (treeId: string, nodeId: string, updates: Partial<DialogueNode>) => void;
  removeNode: (treeId: string, nodeId: string) => void;

  // Runtime actions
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
  /** End the dialogue and drop what the game changed, when Play starts or stops. */
  resetRuntime: () => void;

  // Editor
  selectTree: (treeId: string | null) => void;
  selectNode: (nodeId: string | null) => void;

  // Persistence
  /** Add trees under their own ids. One whose id is already in use is left out. */
  addTrees: (trees: DialogueTree[]) => void;
  /**
   * Replace every tree, when another project is opened or the author chose another set.
   * Loading a scene of the same project does not (`lib/scenes/projectSet.ts`).
   * @param unsaved Set when `trees` is not what is stored, so that it counts as an edit.
   */
  loadTrees: (trees: Record<string, DialogueTree>, unsaved?: boolean) => void;
  /** Whether a tree changed since the trees were loaded or saved. */
  editedSinceLoad: () => boolean;
  /** Whether the author edited them since the project was opened, saved or not. */
  editedSinceOpen: () => boolean;
  /** The trees have just been written with a scene. */
  markSaved: () => void;

  // Import/Export
  exportTree: (treeId: string) => string | null;
  importTree: (jsonData: string) => string | null;

  // Internal helper
  processCurrentNode: () => void;
}

// ============================================================================
// Helpers
// ============================================================================

function generateId(prefix: string): string {
  const timestamp = Date.now();
  // A copy gives each of its nodes an id in the same millisecond, so this has to be a wide range.
  const random = Math.floor(Math.random() * 1e12);
  return `${prefix}_${timestamp}_${random}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

export { MAX_DIALOGUE_WORK };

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
 * How deeply `evaluateCondition` will descend through nested `and`/`or` groups
 * before treating the condition as unsatisfied.
 *
 * The evaluator recurses, and `JSON.parse` does not: V8 parses object nesting
 * iteratively, so `importTree` accepts a condition thousands of levels deep
 * that then overflows the stack when it is evaluated. That `RangeError` escapes
 * `processCurrentNode` and takes down the play session — the same failure
 * `MAX_DIALOGUE_HOPS` exists to prevent, reached through the other recursion in
 * this file (PF-1146).
 *
 * 64 is far past any authored condition and two orders of magnitude below where
 * the stack actually gives out.
 */
export const MAX_CONDITION_DEPTH = 64;

/**
 * How deeply a tree from a file may nest. A condition at `MAX_CONDITION_DEPTH` takes two
 * levels for each group. A tree without a limit could load and then never be saved again.
 */
export const MAX_TREE_DEPTH = 2 * MAX_CONDITION_DEPTH + 20;

/**
 * A tree that cannot be walked is not a tree. `importTree` and
 * `readDialogueTrees` both cast arbitrary JSON to `DialogueTree` with no
 * runtime shape check, so every field below is a value some model or file
 * chose — checking the id alone leaves `tree.nodes.find` and
 * `variables[key]` one frame away from throwing on the same hostile input.
 *
 * `nodes` is walked element-wise because `[null]` survives `Array.isArray` and
 * throws inside the very first `.find`. That is O(n) on a lookup whose callers
 * are already O(n) over the same array.
 *
 * `startNodeId` is where every walk begins and is rendered as a string by the
 * editor (`startNodeId.slice(...)`), so a tree without one is not walkable either
 * — approving it would hand the editor a tree that crashes its own panel.
 *
 * What this deliberately does NOT check is the type-specific payload of each
 * node: a `choice` node's `choices`, a `text` node's `text`. Those are read in
 * more places than a boundary can enumerate, and refusing a whole tree because
 * one node is malformed would take away the author's only view of the node they
 * need to fix. They are guarded where they are read instead — `choicesOf` below,
 * and the editor's own node label.
 */
function isWalkableTree(value: unknown): value is DialogueTree {
  return isPlainRecord(value)
    && Array.isArray(value.nodes)
    && everyNodeIsRecord(value.nodes)
    && isPlainRecord(value.variables)
    && typeof value.startNodeId === 'string';
}

/**
 * `Array.prototype.every` SKIPS holes, so `new Array(3).every(isPlainRecord)` is
 * `true` and a sparse `nodes` array clears the walkability check above — after
 * which `nodes.find`, which does NOT skip holes, throws on `undefined.id`. The
 * guard would have vouched for the exact tree it exists to turn away.
 *
 * `some`, `filter` and `forEach` skip holes too, so there is no callback form
 * that closes this; indexing explicitly is the only shape that sees every slot.
 * `JSON.parse` cannot produce a hole, but `addTree` and `updateTree` take a
 * caller-built array, and both feed this same check.
 */
function everyNodeIsRecord(nodes: unknown[]): boolean {
  for (let i = 0; i < nodes.length; i += 1) {
    if (!isPlainRecord(nodes[i])) return false;
  }
  return true;
}

/**
 * Name what a rejected tree is missing, rather than reciting every requirement.
 *
 * `isWalkableTree` is a boolean, so the message next to it had to list all three
 * fields and leave the author to work out which one their tree failed. The
 * clauses below are in the same order as the checks they mirror; keeping them in
 * step is the cost of the better message, and the tests pin one case per clause.
 */
function walkabilityComplaint(value: unknown): string {
  if (!isPlainRecord(value)) return 'it is not an object';
  const missing: string[] = [];
  if (!Array.isArray(value.nodes) || !everyNodeIsRecord(value.nodes)) {
    missing.push('a `nodes` array of objects');
  }
  if (!isPlainRecord(value.variables)) missing.push('a `variables` object');
  if (typeof value.startNodeId !== 'string') missing.push('a string `startNodeId`');
  return missing.length > 0 ? `it needs ${missing.join(' and ')}` : 'it cannot be walked';
}

/**
 * Give an ingested tree the state bag the runtime needs.
 *
 * `isWalkableTree` refuses a tree whose `variables` is not a record, because
 * every condition and action reads through it and `Object.hasOwn(null, k)`
 * throws. But omitting an empty bag is a benign thing for a model or a
 * hand-written `.json` to do, and refusing the whole tree for it would mean the
 * import reports success and the tree then never runs, with nothing said. So the
 * bag is repaired once, at the boundary where untrusted JSON enters, and the
 * guard downstream stays strict about what it will walk.
 *
 * Only `variables` is repaired. A missing or unwalkable `nodes` array is not
 * defaulted to `[]` — that would turn a broken tree into a silently empty one.
 */
function withVariableBag(tree: unknown): unknown {
  if (!isPlainRecord(tree) || isPlainRecord(tree.variables)) return tree;
  return { ...tree, variables: {} };
}

/**
 * Look a tree up by id without walking the prototype chain, and answer only with
 * a tree that can actually be walked.
 *
 * A bare `dialogueTrees[id]` answers `Object.prototype` for the id `"__proto__"`
 * and a function for `"constructor"` — both truthy, so the `if (!tree) return`
 * that follows every one of these lookups passes an id naming no tree straight
 * through to `tree.nodes.find(...)`, which throws on `undefined`. The ids are
 * reachable: dialogue trees are LLM-authored (the chat handlers write model
 * output into this store verbatim) and can also arrive from localStorage or an
 * imported `.json` — which is the same reason the shape is checked below.
 */
export function getTree(
  trees: Record<string, DialogueTree>,
  treeId: string | null | undefined,
): DialogueTree | undefined {
  // The id is allowed to be absent because the two ids that reach here most often
  // — `runtime.activeTreeId` and `selectedTreeId` — are `string | null`, and a
  // caller forced to write `id ? getTree(...) : undefined` is a second guard shape
  // that can disagree with this one. The `typeof` check is not cosmetic: without
  // it `Object.hasOwn(trees, null)` coerces to the key `"null"`, so a tree
  // genuinely named `null` would answer a lookup for "no tree selected".
  if (typeof treeId !== 'string') return undefined;
  // The container is checked too. `readDialogueTrees` normalizes a non-record
  // blob away, but this function does not receive the store's map — it receives
  // whatever its caller passed, from eight call sites that read it through a
  // Zustand selector, and `Object.hasOwn(null, id)` throws rather than returning
  // false. A guard that crashes on the input it exists to reject is not a guard,
  // so the two checks are deliberately independent rather than one relying on
  // the other having run.
  if (!isPlainRecord(trees) || !Object.hasOwn(trees, treeId)) return undefined;
  const tree = trees[treeId];
  return isWalkableTree(tree) ? tree : undefined;
}

/**
 * The iteration counterpart of `getTree`.
 *
 * `getTree` guards a read by id; it says nothing about a read of the whole map,
 * and four call sites did exactly that — `Object.values(dialogueTrees)` and then
 * `tree.nodes`, `tree.id` or `tree.name`. Those bypass the guard entirely, so one
 * unwalkable entry throws out of a React render or, in the chat context builder,
 * silently deletes the entire Dialogue Trees section from what the model gets to see.
 *
 * A bad entry is skipped rather than repaired: an author with one corrupt tree
 * keeps every other tree in the panel.
 */
export function listTrees(trees: Record<string, DialogueTree>): DialogueTree[] {
  if (!isPlainRecord(trees)) return [];
  return Object.values(trees).filter(isWalkableTree);
}

/**
 * `getTree` vouches for the tree, not for what each node carries: a node is a
 * plain object, but `choices` on it is still whatever the JSON said. Every walk
 * over it goes through here so a `"choices": "nope"` node reads as a choice node
 * with nothing to choose instead of throwing `filter is not a function`.
 *
 * The parameter is deliberately NOT `ChoiceNode`. Typed as that, TypeScript
 * believes `node.choices` is already `DialogueChoice[]`, which makes the
 * `Array.isArray` below read as dead code and — worse — makes the helper
 * unusable at the seven sites outside this store that hold a node they got from
 * the same untrusted JSON. `unknown` is the honest type of a field that came
 * from a file.
 */
export function choicesOf(node: { choices?: unknown }): DialogueChoice[] {
  return Array.isArray(node.choices) ? node.choices : [];
}

/**
 * The same contract for the two other node payloads read outside this store.
 *
 * This is not a new rule — the store's own walk already refuses a non-array
 * `actions` (`executeActions`) and a non-record `condition` (`evaluateCondition`).
 * It is that rule made reusable, because the node inspector reads the identical
 * fields off the identical untrusted node and had no guard at all: it renders
 * `(malformed actions)` in the node's label, which invites the author to expand
 * exactly the node whose detail pane then threw on `.actions.length`. Throwing on
 * expand hides the only screen that could fix the tree.
 */
export function actionsOf(node: { actions?: unknown }): DialogueAction[] {
  return Array.isArray(node.actions) ? node.actions : [];
}

/**
 * `null` rather than a repaired object: a condition with no recognised `type`
 * evaluates as `false`, and inventing one here would let the editor write a shape
 * the walk still refuses while showing the author a filled-in form.
 *
 * Takes `object`, not the `{ condition?: unknown }` its two siblings take. That
 * shape is an all-optional weak type, and the one call site hands it a node that
 * has NOT been narrowed to `'condition'` yet — which is the whole point, since the
 * guard runs before the pane knows what it is looking at. `TextNode` shares no
 * property with a weak type, so TS rejects the call the guard exists to serve.
 */
export function conditionOf(node: object): Condition | null {
  const condition = (node as { condition?: unknown }).condition;
  return isPlainRecord(condition) ? (condition as unknown as Condition) : null;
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
  state: Pick<DialogueStore, 'runtimeVariables'>,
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

/**
 * Repair the members a corrupt file can carry, without inventing the structure
 * a tree is missing.
 *
 * The two ingest points meet two different kinds of damage, and they need
 * different answers. A `null` sitting in an otherwise-good `nodes` array, a
 * `choice` node with no `choices` key, an `action` node whose `actions` is
 * `null`, a `variables` bag that was never written: each is ONE member of a tree
 * whose shape is intact, and each is fatal to a reader that trusts the element
 * type it was declared — `tree.nodes.find(n => n.id === ...)` (five call sites),
 * `currentNode.choices.filter(c => c.condition)` and `for (const action of
 * actions)` all dereference with no guard. Refusing the whole tree over one of
 * them takes the author's content away to fix a member they could have been
 * shown instead, so those are repaired here and the author is told the count.
 *
 * A tree with no `nodes` array at all, or no `startNodeId`, or that is not an
 * object, is a different thing: there is nothing to repair without inventing it,
 * and defaulting `nodes` to `[]` would turn a broken tree into a silently empty
 * one that imports "successfully" and then never runs. Those are handed on
 * exactly as they arrived, so `isWalkableTree` refuses them and
 * `walkabilityComplaint` names what was missing.
 *
 * Repair therefore runs FIRST and the guard runs after it: the guard's verdict
 * is about the tree that would actually be stored, not about the bytes on disk.
 */
function repairIngestedTree(raw: unknown): unknown {
  const tree = withVariableBag(raw);
  if (!isPlainRecord(tree) || !Array.isArray(tree.nodes)) return tree;
  // `filter` drops holes as well as non-records — it is the one array method
  // whose hole-skipping is the behaviour wanted here.
  //
  // A node whose `id` is not a string is dropped alongside them, because every
  // reader matches ids with `===` against a string: `nodes.find(n => n.id ===
  // currentNodeId)` can never reach a node numbered `5`, so it is content that
  // imports successfully and is then unreachable forever. Worse, the editor's
  // "Set as Start Node" button hands that same id to `updateTree`, where
  // `isWalkableTree` rejects the whole update over `typeof startNodeId` — the
  // button does nothing, says nothing, and keeps doing nothing. Dropping the
  // node at the door turns both of those into the one thing the author can act
  // on: a counted drop reported by `droppedNodeCount`.
  const nodes = tree.nodes.filter(hasStringId).map(repairNode);
  return { ...tree, name: textOr(tree.name, 'Untitled'), nodes };
}

/**
 * A record with a usable `id`, in one predicate so `filter` narrows to it.
 *
 * Written as a type guard rather than two chained filters because the `map` that
 * follows takes `Record<string, unknown>`, and a plain boolean callback would
 * leave the array typed `unknown[]`.
 */
function hasStringId(value: unknown): value is Record<string, unknown> {
  return isPlainRecord(value) && typeof value.id === 'string';
}

const textOr = (value: unknown, fallback: string) =>
  (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback);
const linkOrNull = (value: unknown) => (typeof value === 'string' ? value : null);

/** Fields of a node that name another node. */
const LINKS = ['next', 'onTrue', 'onFalse'];
/** Fields of a node that are shown as text. */
const TEXTS = ['speaker', 'text'];

/**
 * Give each field that is drawn or followed the type its readers assume. A scene can
 * come from anyone, and React throws on an object where it expects text. Fields that
 * are missing stay missing, and fields this file does not know are kept.
 */
function repairNode(raw: Record<string, unknown>): Record<string, unknown> {
  const node = { ...raw, type: textOr(raw.type, 'unknown') } as Record<string, unknown>;
  for (const key of LINKS) if (key in node) node[key] = linkOrNull(node[key]);
  for (const key of TEXTS) if (key in node) node[key] = textOr(node[key], '');
  // A `choice` node with no `choices` key is as fatal as one with a null member:
  // `currentNode.choices.filter(...)` throws either way.
  if (node.type === 'choice') {
    const choices = Array.isArray(node.choices) ? node.choices.filter(isPlainRecord) : [];
    node.choices = choices.map((choice, index) => ({
      ...choice,
      id: textOr(choice.id, `choice_${index}`),
      text: textOr(choice.text, ''),
      nextNodeId: linkOrNull(choice.nextNodeId),
    }));
  }
  if (node.type === 'action') {
    node.actions = Array.isArray(node.actions) ? node.actions.filter(isPlainRecord) : [];
  }
  if (isPlainRecord(node.condition) && 'variable' in node.condition) {
    node.condition = { ...node.condition, variable: textOr(node.condition.variable, '') };
  }
  return node;
}

/**
 * How many `nodes` entries the repair above dropped, for the one message that
 * can report it.
 *
 * A node disappearing in silence is the same harm as a tree disappearing in
 * silence: the author's tree comes back one node short, and the editor's view of
 * it is identical to a tree that never had that node. Counting after the fact
 * keeps `repairIngestedTree` a pure function of its input.
 */
function droppedNodeCount(raw: unknown, repaired: unknown): number {
  if (!isPlainRecord(raw) || !Array.isArray(raw.nodes)) return 0;
  if (!isPlainRecord(repaired) || !Array.isArray(repaired.nodes)) return 0;
  return raw.nodes.length - repaired.nodes.length;
}

/** An id for a tree whose own cannot be used. The same each time, so that the tree is known again. */
function derivedTreeId(id: string): string {
  // Two FNV-1a hashes with different starts: 64 bits, so that two ids do not meet by chance.
  const hash = (start: number) => {
    let value = start;
    for (let i = 0; i < id.length; i += 1) value = Math.imul(value ^ id.charCodeAt(i), 0x01000193);
    return (value >>> 0).toString(36);
  };
  return `tree_${hash(0x811c9dc5)}_${hash(0x1234567)}`;
}

/** Every id the editor makes fits this. `__proto__` does not. */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** A tree from a file, repaired, or `null` when it cannot be walked or could not be saved again. */
function readTree(raw: unknown): DialogueTree | null {
  if (nestsDeeperThan(raw, MAX_TREE_DEPTH)) {
    console.warn('[dialogue] refusing a tree that is nested too deeply');
    return null;
  }
  const tree = repairIngestedTree(raw);
  if (!isWalkableTree(tree)) return null;
  const droppedNodes = droppedNodeCount(raw, tree);
  if (droppedNodes > 0) {
    // The tree still loads and plays, so this is a note for whoever looks at a
    // corrupt file, not an interruption for the author.
    console.warn(`[dialogue] dropped ${droppedNodes} node(s) that were not objects with a string id`);
  }
  return tree;
}

/**
 * Read a map of trees out of parsed, untrusted JSON.
 *
 * What cannot be walked is dropped, not kept: a `null` in the map throws in every
 * read of the whole map, so keeping one bad entry costs the whole panel. The caller
 * gets the names of the dropped ones, or their ids, because a tree that vanishes silently is not something an
 * author can act on.
 * @throws When `value` is not an object, so that there is no map to read.
 */
export function readDialogueTrees(value: unknown): { trees: Record<string, DialogueTree>; dropped: string[] } {
  if (!isPlainRecord(value)) {
    throw new Error(`The dialogue trees are not an object (got ${value === null ? 'null' : typeof value}).`);
  }
  const kept: Array<[string, DialogueTree]> = [];
  const dropped: string[] = [];
  const usedIds = new Set(Object.keys(value));
  for (const [id, raw] of Object.entries(value)) {
    const tree = readTree(raw);
    if (!tree) {
      dropped.push(isPlainRecord(raw) && typeof raw.name === 'string' && raw.name.trim() ? raw.name : id);
      continue;
    }
    // Ids reach the AI's instructions and tool calls, where any other text could pose as
    // an instruction. The tree itself is fine, so it gets a new id.
    let safeId = id;
    if (!PLAIN_ID.test(id)) {
      const derived = derivedTreeId(id);
      safeId = derived;
      for (let n = 2; usedIds.has(safeId); n += 1) safeId = `${derived}_${n}`;
      usedIds.add(safeId);
      console.warn(`[dialogue] a tree had an id that is not a plain identifier; it is now "${safeId}"`);
    }
    // The editor acts on `tree.id`, so an id that is not the tree's key names another tree or none.
    kept.push([safeId, { ...tree, id: safeId }]);
  }
  return { trees: Object.fromEntries(kept), dropped };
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

// ============================================================================
// Store
// ============================================================================

const IDLE: DialogueRuntimeState = {
  activeTreeId: null,
  currentNodeId: null,
  isActive: false,
  displayedText: '',
  typewriterComplete: false,
  currentChoices: [],
  history: [],
};

const NO_TREES: Record<string, DialogueTree> = {};

let reportToAuthor: ((message: string) => void) | null = null;

/** Where to write why a dialogue was stopped, besides the toast, which goes away. */
export function setDialogueReporter(report: ((message: string) => void) | null): void {
  reportToAuthor = report;
}

/** A name or id short enough for a message. */
function brief(name: unknown): string {
  const text = String(name);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

function tellAuthor(message: string): void {
  showError(message);
  reportToAuthor?.(message);
}

/** What the author has been told in this session. */
const told = new Set<string>();
/** A script can name a new tree each time, and must not fill the console with it. */
const MAX_TOLD = 20;

/** Say something in the script console, once per session for each `about`. */
function tellOnce(about: string, message: string): void {
  if (told.has(about) || told.size >= MAX_TOLD) return;
  told.add(about);
  reportToAuthor?.(message);
}

/** Whether a trigger has started a dialogue in this frame. */
let triggerStarted = false;
/** The object whose only dialogue is running. */
let runningOnlyTime: string | null = null;

const dialogueListeners = new Set<(event: DialogueEvent) => void>();

/** Hear about each dialogue that starts or ends, and each choice. Returns a function that stops it. */
export function onDialogueEvent(listener: (event: DialogueEvent) => void): () => void {
  dialogueListeners.add(listener);
  return () => { dialogueListeners.delete(listener); };
}

function announce(event: DialogueEvent): void {
  for (const listener of dialogueListeners) {
    try {
      listener(event);
    } catch (error) {
      // The caller may be loading a scene, which must not stop halfway.
      console.error(`[dialogue] a listener failed on '${event.type}':`, error);
    }
  }
}

export const useDialogueStore = create<DialogueStore>((set, get) => ({
  dialogueTrees: NO_TREES,
  loadedTrees: NO_TREES,
  openedTrees: NO_TREES,
  runtime: IDLE,
  runtimeVariables: {},
  waitingDialogues: [],
  selectedTreeId: null,
  selectedNodeId: null,

  // Tree CRUD
  addTree: (name: string, startNodeText?: string) => {
    const treeId = generateId('tree');
    const startNodeId = generateId('node');

    const startNode: TextNode = {
      id: startNodeId,
      type: 'text',
      speaker: 'Narrator',
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank start-node text is unset; falls back to placeholder dialogue text
      text: startNodeText || 'Welcome to the dialogue.',
      next: null,
      position: { x: 100, y: 100 },
    };

    const tree: DialogueTree = {
      id: treeId,
      name,
      nodes: [startNode],
      startNodeId,
      variables: {},
    };

    set(state => ({
      dialogueTrees: { ...state.dialogueTrees, [treeId]: tree },
    }));

    return treeId;
  },

  removeTree: (treeId: string) => {
    // The one mutator that reads no tree, so it takes the membership half of the
    // guard rather than `getTree`. `delete` of a non-own key is content-safe — it
    // does not touch `Object.prototype` — but without this the store still swapped
    // in a fresh `dialogueTrees` object for an id that named nothing, which marks
    // the scene as edited and re-renders every subscriber over a no-op.
    if (!hasOwnKey(get().dialogueTrees, treeId)) return;

    set(state => {
      const newTrees = { ...state.dialogueTrees };
      delete newTrees[treeId];
      return {
        dialogueTrees: newTrees,
        selectedTreeId: state.selectedTreeId === treeId ? null : state.selectedTreeId,
      };
    });
  },

  // `startNodeId` is in the accepted set because the editor's "Set as Start
  // Node" button has always written it — it just had to lie about the type to
  // get past the compiler (`as Partial<DialogueTree>`), which is precisely the
  // shape that hides a silently-dropped field. The guard below is what decides
  // whether the write lands, and it already reads `startNodeId`; the type now
  // agrees with it.
  updateTree: (
    treeId: string,
    updates: Partial<Pick<DialogueTree, 'name' | 'variables' | 'startNodeId'>>,
  ) => {
    set(state => {
      const tree = getTree(state.dialogueTrees, treeId);
      if (!tree) return state;

      const updated = { ...tree, ...updates };
      // `importTree` and `readDialogueTrees` now refuse an unwalkable tree,
      // which leaves this as the last way one could still enter the map. The
      // parameter is typed, but the chat handlers fill it from model output, and
      // a `variables` that is not a record makes the tree unreadable by every
      // guard downstream — stored, saved, and then silently dropped on the next
      // load, taking the author's other edits to that tree with it.
      if (!isWalkableTree(updated)) {
        console.warn(
          `[dialogue] refusing an update to tree "${treeId}" that would leave it unwalkable: `
          + `${walkabilityComplaint(updated)}`,
        );
        return state;
      }

      return {
        dialogueTrees: { ...state.dialogueTrees, [treeId]: updated },
      };
    });
  },

  duplicateTree: (treeId: string) => {
    const tree = getTree(get().dialogueTrees, treeId);
    if (!tree) return null;

    const newTreeId = generateId('tree');
    const idMap = new Map<string, string>();

    // Generate new IDs for all nodes
    tree.nodes.forEach(node => {
      idMap.set(node.id, generateId('node'));
    });

    // Clone nodes with new IDs and updated references
    const newNodes = tree.nodes.map(node => {
      const newId = idMap.get(node.id)!;
      const baseNode = { ...node, id: newId };

      switch (node.type) {
        case 'text':
          return { ...baseNode, next: node.next ? idMap.get(node.next) ?? null : null };
        case 'choice':
          return {
            ...baseNode,
            choices: choicesOf(node).map(c => ({
              ...c,
              nextNodeId: c.nextNodeId ? idMap.get(c.nextNodeId) ?? null : null,
            })),
          };
        case 'condition':
          return {
            ...baseNode,
            onTrue: node.onTrue ? idMap.get(node.onTrue) ?? null : null,
            onFalse: node.onFalse ? idMap.get(node.onFalse) ?? null : null,
          };
        case 'action':
          return { ...baseNode, next: node.next ? idMap.get(node.next) ?? null : null };
        case 'end':
          return baseNode;
        default:
          return baseNode;
      }
    });

    const newTree: DialogueTree = {
      id: newTreeId,
      name: `${tree.name} (Copy)`,
      nodes: newNodes as DialogueNode[],
      // A start that names no node stays as it is; without one the copy could not be saved.
      startNodeId: idMap.get(tree.startNodeId) ?? tree.startNodeId,
      variables: { ...tree.variables },
    };

    set(state => ({
      dialogueTrees: { ...state.dialogueTrees, [newTreeId]: newTree },
    }));

    return newTreeId;
  },

  // Node CRUD
  addNode: (treeId: string, node: DialogueNode) => {
    set(state => {
      const tree = getTree(state.dialogueTrees, treeId);
      if (!tree) return state;

      return {
        dialogueTrees: {
          ...state.dialogueTrees,
          [treeId]: {
            ...tree,
            nodes: [...tree.nodes, node],
          },
        },
      };
    });
  },

  updateNode: (treeId: string, nodeId: string, updates: Partial<DialogueNode>) => {
    set(state => {
      const tree = getTree(state.dialogueTrees, treeId);
      if (!tree) return state;

      const nodeIndex = tree.nodes.findIndex(n => n.id === nodeId);
      if (nodeIndex === -1) return state;

      const newNodes = [...tree.nodes];
      newNodes[nodeIndex] = { ...newNodes[nodeIndex], ...updates } as DialogueNode;

      return {
        dialogueTrees: {
          ...state.dialogueTrees,
          [treeId]: { ...tree, nodes: newNodes },
        },
      };
    });
  },

  removeNode: (treeId: string, nodeId: string) => {
    set(state => {
      const tree = getTree(state.dialogueTrees, treeId);
      if (!tree) return state;
      if (nodeId === tree.startNodeId) return state; // Can't delete start node

      // Remove the node
      const newNodes = tree.nodes.filter(n => n.id !== nodeId);

      // Clean up references to this node
      const cleanedNodes = newNodes.map(node => {
        switch (node.type) {
          case 'text':
            return node.next === nodeId ? { ...node, next: null } : node;
          case 'choice':
            return {
              ...node,
              choices: choicesOf(node).map(c =>
                c.nextNodeId === nodeId ? { ...c, nextNodeId: null } : c
              ),
            };
          case 'condition':
            return {
              ...node,
              onTrue: node.onTrue === nodeId ? null : node.onTrue,
              onFalse: node.onFalse === nodeId ? null : node.onFalse,
            };
          case 'action':
            return node.next === nodeId ? { ...node, next: null } : node;
          default:
            return node;
        }
      });

      return {
        dialogueTrees: {
          ...state.dialogueTrees,
          [treeId]: { ...tree, nodes: cleanedNodes },
        },
        selectedNodeId: state.selectedNodeId === nodeId ? null : state.selectedNodeId,
      };
    });
  },

  // Runtime actions
  startDialogue: (treeId: string, objectName) => {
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
    get().processCurrentNode();
  },

  triggerDialogue: (treeId, objectName, onlyTime) => {
    const { runtime, waitingDialogues, startDialogue, dialogueTrees } = get();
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
  },

  nextFrame: () => {
    // Not in the frame after a start: a trigger may have made it after the last call.
    if (triggerStarted) {
      triggerStarted = false;
      return;
    }
    const { runtime, waitingDialogues, startDialogue } = get();
    if (runtime.isActive || waitingDialogues.length === 0) return;
    const [next, ...others] = waitingDialogues;
    set({ waitingDialogues: others });
    triggerStarted = true;
    startDialogue(next.treeId);
    runningOnlyTime = next.onlyTime;
  },

  advanceDialogue: () => {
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
        get().processCurrentNode();
      } else {
        get().endDialogue();
      }
    } else if (currentNode.type === 'end') {
      get().endDialogue();
    }
  },

  selectChoice: (choiceId: string) => {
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
      get().endDialogue();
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

    get().processCurrentNode();
  },

  skipTypewriter: () => {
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
  },

  endDialogue: () => {
    const wasActive = get().runtime.isActive;
    set({ runtime: IDLE });
    if (wasActive) announce({ type: 'end' });
  },

  setRuntimeVariable: (treeId, key, value) => {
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
  },

  resetRuntime: () => {
    get().endDialogue();
    set({ waitingDialogues: [], runtimeVariables: {} });
    triggerStarted = false;
    told.clear();
  },

  // Editor
  selectTree: (treeId: string | null) => {
    set({ selectedTreeId: treeId, selectedNodeId: null });
  },

  selectNode: (nodeId: string | null) => {
    set({ selectedNodeId: nodeId });
  },

  // Persistence
  addTrees: (trees) => set((state) => {
    const added = trees.filter((tree) => !Object.hasOwn(state.dialogueTrees, tree.id));
    if (added.length === 0) return state;
    return { dialogueTrees: { ...state.dialogueTrees, ...Object.fromEntries(added.map((tree) => [tree.id, tree])) } };
  }),

  loadTrees: (trees, unsaved = false) => {
    // A dialogue of the previous project would stay on screen with nothing left to show.
    get().resetRuntime();
    set({
      dialogueTrees: trees,
      loadedTrees: unsaved ? {} : trees,
      openedTrees: unsaved ? {} : trees,
      selectedTreeId: null,
      selectedNodeId: null,
    });
  },

  editedSinceLoad: () => get().dialogueTrees !== get().loadedTrees,

  editedSinceOpen: () => get().dialogueTrees !== get().openedTrees,

  markSaved: () => set(({ dialogueTrees }) => ({ loadedTrees: dialogueTrees })),

  // Import/Export
  exportTree: (treeId: string) => {
    const tree = getTree(get().dialogueTrees, treeId);
    if (!tree) return null;

    try {
      return JSON.stringify(tree, null, 2);
    } catch (error) {
      console.error('Failed to export tree:', error);
      return null;
    }
  },

  importTree: (jsonData: string) => {
    try {
      const raw: unknown = JSON.parse(jsonData);
      const tree = readTree(raw);

      // Refuse rather than store what the repair could not make walkable. An
      // import that returns a treeId for a tree `getTree` will then refuse
      // forever is the same "reports success, never runs" harm the variable-bag
      // repair exists to prevent — reproduced for `nodes`. Both callers already
      // handle `null` by telling the author the import failed, which is the
      // outcome they need.
      if (!tree) {
        console.error(
          `[dialogue] refusing to import a tree that cannot be walked: ${walkabilityComplaint(repairIngestedTree(raw))}`,
        );
        return null;
      }
      const newTreeId = generateId('tree');

      const newTree: DialogueTree = {
        ...tree,
        id: newTreeId,
        name: `${tree.name} (Imported)`,
      };

      set(state => ({
        dialogueTrees: { ...state.dialogueTrees, [newTreeId]: newTree },
      }));

      return newTreeId;
    } catch (error) {
      console.error('Failed to import tree:', error);
      return null;
    }
  },

  // Internal helper to process current node
  processCurrentNode: () => {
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
      get().endDialogue();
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
        tellAuthor(`Dialogue "${brief(tree.name)}" stopped: it leads to a node "${brief(nodeId)}" that does not exist.`);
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
            typewriterComplete: true,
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
          tellAuthor(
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
    tellAuthor(
      `Dialogue "${brief(tree.name)}" stopped at node "${brief(nodeId)}": ${reason} before it reaches anything to show. `
      + 'If its nodes lead back to each other, give the loop a way out. Otherwise put a text node in between.',
    );
    end();
  },
}));

