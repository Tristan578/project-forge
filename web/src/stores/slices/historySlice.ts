/**
 * History slice - manages undo/redo state.
 */

import { StateCreator } from 'zustand';
import { showError } from '@/lib/toast';
import type { EngineMode } from './types';

export interface HistorySlice {
  // State
  canUndo: boolean;
  canRedo: boolean;
  undoDescription: string | null;
  redoDescription: string | null;

  // Actions
  /** Answers why nothing happens, if nothing does. The creator has then been told. */
  undo: () => string | undefined;
  redo: () => string | undefined;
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

/** The engine drops an undo and a redo that are asked for during Play (#10621). */
function refuseDuringPlay({ engineMode }: { engineMode?: EngineMode }): string | undefined {
  if (engineMode === undefined || engineMode === 'edit') return undefined;
  const refusal = 'Stop the game first. Undo and redo work only while you edit.';
  // One message, also when the keys are held.
  showError(refusal, { id: 'undo-during-play' });
  return refusal;
}

// The engine labels a quality-profile history entry with this description.
const QUALITY_CHANGE_DESCRIPTION = 'Quality Change';

export const createHistorySlice: StateCreator<
  HistorySlice & { sceneModified: boolean; engineMode?: EngineMode },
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
    const refusal = refuseDuringPlay(get());
    if (refusal) return refusal;
    // Undoing a quality change emits no scene-node event, so mark the scene
    // modified here or autosave / New Scene would miss the reverted profile.
    if (get().canUndo && get().undoDescription === QUALITY_CHANGE_DESCRIPTION) {
      set({ sceneModified: true });
    }
    if (dispatchCommand) {
      dispatchCommand('undo', {});
    }
    return undefined;
  },

  redo: () => {
    const refusal = refuseDuringPlay(get());
    if (refusal) return refusal;
    if (get().canRedo && get().redoDescription === QUALITY_CHANGE_DESCRIPTION) {
      set({ sceneModified: true });
    }
    if (dispatchCommand) {
      dispatchCommand('redo', {});
    }
    return undefined;
  },

  setHistoryState: (canUndo, canRedo, undoDescription, redoDescription) => {
    set({ canUndo, canRedo, undoDescription, redoDescription });
  },
});
