/**
 * Edit mode store slice for polygon modeling.
 */

import type { StateCreator } from 'zustand';

/** What the engine said. Nothing when it was not asked. */
type DispatchResult = { success: boolean; error?: string | undefined } | void;

export type SelectionMode = 'vertex' | 'edge' | 'face';

export interface EditModeState {
  editModeActive: boolean;
  editModeEntityId: string | null;
  selectionMode: SelectionMode;
  selectedIndices: number[];
  wireframeVisible: boolean;
  xrayMode: boolean;
  vertexCount: number;
  edgeCount: number;
  faceCount: number;
}

export interface EditModeActions {
  enterEditMode: (entityId: string) => void;
  exitEditMode: () => void;
  setSelectionMode: (mode: SelectionMode) => void;
  /** The engine checks the numbers. Its answer is an event: see `editModeEvents`. */
  selectElements: (indices: number[]) => DispatchResult;
  performMeshOperation: (operation: string, params: Record<string, unknown>) => DispatchResult;
  recalcNormals: (smooth: boolean) => DispatchResult;
  setEditModeState: (state: Partial<EditModeState>) => void;
  toggleWireframe: () => void;
  toggleXray: () => void;
}

export type EditModeSlice = EditModeState & EditModeActions;

/** The numbers to select for everything, for nothing, or for what is not selected now. */
export function elementsFor(which: 'all' | 'none' | 'invert', state: EditModeState): number[] {
  if (which === 'none') return [];
  const count = { vertex: state.vertexCount, edge: state.edgeCount, face: state.faceCount }[state.selectionMode];
  const all = Array.from({ length: count }, (_, index) => index);
  const selected = new Set(state.selectedIndices);
  return which === 'all' ? all : all.filter((index) => !selected.has(index));
}

let editModeDispatch: ((command: string, payload: unknown) => DispatchResult) | null = null;

export function setEditModeDispatcher(fn: (command: string, payload: unknown) => DispatchResult) {
  editModeDispatch = fn;
}

export const createEditModeSlice: StateCreator<EditModeSlice, [], [], EditModeSlice> = (set, get) => ({
  // Initial state
  editModeActive: false,
  editModeEntityId: null,
  selectionMode: 'face',
  selectedIndices: [],
  wireframeVisible: true,
  xrayMode: false,
  vertexCount: 0,
  edgeCount: 0,
  faceCount: 0,

  // Actions
  enterEditMode: (entityId) => {
    set({ editModeActive: true, editModeEntityId: entityId, selectedIndices: [] });
    editModeDispatch?.('enter_edit_mode', { entityId });
  },

  exitEditMode: () => {
    const entityId = get().editModeEntityId;
    set({ editModeActive: false, editModeEntityId: null, selectedIndices: [] });
    if (entityId) {
      editModeDispatch?.('exit_edit_mode', { entityId });
    }
  },

  setSelectionMode: (mode) => {
    set({ selectionMode: mode, selectedIndices: [] });
    const entityId = get().editModeEntityId;
    if (entityId) {
      editModeDispatch?.('set_selection_mode', { entityId, mode });
    }
  },

  selectElements: (indices) => {
    const entityId = get().editModeEntityId;
    if (!entityId) return;
    const response = editModeDispatch?.('select_elements', { entityId, indices });
    if (!response || response.success) set({ selectedIndices: indices });
    return response;
  },

  performMeshOperation: (operation, params) => {
    const entityId = get().editModeEntityId;
    if (entityId) {
      return editModeDispatch?.('mesh_operation', { entityId, operation, params: JSON.stringify(params) });
    }
  },

  recalcNormals: (smooth) => {
    const entityId = get().editModeEntityId;
    if (entityId) {
      return editModeDispatch?.('recalc_normals', { entityId, smooth });
    }
  },

  setEditModeState: (state) => set(state),

  toggleWireframe: () => {
    const prev = get().wireframeVisible;
    set({ wireframeVisible: !prev });
  },

  toggleXray: () => {
    const prev = get().xrayMode;
    set({ xrayMode: !prev });
  },
});
