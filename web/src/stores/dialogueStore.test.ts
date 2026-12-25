import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readBrowserDialogue } from '@/lib/scenes/sceneDialogue';
import { onDialogueEvent, useDialogueStore, variablesOf } from './dialogueStore';
import type { TextNode, ChoiceNode, ConditionNode, ActionNode, EndNode } from './dialogueStore';

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};

  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = value.toString();
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
  };
})();

vi.stubGlobal('localStorage', localStorageMock as Storage);

/** The tree's variables as the running game sees them. */
const playVariables = (treeId: string) => {
  const state = useDialogueStore.getState();
  return variablesOf(state, treeId, state.dialogueTrees[treeId]);
};

describe('dialogueStore', () => {
  beforeEach(() => {
    // Reset store
    useDialogueStore.setState({
      dialogueTrees: {},
      runtimeVariables: {},
      runtime: {
        activeTreeId: null,
        currentNodeId: null,
        isActive: false,
        displayedText: '',
        typewriterComplete: false,
        currentChoices: [],
        history: [],
      },
      selectedTreeId: null,
      selectedNodeId: null,
    });
    // Clear localStorage
    localStorage.clear();
  });

  describe('tree CRUD', () => {
    it('addTree creates tree with start node', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];

      expect(tree).toEqual(expect.objectContaining({ name: 'Test Tree' }));
      expect(tree.name).toBe('Test Tree');
      expect(tree.nodes).toHaveLength(1);
      expect(tree.nodes[0].type).toBe('text');
      expect(tree.startNodeId).toBe(tree.nodes[0].id);
    });

    it('addTree with startNodeText sets text', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Custom start text');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNode = tree.nodes[0] as TextNode;

      expect(startNode.text).toBe('Custom start text');
    });

    it('removeTree deletes tree', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      expect(useDialogueStore.getState().dialogueTrees[treeId]).toEqual(expect.objectContaining({ name: 'Test Tree' }));

      useDialogueStore.getState().removeTree(treeId);
      expect(useDialogueStore.getState().dialogueTrees[treeId]).toBeUndefined();
    });

    it('removeTree clears selection if deleting selected tree', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      useDialogueStore.setState({ selectedTreeId: treeId });

      useDialogueStore.getState().removeTree(treeId);
      expect(useDialogueStore.getState().selectedTreeId).toBeNull();
    });

    it('updateTree merges changes', () => {
      const treeId = useDialogueStore.getState().addTree('Original Name');
      useDialogueStore.getState().updateTree(treeId, {
        name: 'Updated Name',
        variables: { testVar: 42 },
      });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      expect(tree.name).toBe('Updated Name');
      expect(tree.variables.testVar).toBe(42);
    });

    it('duplicateTree creates copy', () => {
      const treeId = useDialogueStore.getState().addTree('Original Tree');
      const newTreeId = useDialogueStore.getState().duplicateTree(treeId);

      expect(newTreeId).not.toBeNull();
      const newTree = useDialogueStore.getState().dialogueTrees[newTreeId!];
      expect(newTree.name).toBe('Original Tree (Copy)');
      expect(newTree.nodes).toHaveLength(1);
      expect(newTree.id).not.toBe(treeId);
    });

    it('duplicateTree with invalid tree returns null', () => {
      const result = useDialogueStore.getState().duplicateTree('invalid_id');
      expect(result).toBeNull();
    });

    it('tree IDs are unique', () => {
      const id1 = useDialogueStore.getState().addTree('Tree 1');
      const id2 = useDialogueStore.getState().addTree('Tree 2');
      const id3 = useDialogueStore.getState().addTree('Tree 3');

      expect(id1).not.toBe(id2);
      expect(id2).not.toBe(id3);
      expect(id1).not.toBe(id3);
    });
  });

  describe('node CRUD', () => {
    it('addNode adds to tree', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      const newNode: TextNode = {
        id: 'node_test',
        type: 'text',
        speaker: 'Alice',
        text: 'Hello!',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, newNode);
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      expect(tree.nodes).toHaveLength(2);
      expect(tree.nodes[1]).toEqual(newNode);
    });

    it('addNode to invalid tree does nothing', () => {
      const newNode: TextNode = {
        id: 'node_test',
        type: 'text',
        speaker: 'Alice',
        text: 'Hello!',
        next: null,
      };

      useDialogueStore.getState().addNode('invalid_id', newNode);
      expect(Object.keys(useDialogueStore.getState().dialogueTrees)).toHaveLength(0);
    });

    it('updateNode modifies node', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const nodeId = tree.nodes[0].id;

      useDialogueStore.getState().updateNode(treeId, nodeId, {
        speaker: 'Bob',
        text: 'Updated text',
      });

      const updatedTree = useDialogueStore.getState().dialogueTrees[treeId];
      const updatedNode = updatedTree.nodes[0] as TextNode;
      expect(updatedNode.speaker).toBe('Bob');
      expect(updatedNode.text).toBe('Updated text');
    });

    // #10306: TYPE-LEVEL gate, enforced by `tsc --noEmit` (which type-checks
    // test files), not by this test's runtime. updateNode merges with a bare
    // spread, so ChoiceNode's `speaker` / `text` stay exact and an
    // explicit-undefined patch cannot compile. Widening either leaves its
    // directive unused, and tsc fails TS2578. The closure is never called.
    it('updateNode rejects an explicit-undefined speaker/text patch at compile time (#10306)', () => {
      const mustNotCompile = () => {
        // @ts-expect-error -- speaker is exact: undefined would erase it on the merge
        useDialogueStore.getState().updateNode('tree', 'node', { speaker: undefined });
        // @ts-expect-error -- text is exact: undefined would erase it on the merge
        useDialogueStore.getState().updateNode('tree', 'node', { text: undefined });
      };
      // Reporting-only at runtime (lessons #11): the gate is the directives.
      expect(typeof mustNotCompile).toBe('function');
    });

    it('removeNode removes and cleans refs', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      // Add a second node that references the first
      const node2: TextNode = {
        id: 'node_2',
        type: 'text',
        speaker: 'Alice',
        text: 'Second node',
        next: startNodeId,
      };
      useDialogueStore.getState().addNode(treeId, node2);

      // Update start node to point to node2
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'node_2' });

      // Remove node2
      useDialogueStore.getState().removeNode(treeId, 'node_2');

      const updatedTree = useDialogueStore.getState().dialogueTrees[treeId];
      expect(updatedTree.nodes).toHaveLength(1);
      const startNode = updatedTree.nodes[0] as TextNode;
      expect(startNode.next).toBeNull(); // Reference cleaned up
    });

    it('removeNode prevents deleting start node', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      useDialogueStore.getState().removeNode(treeId, startNodeId);

      const updatedTree = useDialogueStore.getState().dialogueTrees[treeId];
      expect(updatedTree.nodes).toHaveLength(1); // Start node still there
    });

    it('removeNode clears selection if deleting selected node', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      const nodeId = 'node_test';
      const newNode: TextNode = {
        id: nodeId,
        type: 'text',
        speaker: 'Alice',
        text: 'Hello!',
        next: null,
      };
      useDialogueStore.getState().addNode(treeId, newNode);
      useDialogueStore.setState({ selectedNodeId: nodeId });

      useDialogueStore.getState().removeNode(treeId, nodeId);
      expect(useDialogueStore.getState().selectedNodeId).toBeNull();
    });
  });

  describe('runtime', () => {
    it('startDialogue activates runtime', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Welcome!');
      useDialogueStore.getState().startDialogue(treeId);

      const { runtime } = useDialogueStore.getState();
      expect(runtime.isActive).toBe(true);
      expect(runtime.activeTreeId).toBe(treeId);
      expect(runtime.currentNodeId).not.toBeNull();
      expect(runtime.displayedText).toBe('Welcome!');
    });

    it('startDialogue with invalid tree does nothing', () => {
      useDialogueStore.getState().startDialogue('invalid_id');
      const { runtime } = useDialogueStore.getState();
      expect(runtime.isActive).toBe(false);
    });

    it('advanceDialogue moves to next text node', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'First node');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      // Add second node
      const node2: TextNode = {
        id: 'node_2',
        type: 'text',
        speaker: 'Bob',
        text: 'Second node',
        next: null,
      };
      useDialogueStore.getState().addNode(treeId, node2);

      // Link start node to node2
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'node_2' });

      // Start dialogue
      useDialogueStore.getState().startDialogue(treeId);
      expect(useDialogueStore.getState().runtime.currentNodeId).toBe(startNodeId);

      // Advance
      useDialogueStore.getState().advanceDialogue();
      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_2');
      expect(useDialogueStore.getState().runtime.displayedText).toBe('Second node');
    });

    it('advanceDialogue on end node ends dialogue', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'First node');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      // Add end node
      const endNode: EndNode = {
        id: 'end_node',
        type: 'end',
      };
      useDialogueStore.getState().addNode(treeId, endNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'end_node' });

      // Start and advance to end
      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.isActive).toBe(false);
    });

    it('advanceDialogue with no next ends dialogue', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Only node');
      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.isActive).toBe(false);
    });

    it('selectChoice routes to next node', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      // Add choice node
      const choiceNode: ChoiceNode = {
        id: 'choice_node',
        type: 'choice',
        text: 'What do you say?',
        choices: [
          { id: 'choice_1', text: 'Hello', nextNodeId: 'node_hello' },
          { id: 'choice_2', text: 'Goodbye', nextNodeId: 'node_goodbye' },
        ],
      };

      const helloNode: TextNode = {
        id: 'node_hello',
        type: 'text',
        speaker: 'Alice',
        text: 'Hello to you too!',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, choiceNode);
      useDialogueStore.getState().addNode(treeId, helloNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'choice_node' });

      // Start dialogue and advance to choice
      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const { runtime } = useDialogueStore.getState();
      expect(runtime.currentNodeId).toBe('choice_node');
      expect(runtime.currentChoices).toHaveLength(2);

      // Select choice
      useDialogueStore.getState().selectChoice('choice_1');
      const updatedRuntime = useDialogueStore.getState().runtime;
      expect(updatedRuntime.currentNodeId).toBe('node_hello');
      expect(updatedRuntime.displayedText).toBe('Hello to you too!');
    });

    it('skipTypewriter shows full text', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Long text');
      useDialogueStore.getState().startDialogue(treeId);

      // Simulate typewriter in progress
      useDialogueStore.setState(state => ({
        runtime: { ...state.runtime, displayedText: 'Long', typewriterComplete: false },
      }));

      useDialogueStore.getState().skipTypewriter();
      const { runtime } = useDialogueStore.getState();
      expect(runtime.displayedText).toBe('Long text');
      expect(runtime.typewriterComplete).toBe(true);
    });

    it('endDialogue resets runtime', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      useDialogueStore.getState().startDialogue(treeId);
      expect(useDialogueStore.getState().runtime.isActive).toBe(true);

      useDialogueStore.getState().endDialogue();
      const { runtime } = useDialogueStore.getState();
      expect(runtime.isActive).toBe(false);
      expect(runtime.activeTreeId).toBeNull();
      expect(runtime.currentNodeId).toBeNull();
      expect(runtime.displayedText).toBe('');
      expect(runtime.currentChoices).toHaveLength(0);
      expect(runtime.history).toHaveLength(0);
    });
  });

  describe('condition evaluation', () => {
    it('equals condition works', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { test: 'value' } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const conditionNode: ConditionNode = {
        id: 'cond_node',
        type: 'condition',
        condition: { type: 'equals', variable: 'test', value: 'value' },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const trueNode: TextNode = {
        id: 'node_true',
        type: 'text',
        speaker: 'System',
        text: 'Condition true',
        next: null,
      };

      const falseNode: TextNode = {
        id: 'node_false',
        type: 'text',
        speaker: 'System',
        text: 'Condition false',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, conditionNode);
      useDialogueStore.getState().addNode(treeId, trueNode);
      useDialogueStore.getState().addNode(treeId, falseNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_true');
    });

    it('not_equals condition works', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { test: 'value' } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const conditionNode: ConditionNode = {
        id: 'cond_node',
        type: 'condition',
        condition: { type: 'not_equals', variable: 'test', value: 'other' },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const trueNode: TextNode = {
        id: 'node_true',
        type: 'text',
        speaker: 'System',
        text: 'Not equals works',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, conditionNode);
      useDialogueStore.getState().addNode(treeId, trueNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_true');
    });

    it('greater/less conditions work', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { count: 10 } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      // Test greater
      const greaterNode: ConditionNode = {
        id: 'greater_node',
        type: 'condition',
        condition: { type: 'greater', variable: 'count', value: 5 },
        onTrue: 'node_true',
        onFalse: null,
      };

      const trueNode: TextNode = {
        id: 'node_true',
        type: 'text',
        speaker: 'System',
        text: 'Greater works',
        next: 'less_node',
      };

      // Test less
      const lessNode: ConditionNode = {
        id: 'less_node',
        type: 'condition',
        condition: { type: 'less', variable: 'count', value: 20 },
        onTrue: 'node_final',
        onFalse: null,
      };

      const finalNode: TextNode = {
        id: 'node_final',
        type: 'text',
        speaker: 'System',
        text: 'Less works',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, greaterNode);
      useDialogueStore.getState().addNode(treeId, trueNode);
      useDialogueStore.getState().addNode(treeId, lessNode);
      useDialogueStore.getState().addNode(treeId, finalNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'greater_node' });

      useDialogueStore.getState().startDialogue(treeId);
      // After starting, we're on the start node. Advance once to get to greaterNode, which auto-routes to node_true
      useDialogueStore.getState().advanceDialogue();
      // Now at node_true, advance again to get to lessNode, which auto-routes to node_final
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_final');
    });

    it('has_item condition works', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { items: ['key', 'sword'] } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const conditionNode: ConditionNode = {
        id: 'cond_node',
        type: 'condition',
        condition: { type: 'has_item', itemId: 'key' },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const trueNode: TextNode = {
        id: 'node_true',
        type: 'text',
        speaker: 'System',
        text: 'Has key',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, conditionNode);
      useDialogueStore.getState().addNode(treeId, trueNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_true');
    });

    it('and condition requires all true', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      useDialogueStore.getState().updateTree(treeId, {
        variables: { a: true, b: true, c: false },
      });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const conditionNode: ConditionNode = {
        id: 'cond_node',
        type: 'condition',
        condition: {
          type: 'and',
          conditions: [
            { type: 'equals', variable: 'a', value: true },
            { type: 'equals', variable: 'b', value: true },
          ],
        },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const trueNode: TextNode = {
        id: 'node_true',
        type: 'text',
        speaker: 'System',
        text: 'And works',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, conditionNode);
      useDialogueStore.getState().addNode(treeId, trueNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_true');
    });

    it('or condition requires any true', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      useDialogueStore.getState().updateTree(treeId, {
        variables: { a: false, b: true, c: false },
      });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const conditionNode: ConditionNode = {
        id: 'cond_node',
        type: 'condition',
        condition: {
          type: 'or',
          conditions: [
            { type: 'equals', variable: 'a', value: true },
            { type: 'equals', variable: 'b', value: true },
            { type: 'equals', variable: 'c', value: true },
          ],
        },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const trueNode: TextNode = {
        id: 'node_true',
        type: 'text',
        speaker: 'System',
        text: 'Or works',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, conditionNode);
      useDialogueStore.getState().addNode(treeId, trueNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_true');
    });
  });

  describe('action execution', () => {
    it('set_state action updates variables', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action_node',
        type: 'action',
        actions: [{ type: 'set_state', key: 'testKey', value: 'testValue' }],
        next: 'node_after',
      };

      const afterNode: TextNode = {
        id: 'node_after',
        type: 'text',
        speaker: 'System',
        text: 'After action',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().addNode(treeId, afterNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const variables = playVariables(treeId);
      expect(variables.testKey).toBe('testValue');
      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_after');
    });

    it('add_item action works', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action_node',
        type: 'action',
        actions: [{ type: 'add_item', itemId: 'sword' }],
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const variables = playVariables(treeId);
      expect(variables.items).toEqual(['sword']);
    });

    it('remove_item action works', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      useDialogueStore.getState().updateTree(treeId, {
        variables: { items: ['key', 'sword', 'shield'] },
      });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action_node',
        type: 'action',
        actions: [{ type: 'remove_item', itemId: 'sword' }],
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const variables = playVariables(treeId);
      expect(variables.items).toEqual(['key', 'shield']);
    });

    it('increment action works', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { score: 10 } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action_node',
        type: 'action',
        actions: [{ type: 'increment', key: 'score', amount: 5 }],
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const variables = playVariables(treeId);
      expect(variables.score).toBe(15);
    });

    it('increment action initializes to amount if not number', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action_node',
        type: 'action',
        actions: [{ type: 'increment', key: 'newScore', amount: 5 }],
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const variables = playVariables(treeId);
      expect(variables.newScore).toBe(5);
    });

    it('trigger_event action stores event', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action_node',
        type: 'action',
        actions: [{ type: 'trigger_event', eventName: 'boss_defeated' }],
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const variables = playVariables(treeId);
      expect(variables._triggeredEvents).toEqual(['boss_defeated']);
    });
  });

  describe('persistence', () => {
    it('loads a scene even when something that listens to the dialogue fails', () => {
      const failed = vi.spyOn(console, 'error').mockImplementation(() => {});
      const id = useDialogueStore.getState().addTree('Old');
      useDialogueStore.getState().startDialogue(id);
      const heard = vi.fn();
      const stops = [onDialogueEvent(() => { throw new Error('broken'); }), onDialogueEvent(heard)];
      useDialogueStore.getState().loadTrees({});
      stops.forEach((stop) => stop());
      expect(useDialogueStore.getState().dialogueTrees).toEqual({});
      expect(heard).toHaveBeenCalledWith({ type: 'end' });
      expect(failed).toHaveBeenCalledTimes(1);
      failed.mockRestore();
    });

    it('reads the trees this browser kept, and never writes there', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      const { dialogueTrees } = useDialogueStore.getState();
      expect(localStorage.getItem('forge_dialogue_trees')).toBeNull();

      const stored = JSON.stringify(dialogueTrees);
      localStorage.setItem('forge_dialogue_trees', stored);
      useDialogueStore.getState().removeTree(treeId);
      useDialogueStore.getState().loadTrees(readBrowserDialogue().trees);

      expect(useDialogueStore.getState().dialogueTrees).toEqual(dialogueTrees);
      expect(localStorage.getItem('forge_dialogue_trees')).toBe(stored);
    });
  });

  describe('import/export', () => {
    it('exportTree returns JSON', () => {
      const treeId = useDialogueStore.getState().addTree('Export Test');
      const json = useDialogueStore.getState().exportTree(treeId);

      expect(json).not.toBeNull();
      const parsed = JSON.parse(json!);
      expect(parsed.name).toBe('Export Test');
      expect(parsed.nodes).toHaveLength(1);
    });

    it('exportTree with invalid tree returns null', () => {
      const result = useDialogueStore.getState().exportTree('invalid_id');
      expect(result).toBeNull();
    });

    it('importTree creates tree from JSON', () => {
      const treeId = useDialogueStore.getState().addTree('Original');
      const json = useDialogueStore.getState().exportTree(treeId);

      const newTreeId = useDialogueStore.getState().importTree(json!);
      expect(newTreeId).not.toBeNull();
      expect(newTreeId).not.toBe(treeId);

      const importedTree = useDialogueStore.getState().dialogueTrees[newTreeId!];
      expect(importedTree.name).toBe('Original (Imported)');
      expect(importedTree.nodes).toHaveLength(1);
    });

    it('importTree with invalid JSON returns null', () => {
      const result = useDialogueStore.getState().importTree('invalid json');
      expect(result).toBeNull();
    });
  });

  describe('editor selection', () => {
    it('selectTree sets selected tree and clears node', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree');
      useDialogueStore.setState({ selectedNodeId: 'some_node' });

      useDialogueStore.getState().selectTree(treeId);
      expect(useDialogueStore.getState().selectedTreeId).toBe(treeId);
      expect(useDialogueStore.getState().selectedNodeId).toBeNull();
    });

    it('selectNode sets selected node', () => {
      useDialogueStore.getState().selectNode('node_123');
      expect(useDialogueStore.getState().selectedNodeId).toBe('node_123');
    });
  });

  describe('choice filtering', () => {
    it('filters choices by condition', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { level: 5 } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const choiceNode: ChoiceNode = {
        id: 'choice_node',
        type: 'choice',
        text: 'Choose action',
        choices: [
          { id: 'choice_1', text: 'Easy path', nextNodeId: 'node_easy' },
          {
            id: 'choice_2',
            text: 'Hard path',
            nextNodeId: 'node_hard',
            condition: { type: 'greater', variable: 'level', value: 3 },
          },
          {
            id: 'choice_3',
            text: 'Expert path',
            nextNodeId: 'node_expert',
            condition: { type: 'greater', variable: 'level', value: 10 },
          },
        ],
      };

      useDialogueStore.getState().addNode(treeId, choiceNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'choice_node' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const { runtime } = useDialogueStore.getState();
      // Should have easy path (no condition) and hard path (level > 3)
      // Should NOT have expert path (level > 10)
      expect(runtime.currentChoices).toHaveLength(2);
      expect(runtime.currentChoices[0].id).toBe('choice_1');
      expect(runtime.currentChoices[1].id).toBe('choice_2');
    });
  });

  describe('dialogue history', () => {
    it('tracks history of displayed text', () => {
      const treeId = useDialogueStore.getState().addTree('Test Tree', 'First line');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const node2: TextNode = {
        id: 'node_2',
        type: 'text',
        speaker: 'Bob',
        text: 'Second line',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, node2);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'node_2' });

      useDialogueStore.getState().startDialogue(treeId);
      expect(useDialogueStore.getState().runtime.history).toHaveLength(1);
      expect(useDialogueStore.getState().runtime.history[0].text).toBe('First line');

      useDialogueStore.getState().advanceDialogue();
      expect(useDialogueStore.getState().runtime.history).toHaveLength(2);
      expect(useDialogueStore.getState().runtime.history[1].speaker).toBe('Bob');
      expect(useDialogueStore.getState().runtime.history[1].text).toBe('Second line');
    });
  });

  // ====================================================================
  // Edge case tests (PF-157)
  // ====================================================================

  describe('condition edge cases', () => {
    it('greater condition returns false for non-number variable', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { count: 'not_a_number' } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const condNode: ConditionNode = {
        id: 'cond',
        type: 'condition',
        condition: { type: 'greater', variable: 'count', value: 5 },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const falseNode: TextNode = {
        id: 'node_false',
        type: 'text',
        speaker: 'System',
        text: 'Not greater',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, condNode);
      useDialogueStore.getState().addNode(treeId, falseNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_false');
    });

    it('less condition returns false for non-number variable', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { val: undefined } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const condNode: ConditionNode = {
        id: 'cond',
        type: 'condition',
        condition: { type: 'less', variable: 'val', value: 10 },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const falseNode: TextNode = {
        id: 'node_false',
        type: 'text',
        speaker: 'System',
        text: 'Not less',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, condNode);
      useDialogueStore.getState().addNode(treeId, falseNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_false');
    });

    it('greater returns false for undefined variable', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const condNode: ConditionNode = {
        id: 'cond',
        type: 'condition',
        condition: { type: 'greater', variable: 'nonexistent', value: 0 },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const falseNode: TextNode = {
        id: 'node_false',
        type: 'text',
        speaker: 'System',
        text: 'Undefined var',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, condNode);
      useDialogueStore.getState().addNode(treeId, falseNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_false');
    });

    it('empty and condition returns true (vacuous truth)', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const condNode: ConditionNode = {
        id: 'cond',
        type: 'condition',
        condition: { type: 'and', conditions: [] },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const trueNode: TextNode = {
        id: 'node_true',
        type: 'text',
        speaker: 'System',
        text: 'Empty and is true',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, condNode);
      useDialogueStore.getState().addNode(treeId, trueNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_true');
    });

    it('empty or condition returns false', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const condNode: ConditionNode = {
        id: 'cond',
        type: 'condition',
        condition: { type: 'or', conditions: [] },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const falseNode: TextNode = {
        id: 'node_false',
        type: 'text',
        speaker: 'System',
        text: 'Empty or is false',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, condNode);
      useDialogueStore.getState().addNode(treeId, falseNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_false');
    });

    it('has_item returns false when items variable is not an array', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { items: 'not_an_array' } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const condNode: ConditionNode = {
        id: 'cond',
        type: 'condition',
        condition: { type: 'has_item', itemId: 'sword' },
        onTrue: 'node_true',
        onFalse: 'node_false',
      };

      const falseNode: TextNode = {
        id: 'node_false',
        type: 'text',
        speaker: 'System',
        text: 'No items array',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, condNode);
      useDialogueStore.getState().addNode(treeId, falseNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('node_false');
    });

    it('condition with null onTrue and null onFalse ends dialogue', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { flag: true } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const condNode: ConditionNode = {
        id: 'cond',
        type: 'condition',
        condition: { type: 'equals', variable: 'flag', value: true },
        onTrue: null,
        onFalse: null,
      };

      useDialogueStore.getState().addNode(treeId, condNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.isActive).toBe(false);
    });
  });

  describe('action edge cases', () => {
    it('action node with no next ends dialogue', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action',
        type: 'action',
        actions: [{ type: 'set_state', key: 'completed', value: true }],
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.isActive).toBe(false);
      const variables = playVariables(treeId);
      expect(variables.completed).toBe(true);
    });

    it('add_item does not duplicate existing item', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { items: ['sword'] } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action',
        type: 'action',
        actions: [{ type: 'add_item', itemId: 'sword' }],
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const variables = playVariables(treeId);
      expect(variables.items).toEqual(['sword']);
    });

    it('remove_item from non-array items does nothing', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: {} });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action',
        type: 'action',
        actions: [{ type: 'remove_item', itemId: 'ghost' }],
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      // Should not throw, dialogue just ends
      expect(useDialogueStore.getState().runtime.isActive).toBe(false);
    });

    it('multiple trigger_event actions accumulate', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const actionNode: ActionNode = {
        id: 'action',
        type: 'action',
        actions: [
          { type: 'trigger_event', eventName: 'event_a' },
          { type: 'trigger_event', eventName: 'event_b' },
          { type: 'trigger_event', eventName: 'event_c' },
        ],
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'action' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      const variables = playVariables(treeId);
      expect(variables._triggeredEvents).toEqual(['event_a', 'event_b', 'event_c']);
    });
  });

  describe('runtime edge cases', () => {
    it('advanceDialogue does nothing when no dialogue is active', () => {
      useDialogueStore.getState().advanceDialogue();
      expect(useDialogueStore.getState().runtime.isActive).toBe(false);
    });

    it('selectChoice does nothing on non-choice node', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      useDialogueStore.getState().startDialogue(treeId);

      // Current node is a text node, not a choice node
      useDialogueStore.getState().selectChoice('nonexistent_choice');
      // Should not change the current node
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      expect(useDialogueStore.getState().runtime.currentNodeId).toBe(tree.startNodeId);
    });

    it('selectChoice with nonexistent choice ID does nothing', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const choiceNode: ChoiceNode = {
        id: 'choice',
        type: 'choice',
        choices: [
          { id: 'c1', text: 'Option A', nextNodeId: null },
        ],
      };

      useDialogueStore.getState().addNode(treeId, choiceNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'choice' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      useDialogueStore.getState().selectChoice('nonexistent');
      expect(useDialogueStore.getState().runtime.currentNodeId).toBe('choice');
    });

    it('selectChoice with null nextNodeId ends the dialogue, as the editor says', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const choiceNode: ChoiceNode = {
        id: 'choice',
        type: 'choice',
        choices: [
          { id: 'c1', text: 'Dead end', nextNodeId: null },
        ],
      };

      useDialogueStore.getState().addNode(treeId, choiceNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'choice' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      useDialogueStore.getState().selectChoice('c1');
      expect(useDialogueStore.getState().runtime.isActive).toBe(false);
    });

    it('skipTypewriter does nothing when not on text node', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const endNode: EndNode = { id: 'end', type: 'end' };
      useDialogueStore.getState().addNode(treeId, endNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'end' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      // Now at end node — skipTypewriter should not crash
      // (dialogue ends when we advance to end node, so this tests the inactive path)
      useDialogueStore.getState().skipTypewriter();
      expect(useDialogueStore.getState().runtime.isActive).toBe(false);
    });

    it('choice filtering removes all choices when none pass condition', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      useDialogueStore.getState().updateTree(treeId, { variables: { level: 1 } });

      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const choiceNode: ChoiceNode = {
        id: 'choice',
        type: 'choice',
        text: 'Locked choices',
        choices: [
          {
            id: 'c1',
            text: 'Level 5+ only',
            nextNodeId: 'somewhere',
            condition: { type: 'greater', variable: 'level', value: 4 },
          },
          {
            id: 'c2',
            text: 'Level 10+ only',
            nextNodeId: 'somewhere_else',
            condition: { type: 'greater', variable: 'level', value: 9 },
          },
        ],
      };

      useDialogueStore.getState().addNode(treeId, choiceNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'choice' });

      useDialogueStore.getState().startDialogue(treeId);
      useDialogueStore.getState().advanceDialogue();

      expect(useDialogueStore.getState().runtime.currentChoices).toHaveLength(0);
    });
  });

  describe('node CRUD edge cases', () => {
    it('updateNode with invalid nodeId does nothing', () => {
      const treeId = useDialogueStore.getState().addTree('Test');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const nodesBefore = JSON.parse(JSON.stringify(tree.nodes)) as typeof tree.nodes;

      useDialogueStore.getState().updateNode(treeId, 'nonexistent', { text: 'changed' } as Partial<TextNode>);

      const updatedTree = useDialogueStore.getState().dialogueTrees[treeId];
      expect(updatedTree.nodes).toEqual(nodesBefore);
    });

    it('updateTree with invalid treeId does nothing', () => {
      const dialogueTreesBefore = JSON.parse(
        JSON.stringify(useDialogueStore.getState().dialogueTrees)
      );
      useDialogueStore.getState().updateTree('nonexistent', { name: 'Changed' });
      expect(useDialogueStore.getState().dialogueTrees).toEqual(dialogueTreesBefore);
    });

    it('removeNode cleans up condition node references', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const condNode: ConditionNode = {
        id: 'cond',
        type: 'condition',
        condition: { type: 'equals', variable: 'x', value: 1 },
        onTrue: 'target_node',
        onFalse: 'target_node',
      };

      const targetNode: TextNode = {
        id: 'target_node',
        type: 'text',
        speaker: 'A',
        text: 'Target',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, condNode);
      useDialogueStore.getState().addNode(treeId, targetNode);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond' });

      // Remove the target node — condition refs should be cleaned
      useDialogueStore.getState().removeNode(treeId, 'target_node');

      const updatedTree = useDialogueStore.getState().dialogueTrees[treeId];
      const cond = updatedTree.nodes.find(n => n.id === 'cond') as ConditionNode;
      expect(cond.onTrue).toBeNull();
      expect(cond.onFalse).toBeNull();
    });

    it('removeNode cleans up choice node references', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');

      const choiceNode: ChoiceNode = {
        id: 'choice',
        type: 'choice',
        choices: [
          { id: 'c1', text: 'Go to target', nextNodeId: 'target_node' },
          { id: 'c2', text: 'Stay', nextNodeId: null },
        ],
      };

      const targetNode: TextNode = {
        id: 'target_node',
        type: 'text',
        speaker: 'A',
        text: 'Target',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, choiceNode);
      useDialogueStore.getState().addNode(treeId, targetNode);

      useDialogueStore.getState().removeNode(treeId, 'target_node');

      const updatedTree = useDialogueStore.getState().dialogueTrees[treeId];
      const choice = updatedTree.nodes.find(n => n.id === 'choice') as ChoiceNode;
      expect(choice.choices[0].nextNodeId).toBeNull();
      expect(choice.choices[1].nextNodeId).toBeNull();
    });

    it('removeNode cleans up action node references', () => {
      const treeId = useDialogueStore.getState().addTree('Test', 'Start');

      const actionNode: ActionNode = {
        id: 'action',
        type: 'action',
        actions: [],
        next: 'target_node',
      };

      const targetNode: TextNode = {
        id: 'target_node',
        type: 'text',
        speaker: 'A',
        text: 'Target',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, actionNode);
      useDialogueStore.getState().addNode(treeId, targetNode);

      useDialogueStore.getState().removeNode(treeId, 'target_node');

      const updatedTree = useDialogueStore.getState().dialogueTrees[treeId];
      const action = updatedTree.nodes.find(n => n.id === 'action') as ActionNode;
      expect(action.next).toBeNull();
    });
  });

  describe('duplicate tree edge cases', () => {
    it('duplicateTree remaps all node types correctly', () => {
      const treeId = useDialogueStore.getState().addTree('Complex Tree', 'Start text');
      const tree = useDialogueStore.getState().dialogueTrees[treeId];
      const startNodeId = tree.startNodeId;

      const condNode: ConditionNode = {
        id: 'cond',
        type: 'condition',
        condition: { type: 'equals', variable: 'x', value: 1 },
        onTrue: 'text2',
        onFalse: null,
      };

      const text2: TextNode = {
        id: 'text2',
        type: 'text',
        speaker: 'B',
        text: 'Reached',
        next: null,
      };

      useDialogueStore.getState().addNode(treeId, condNode);
      useDialogueStore.getState().addNode(treeId, text2);
      useDialogueStore.getState().updateNode(treeId, startNodeId, { next: 'cond' });

      const newTreeId = useDialogueStore.getState().duplicateTree(treeId)!;
      const newTree = useDialogueStore.getState().dialogueTrees[newTreeId];

      // All node IDs should be new
      const originalIds = new Set(tree.nodes.map(n => n.id));
      for (const node of newTree.nodes) {
        expect(originalIds.has(node.id)).toBe(false);
      }

      // References should be remapped, not point to original IDs
      const newCond = newTree.nodes.find(n => n.type === 'condition') as ConditionNode;
      expect(newCond.onTrue).not.toBe('text2');
      expect(newCond.onTrue).not.toBeNull();
      // The remapped ID should exist in the new tree
      expect(newTree.nodes.some(n => n.id === newCond.onTrue)).toBe(true);
    });
  });
});
