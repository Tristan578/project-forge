/**
 * History slice - manages undo/redo state.
 */

import { StateCreator } from 'zustand';
import { UNDO_STEP_LIMIT_MS } from '@/lib/config/timeouts';

export interface HistorySlice {
  // State
  canUndo: boolean;
  canRedo: boolean;
  undoDescription: string | null;
  redoDescription: string | null;

  // Actions
  undo: () => void;
  redo: () => void;
  /**
   * Run a change that is made of several commands, so that one Undo takes all of it back.
   * `label` is what the undo button names. Wait inside `change` until the engine has done
   * the last part: what it does later is a step of its own, and so is what it does after
   * ten seconds.
   */
  asOneUndoStep: <T>(label: string, change: () => T | Promise<T>) => Promise<T>;
  setHistoryState: (
    canUndo: boolean,
    canRedo: boolean,
    undoDescription: string | null,
    redoDescription: string | null
  ) => void;
}

// Internal dispatcher reference
let dispatchCommand: ((command: string, payload: unknown) => void) | null = null;

export function setHistoryDispatcher(dispatcher: (command: string, payload: unknown) => void): void {
  dispatchCommand = dispatcher;
}

// Changes that run at the same time share the group of the first one. The engine does not
// nest groups, so the group may only end with the last of them.
let openSteps = 0;

// The engine labels a quality-profile history entry with this description.
const QUALITY_CHANGE_DESCRIPTION = 'Quality Change';

export const createHistorySlice: StateCreator<
  HistorySlice & { sceneModified: boolean },
  [],
  [],
  HistorySlice
> = (set, get) => ({
  // Initial state
  canUndo: false,
  canRedo: false,
  undoDescription: null,
  redoDescription: null,

  // Actions
  undo: () => {
    // Undoing a quality change emits no scene-node event, so mark the scene
    // modified here or autosave / New Scene would miss the reverted profile.
    if (get().canUndo && get().undoDescription === QUALITY_CHANGE_DESCRIPTION) {
      set({ sceneModified: true });
    }
    if (dispatchCommand) {
      dispatchCommand('undo', {});
    }
  },

  redo: () => {
    if (get().canRedo && get().redoDescription === QUALITY_CHANGE_DESCRIPTION) {
      set({ sceneModified: true });
    }
    if (dispatchCommand) {
      dispatchCommand('redo', {});
    }
  },

  asOneUndoStep: async (label, change) => {
    if (openSteps === 0 && dispatchCommand) dispatchCommand('begin_undo_group', { label });
    openSteps += 1;
    let isOpen = true;
    const end = () => {
      if (!isOpen) return;
      isOpen = false;
      openSteps -= 1;
      if (openSteps === 0 && dispatchCommand) dispatchCommand('end_undo_group', {});
    };
    // A change that never finishes would otherwise keep every later one out of a group.
    const limit = setTimeout(end, UNDO_STEP_LIMIT_MS);
    try {
      return await change();
    } finally {
      clearTimeout(limit);
      end();
    }
  },

  setHistoryState: (canUndo, canRedo, undoDescription, redoDescription) => {
    set({ canUndo, canRedo, undoDescription, redoDescription });
  },
});
