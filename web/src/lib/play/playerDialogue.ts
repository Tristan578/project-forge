/**
 * The conversations of a published game, as a stranger may see them. Built field by field, like
 * the menus (`playerGameUi.ts`). Every line of what is sent can be read in the page, so only the
 * conversations that this scene can start are, and nothing that only the editor uses.
 */
import { readDialogueTrees, type ActionNode, type ChoiceNode, type Condition, type ConditionNode, type DialogueAction, type DialogueChoice, type DialogueNode, type DialogueTree, type EndNode, type TextNode } from '@/lib/dialogue/trees';
import { readPlayDataFromSceneData } from '@/lib/scenes/scenePlayData';
import { DIALOGUE_SCENE_KEY } from '@/lib/scenes/sceneSetKeys';
import { readSceneScripts } from '@/lib/scripting/sceneScripts';
import { fields, isRecord, list, type KeysOfUnion, type Rule, type Rules } from './sentFields';

const same: Rule = (value) => value;

const condition: Rule = (value) => fields({
  type: same, variable: same, value: same, itemId: same, conditions: list(condition),
} satisfies Record<KeysOfUnion<Condition>, Rule>)(value);
const action = fields({
  type: same, key: same, value: same, itemId: same, amount: same, eventName: same,
} satisfies Record<KeysOfUnion<DialogueAction>, Rule>);
const choice = fields({ id: same, text: same, nextNodeId: same, condition } satisfies Rules<DialogueChoice>);

/** The box shows no pictures and plays no voices, and both lead to the creator's files. */
const NODES = {
  text: { id: same, type: same, speaker: same, text: same, next: same, position: null, portrait: null, voiceAsset: null } satisfies Rules<Required<TextNode>>,
  choice: { id: same, type: same, speaker: same, text: same, choices: list(choice), position: null } satisfies Rules<Required<ChoiceNode>>,
  condition: { id: same, type: same, condition, onTrue: same, onFalse: same, position: null } satisfies Rules<Required<ConditionNode>>,
  action: { id: same, type: same, actions: list(action), next: same, position: null } satisfies Rules<Required<ActionNode>>,
  end: { id: same, type: same, position: null } satisfies Rules<Required<EndNode>>,
} satisfies Record<DialogueNode['type'], Record<string, Rule | null>>;
const node: Rule = (value) => (isRecord(value) && typeof value.type === 'string' && Object.hasOwn(NODES, value.type)
  ? fields(NODES[value.type as DialogueNode['type']])(value) : null);

const tree = fields({
  id: same, startNodeId: same, nodes: list(node),
  // Scripts and conditions read what each of them is at the start.
  variables: same,
  // The editor's own word for it, which can be a note.
  name: null,
} satisfies Rules<DialogueTree>);

/** A script can put the id of a conversation together, so one that uses them can start any. */
const USES_DIALOGUE = /dialogue/i;

export interface PlayerDialogue {
  /** What to store and send under `DIALOGUE_SCENE_KEY`. Absent when this scene starts no conversation. */
  dialogue?: string;
  /** There are conversations that nobody can read. */
  isMissing: boolean;
}

/** @param scene The scene to publish. It can hold anything. */
export function makePlayerDialogue(scene: Record<string, unknown>): PlayerDialogue {
  const raw = scene[DIALOGUE_SCENE_KEY];
  if (typeof raw !== 'string') return { isMissing: false };
  let read: ReturnType<typeof readDialogueTrees>;
  try {
    const data: unknown = JSON.parse(raw);
    read = readDialogueTrees(isRecord(data) ? data.trees : null);
  } catch {
    return { isMissing: true };
  }
  const isMissing = read.dropped.length > 0;
  const startsAny = readSceneScripts(scene).scripts.some(({ source }) => USES_DIALOGUE.test(source));
  const named = new Set(Object.values(readPlayDataFromSceneData(scene).allGameComponents).flat()
    .flatMap((component) => (component.type === 'dialogueTrigger' ? [component.dialogueTrigger.treeId] : [])));
  const sent = Object.entries(read.trees).filter(([id]) => startsAny || named.has(id));
  if (sent.length === 0) return { isMissing };
  return { dialogue: JSON.stringify({ version: 1, trees: Object.fromEntries(sent.map(([id, value]) => [id, tree(value)])) }), isMissing };
}
