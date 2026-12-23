import { beforeEach, describe, expect, it } from 'vitest';
import { useDialogueStore, type DialogueNode } from '../dialogueStore';

const store = () => useDialogueStore.getState();
const authored = () => structuredClone(store().dialogueTrees);

// #10641: what a game does to the variables of a conversation is not the author's work.
describe('dialogue variables of a running game', () => {
  let shop: string;

  beforeEach(() => {
    useDialogueStore.setState(useDialogueStore.getInitialState(), true);
    shop = store().addTree('Shop');
    // Pay 1 gold; with more than 5 left the shopkeeper smiles.
    const nodes: DialogueNode[] = [
      { id: 'pay', type: 'action', actions: [{ type: 'increment', key: 'gold', amount: -1 }, { type: 'add_item', itemId: 'gem' }], next: 'rich' },
      { id: 'rich', type: 'condition', condition: { type: 'greater', variable: 'gold', value: 5 }, onTrue: 'smile', onFalse: 'frown' },
      { id: 'smile', type: 'text', speaker: 'Shop', text: 'Thank you!', next: null },
      { id: 'frown', type: 'text', speaker: 'Shop', text: 'Is that all?', next: null },
    ];
    nodes.forEach((node) => store().addNode(shop, node));
    store().updateTree(shop, { startNodeId: 'pay', variables: { gold: 3, items: ['map'] } });
  });

  it('changes the running conversation, and neither the authored one nor a save of it', () => {
    const before = authored();
    store().startDialogue(shop);
    expect(store().runtime.displayedText).toBe('Is that all?');
    store().setRuntimeVariable(shop, 'gold', 10);
    store().startDialogue(shop);
    expect(store().runtime.displayedText).toBe('Thank you!');
    // The second visit goes on from the first.
    expect(store().runtimeVariables[shop]).toEqual({ gold: 9, items: ['map', 'gem'] });

    expect(store().dialogueTrees).toEqual(before);
    store().saveToLocalStorage();
    store().loadFromLocalStorage();
    expect(store().dialogueTrees).toEqual(before);
    expect(JSON.parse(store().exportTree(shop)!)).toEqual(before[shop]);
  });

  it('starts again from the authored variables after Stop, without an open conversation', () => {
    store().setRuntimeVariable(shop, 'gold', 10);
    store().startDialogue(shop);
    store().resetRuntime();
    expect(store()).toMatchObject({ runtimeVariables: {}, runtime: { isActive: false, activeTreeId: null } });
    store().startDialogue(shop);
    expect(store().runtimeVariables[shop].gold).toBe(2);
  });

  it('uses new authored variables at once, and keeps those of other conversations', () => {
    const other = store().addTree('Other');
    store().setRuntimeVariable(shop, 'gold', 10);
    store().setRuntimeVariable(other, 'met', true);
    store().updateTree(shop, { name: 'Market' });
    expect(store().runtimeVariables[shop].gold).toBe(10);
    store().updateTree(shop, { variables: { gold: 50 } });
    expect(store().runtimeVariables).toEqual({ [other]: { met: true } });
  });

  it.each([['__proto__', 'gold'], ['constructor', 'gold'], ['no such tree', 'gold']])('ignores the id %s from a script', (id, key) => {
    store().setRuntimeVariable(id, key, 1);
    expect(store().runtimeVariables).toEqual({});
  });

  it('refuses a key that would change the prototype', () => {
    store().setRuntimeVariable(shop, '__proto__', { gold: 1 });
    expect(store().runtimeVariables).toEqual({});
  });
});
