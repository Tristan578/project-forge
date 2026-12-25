import { describe, expect, it } from 'vitest';
import { readDialogueTrees } from '@/lib/dialogue/trees';
import { makePlayerDialogue } from '../playerDialogue';

const SECRET = 'SECRET';
const NODES = [
  { id: 'a', type: 'text', speaker: 'Guard', text: 'Halt!', next: 'b' },
  { id: 'b', type: 'choice', speaker: 'Guard', text: 'Well?', choices: [
    { id: 'c1', text: 'Pay', nextNodeId: 'if', condition: { type: 'and', conditions: [{ type: 'greater', variable: 'gold', value: 3 }, { type: 'has_item', itemId: 'purse' }] } },
    { id: 'c2', text: 'Leave', nextNodeId: null },
  ] },
  { id: 'if', type: 'condition', condition: { type: 'equals', variable: 'met', value: { by: 'name' } }, onTrue: 'act', onFalse: null },
  { id: 'act', type: 'action', actions: [{ type: 'increment', key: 'gold', amount: -3 }, { type: 'add_item', itemId: 'key' }, { type: 'trigger_event', eventName: 'open' }], next: 'z' },
  { id: 'z', type: 'end' },
];
const treeOf = (id: string) => ({ id, name: id, startNodeId: 'a', variables: { gold: 1, met: { by: 'name' } }, nodes: NODES });
/** With what an editor, or someone else, can have put next to each part. */
const noted = (value: unknown): unknown => (Array.isArray(value) ? value.map(noted)
  : typeof value === 'object' && value !== null && !('by' in value) && !('gold' in value) ? { ...Object.fromEntries(Object.entries(value).map(([key, part]) => [key, noted(part)])), note: SECRET, voiceAsset: SECRET, portrait: SECRET, position: { x: 1, y: 2 } } : value);

const trigger = (treeId: string) => ({
  entityId: `npc-${treeId}`,
  gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: treeId, interactionRadius: 3, autoStart: true, oneShot: false, interactionKey: 'interact' }] },
});
const script = (source: string, enabled = true) => ({ entityId: 's', scriptData: { source, enabled } });
const make = (entities: unknown[], trees: Record<string, unknown> = { one: treeOf('one'), two: treeOf('two') }) =>
  makePlayerDialogue({ entities, dialogue: JSON.stringify({ version: 1, trees }) });
const sent = (result: ReturnType<typeof make>) => (JSON.parse(result.dialogue!) as { trees: Record<string, unknown> }).trees;

describe('the conversations of a published game', () => {
  it('are whole for the player, and nothing that is not on the lists is sent', () => {
    const result = make([trigger('one')], { one: { ...(noted({ ...treeOf('one'), variables: 0 }) as object), name: SECRET, variables: treeOf('one').variables } });
    expect(result.isMissing).toBe(false);
    expect(result.dialogue).not.toContain(SECRET);
    expect(sent(result).one).not.toHaveProperty('name');
    const { trees, dropped } = readDialogueTrees(sent(result));
    expect(dropped).toEqual([]);
    expect(trees.one).toMatchObject({ id: 'one', startNodeId: 'a', variables: treeOf('one').variables });
    expect(trees.one.nodes).toEqual(readDialogueTrees({ one: treeOf('one') }).trees.one.nodes);
    expect(result.dialogue).not.toContain('position');
  });

  it.each([
    ['nothing starts one', [], []],
    ['a Dialogue Trigger names one', [trigger('two')], ['two']],
    ['a Dialogue Trigger names one that is gone', [trigger('three')], []],
    ['a script that is on names one', [script('forge.dialogue.onEnd(next); if (!forge.dialogue.isActive()) forge.dialogue.start("two"); forge.dialogue.setVariable("two", "x", 1)')], ['two']],
    ['a script puts the id together', [script('forge.dialogue.start("o" + "ne")')], ['one', 'two']],
    ['a script fills the id in', [script('forge.dialogue.start(`${name}`)')], ['one', 'two']],
    ['a script gives the calls another name', [script('const { start } = forge.dialogue; start("one")')], ['one', 'two']],
    ['a script that is off uses them', [script('forge.dialogue.start("one")', false)], []],
    ['a script does something else', [script('forge.log("one")')], []],
  ])('are those that the scene can start, when %s', (_when, entities, ids) => {
    const result = make(entities);
    expect(result.dialogue === undefined ? [] : Object.keys(sent(result))).toEqual(ids);
    expect(result.isMissing).toBe(false);
  });

  it('are missing when nobody can read them', () => {
    expect(makePlayerDialogue({ entities: [trigger('one')], dialogue: '{' })).toEqual({ isMissing: true });
    expect(make([trigger('one')], { one: 5 })).toEqual({ isMissing: true });
    expect(makePlayerDialogue({ entities: [] })).toEqual({ isMissing: false });
  });
});
