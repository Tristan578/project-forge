/**
 * Which conversations of a project belong to a published game: those that its scenes can start.
 * The others can be unfinished, and are the author's own business. Publishing, a remix and a fork
 * keep only these, and the player gets only these.
 */
import { readDialogueTrees, type DialogueTree } from '@/lib/dialogue/trees';
import { readPlayDataFromSceneData } from '@/lib/scenes/scenePlayData';
import { DIALOGUE_SCENE_KEY, withOwnScreensOnly } from '@/lib/scenes/sceneSetKeys';
import { readSceneScripts } from '@/lib/scripting/sceneScripts';
import { isRecord } from './sentFields';

/** A call that names its conversation in the script, as `forge.dialogue.start("gate")`. */
const NAMES_ONE = /\bforge\s*\.\s*dialogue\s*\.\s*(?:start|setVariable|getVariable)\s*\(\s*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\$]*)`)\s*(?=[,)])/g;
/** One that is about the conversation that is open. */
const NAMES_NONE = /\bforge\s*\.\s*dialogue\s*\.\s*(?:isActive|end|advance|skip|onStart|onEnd|onChoice)\s*\(/g;

/** The ids that scripts name, or `null` when they can put any id together. */
function namedInScripts(scenes: readonly unknown[]): Set<string> | null {
  const named = new Set<string>();
  for (const { source } of scenes.flatMap((scene) => readSceneScripts(scene).scripts)) {
    for (const [, double, single, template] of source.matchAll(NAMES_ONE)) named.add(double ?? single ?? template);
    if (/dialogue/i.test(source.replace(NAMES_ONE, '').replace(NAMES_NONE, ''))) return null;
  }
  return named;
}

export interface GameConversations {
  trees: Record<string, DialogueTree>;
  /** Some cannot be read. Nothing can start those. */
  hasUnreadable: boolean;
}

/**
 * @param raw What a scene has under `DIALOGUE_SCENE_KEY`. It can be anything.
 * @param scenes Every scene of the game.
 */
export function conversationsOfGame(raw: unknown, scenes: readonly unknown[]): GameConversations {
  if (raw === undefined || raw === null) return { trees: {}, hasUnreadable: false };
  let read: ReturnType<typeof readDialogueTrees>;
  try {
    const data: unknown = JSON.parse(raw as string);
    read = readDialogueTrees(isRecord(data) ? data.trees : null);
  } catch {
    return { trees: {}, hasUnreadable: true };
  }
  const inScripts = namedInScripts(scenes);
  const inTriggers = new Set(scenes.flatMap((scene) => Object.values(readPlayDataFromSceneData(scene).allGameComponents).flat())
    .flatMap((component) => (component.type === 'dialogueTrigger' ? [component.dialogueTrigger.treeId] : [])));
  return {
    trees: Object.fromEntries(Object.entries(read.trees).filter(([id]) => inScripts === null || inScripts.has(id) || inTriggers.has(id))),
    hasUnreadable: read.dropped.length > 0,
  };
}

/**
 * A copy of a scene with only what belongs to a game made of it: the screens that show in it and
 * the conversations that it can start. For what is stored as a published game, and for a remix or
 * a fork of one, which can have been published before this left anything out. Where the author
 * put the parts of a conversation in the editor stays behind, too.
 */
export function withOwnPartsOnly(sceneData: Record<string, unknown>): Record<string, unknown> {
  const scene = withOwnScreensOnly(sceneData);
  if (!Object.hasOwn(scene, DIALOGUE_SCENE_KEY)) return scene;
  const { [DIALOGUE_SCENE_KEY]: raw, ...rest } = scene;
  const { trees } = conversationsOfGame(raw, [scene]);
  const own = Object.fromEntries(Object.entries(trees).map(([id, tree]) =>
    [id, { ...tree, nodes: tree.nodes.map(({ position: _position, ...node }) => node) }]));
  return Object.keys(own).length === 0 ? rest : { ...rest, [DIALOGUE_SCENE_KEY]: JSON.stringify({ version: 1, trees: own }) };
}
