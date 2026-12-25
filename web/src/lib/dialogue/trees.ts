/**
 * The conversations of a project: their types, and reading them out of a file that anyone can
 * have written. Plain functions, for the editor, the server and the player of published games.
 */
import { nestsDeeperThan } from '@/lib/utils/nesting';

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

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
export function isWalkableTree(value: unknown): value is DialogueTree {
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
export function walkabilityComplaint(value: unknown): string {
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
export function repairIngestedTree(raw: unknown): unknown {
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
export function readTree(raw: unknown): DialogueTree | null {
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
