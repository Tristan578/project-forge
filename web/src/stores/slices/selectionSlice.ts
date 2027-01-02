/**
 * Selection slice - manages entity selection state and actions.
 */

import { StateCreator } from 'zustand';
import { unreportedObject } from './selectedObject';
import type { EngineMode, GameComponentData, SceneGraph, ScriptData } from './types';

export interface SelectionSlice {
  // State
  selectedIds: Set<string>;
  primaryId: string | null;
  primaryName: string | null;
  /**
   * The object that the `primary*` fields describe: the one the engine last reported
   * on. Right after a click it is still the object before, until the engine answers.
   * So a null `primary*` field means "has none" only while this equals the object asked about.
   */
  describedId: string | null;
  /** Changes on every description boundary, including another report of the same ID. */
  descriptionRevision: number;
  hierarchyFilter: string;

  // Actions
  selectEntity: (id: string, mode: 'replace' | 'add' | 'toggle') => void;
  selectRange: (fromId: string, toId: string) => void;
  clearSelection: () => void;
  setSelection: (
    selectedIds: string[],
    primaryId: string | null,
    primaryName: string | null
  ) => void;
  /** Forget the object the `primary*` fields describe; the engine now reports on this one. */
  describeObject: (entityId: string | null) => void;
  setHierarchyFilter: (filter: string) => void;
  clearHierarchyFilter: () => void;
}

// Internal dispatcher reference
let dispatchCommand: ((command: string, payload: unknown) => void) | null = null;

export function setSelectionDispatcher(dispatcher: (command: string, payload: unknown) => void): void {
  dispatchCommand = dispatcher;
}

type SelectionStore = SelectionSlice & {
  sceneGraph: SceneGraph;
  engineMode?: EngineMode;
  allScripts?: Record<string, ScriptData>;
  allGameComponents?: Record<string, GameComponentData[]>;
};

/**
 * While a game runs the engine does not answer a selection, so nothing would replace
 * the values of the object before. In Edit mode the answer comes in the next frame,
 * and emptying the Inspector until then would make it jump.
 */
function describeSelectionOutsideEdit(
  set: (partial: Partial<SelectionStore>) => void,
  get: () => SelectionStore,
): void {
  const state = get();
  if (state.engineMode !== undefined && state.engineMode !== 'edit' && state.primaryId !== state.describedId) {
    set({ ...unreportedObject(state.primaryId, state), descriptionRevision: state.descriptionRevision + 1 });
  }
}

export const createSelectionSlice: StateCreator<
  SelectionStore,
  [],
  [],
  SelectionSlice
> = (set, get) => ({
  // Initial state
  selectedIds: new Set<string>(),
  primaryId: null,
  primaryName: null,
  describedId: null,
  descriptionRevision: 0,
  hierarchyFilter: '',

  // Actions
  selectEntity: (id, mode) => {
    const state = get();

    switch (mode) {
      case 'replace':
        set({
          selectedIds: new Set([id]),
          primaryId: id,
          primaryName: state.sceneGraph.nodes[id]?.name ?? null,
        });
        break;
      case 'add': {
        const newSet = new Set(state.selectedIds);
        newSet.add(id);
        set({
          selectedIds: newSet,
          primaryId: id,
          primaryName: state.sceneGraph.nodes[id]?.name ?? null,
        });
        break;
      }
      case 'toggle': {
        const toggleSet = new Set(state.selectedIds);
        if (toggleSet.has(id)) {
          toggleSet.delete(id);
          // Update primary if we removed it
          const newPrimaryId =
            state.primaryId === id
              ? (toggleSet.values().next().value ?? null)
              : state.primaryId;
          set({
            selectedIds: toggleSet,
            primaryId: newPrimaryId,
            primaryName: newPrimaryId
              ? (state.sceneGraph.nodes[newPrimaryId]?.name ?? null)
              : null,
          });
        } else {
          toggleSet.add(id);
          set({
            selectedIds: toggleSet,
            primaryId: id,
            primaryName: state.sceneGraph.nodes[id]?.name ?? null,
          });
        }
        break;
      }
    }

    describeSelectionOutsideEdit(set, get);

    // Send command to Rust
    if (dispatchCommand) {
      dispatchCommand('select_entity', { entityId: id, mode });
    }
  },

  selectRange: (fromId, toId) => {
    const state = get();
    const { rootIds, nodes } = state.sceneGraph;

    // Flatten the tree to get ordered entity IDs
    const flattenTree = (ids: string[]): string[] => {
      const result: string[] = [];
      for (const id of ids) {
        result.push(id);
        const node = nodes[id];
        if (node?.children.length) {
          result.push(...flattenTree(node.children));
        }
      }
      return result;
    };

    const orderedIds = flattenTree(rootIds);
    const fromIndex = orderedIds.indexOf(fromId);
    const toIndex = orderedIds.indexOf(toId);

    if (fromIndex === -1 || toIndex === -1) return;

    const start = Math.min(fromIndex, toIndex);
    const end = Math.max(fromIndex, toIndex);
    const rangeIds = orderedIds.slice(start, end + 1);

    set({
      selectedIds: new Set(rangeIds),
      primaryId: toId,
      primaryName: nodes[toId]?.name ?? null,
    });

    describeSelectionOutsideEdit(set, get);

    // Send command to Rust
    if (dispatchCommand) {
      dispatchCommand('select_entities', { entityIds: rangeIds, mode: 'replace' });
    }
  },

  clearSelection: () => {
    set({
      selectedIds: new Set(),
      primaryId: null,
      primaryName: null,
    });

    describeSelectionOutsideEdit(set, get);

    // Send command to Rust
    if (dispatchCommand) {
      dispatchCommand('clear_selection', {});
    }
  },

  setSelection: (selectedIds, primaryId, primaryName) => {
    set({
      selectedIds: new Set(selectedIds),
      primaryId,
      primaryName,
    });
    describeSelectionOutsideEdit(set, get);
  },

  describeObject: (entityId) => set((state) => ({
    ...unreportedObject(entityId, state), descriptionRevision: state.descriptionRevision + 1,
  })),

  setHierarchyFilter: (filter) => {
    set({ hierarchyFilter: filter });
  },

  clearHierarchyFilter: () => {
    set({ hierarchyFilter: '' });
  },
});
