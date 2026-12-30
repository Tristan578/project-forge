import { create } from 'zustand';
import {
  choicesOf, getTree, isWalkableTree, readTree, repairIngestedTree, walkabilityComplaint, type DialogueNode, type DialogueTree, type TextNode,
} from '@/lib/dialogue/trees';
import { createDialogueRuntime, IDLE, type DialogueData, type DialogueRuntime } from '@/lib/dialogue/runtime';
import { translateTrees, type LocaleBundle } from '@/lib/i18n/gameLocalization';
import { showError } from '@/lib/toast';
import { hasOwnKey } from '@/lib/utils/ownLookup';

export {
  actionsOf, choicesOf, conditionOf, getTree, listTrees, MAX_CONDITION_DEPTH, MAX_TREE_DEPTH, readDialogueTrees,
} from '@/lib/dialogue/trees';
export type {
  ActionNode, ChoiceNode, Condition, ConditionNode, DialogueAction, DialogueChoice, DialogueNode, DialogueTree, EndNode, TextNode,
} from '@/lib/dialogue/trees';
export {
  addDialogueWork, MAX_DIALOGUE_HOPS, MAX_DIALOGUE_LIST, MAX_VARIABLE_SIZE, MAX_VARIABLES_SIZE, MAX_WAITING_DIALOGUES, takeDialogueWork, variablesOf,
} from '@/lib/dialogue/runtime';
export type { DialogueEvent, DialogueHistoryEntry, DialogueRuntimeState } from '@/lib/dialogue/runtime';
export { MAX_DIALOGUE_WORK } from '@/lib/scripting/scriptLimits';

interface DialogueStore extends DialogueData, Omit<DialogueRuntime, 'get' | 'onEvent' | 'onChange'> {
  // Data - the project's, saved with every scene (`lib/scenes/projectSet.ts`)
  dialogueTrees: Record<string, DialogueTree>;
  /** `dialogueTrees` as they were last loaded or saved, to tell whether they were edited since. */
  loadedTrees: Record<string, DialogueTree>;
  /** `dialogueTrees` as they were last loaded. Saving does not change it. */
  openedTrees: Record<string, DialogueTree>;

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
}

function generateId(prefix: string): string {
  const timestamp = Date.now();
  // A copy gives each of its nodes an id in the same millisecond, so this has to be a wide range.
  const random = Math.floor(Math.random() * 1e12);
  return `${prefix}_${timestamp}_${random}`;
}

const NO_TREES: Record<string, DialogueTree> = {};

let reportToAuthor: ((message: string) => void) | null = null;

/** Where to write why a dialogue was stopped, besides the toast, which goes away. */
export function setDialogueReporter(report: ((message: string) => void) | null): void {
  reportToAuthor = report;
}

let language: LocaleBundle | null = null;
/** The trees that were translated last, and into what. */
let translated: { from: Record<string, DialogueTree>; bundle: LocaleBundle; trees: Record<string, DialogueTree> } | null = null;

/** The language that conversations are in while they run. `null` for the one they were written in. */
export function setDialogueLanguage(bundle: LocaleBundle | null): void {
  language = bundle;
}

/** The dialogue of the editor's Play. Its state is in the store, for the components. */
export const editorDialogue: DialogueRuntime = createDialogueRuntime({
  get: () => {
    const state = useDialogueStore.getState();
    if (!language) return state;
    if (translated?.from !== state.dialogueTrees || translated.bundle !== language) {
      translated = { from: state.dialogueTrees, bundle: language, trees: translateTrees(state.dialogueTrees, language) };
    }
    return { ...state, dialogueTrees: translated.trees };
  },
  set: (change) => useDialogueStore.setState(change),
  stopped: (message) => {
    showError(message);
    reportToAuthor?.(message);
  },
  note: (message) => reportToAuthor?.(message),
});
export const onDialogueEvent = editorDialogue.onEvent;

export const useDialogueStore = create<DialogueStore>((set, get) => ({
  dialogueTrees: NO_TREES,
  loadedTrees: NO_TREES,
  openedTrees: NO_TREES,
  runtime: IDLE,
  runtimeVariables: {},
  waitingTreeIds: [],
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
  startDialogue: (...args) => editorDialogue.startDialogue(...args),


  triggerDialogue: (...args) => editorDialogue.triggerDialogue(...args),


  nextFrame: () => editorDialogue.nextFrame(),


  advanceDialogue: () => editorDialogue.advanceDialogue(),


  selectChoice: (...args) => editorDialogue.selectChoice(...args),


  skipTypewriter: () => editorDialogue.skipTypewriter(),


  endDialogue: () => editorDialogue.endDialogue(),


  setRuntimeVariable: (...args) => editorDialogue.setRuntimeVariable(...args),


  resetRuntime: (...args) => editorDialogue.resetRuntime(...args),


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

  processCurrentNode: () => editorDialogue.processCurrentNode(),
}));
