/**
 * History slice - manages undo/redo state.
 */

import { StateCreator } from 'zustand';
import { UNDO_STEP_GAP_MS, UNDO_STEP_LIMIT_MS } from '@/lib/config/timeouts';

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
  /** A slider of the scene settings is being dragged (`true`), or was let go. One drag is one step. */
  holdSceneSettings: (held: boolean) => void;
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

/** Until then, the engine has not seen the end of the last group. */
let isEndSeen: Promise<void> | null = null;

/** Two pictures from now. A page in the background draws none, and its engine stands still. */
const seenByEngine = () => new Promise<void>((resolve) => {
  if (typeof requestAnimationFrame !== 'function') { resolve(); return; }
  const limit = setTimeout(resolve, UNDO_STEP_GAP_MS);
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(limit); resolve(); }));
});

// What the engine calls the steps that change the scene and none of its objects.
const SETTINGS_STEPS: ReadonlySet<string | null> = new Set([
  'Quality Change',
  'Ambient Light Change',
  'Environment Change',
  'Effects Change',
  'Controls Change',
  '2D/3D Change',
  'Scene Settings Change',
]);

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
    // Undoing one of these emits no scene-node event, so mark the scene
    // modified here or autosave / New Scene would miss the reverted setting.
    if (get().canUndo && SETTINGS_STEPS.has(get().undoDescription)) {
      set({ sceneModified: true });
    }
    if (dispatchCommand) {
      dispatchCommand('undo', {});
    }
  },

  redo: () => {
    if (get().canRedo && SETTINGS_STEPS.has(get().redoDescription)) {
      set({ sceneModified: true });
    }
    if (dispatchCommand) {
      dispatchCommand('redo', {});
    }
  },

  asOneUndoStep: async (label, change) => {
    // The engine reads all commands of a frame at once. Two groups in one frame are one.
    if (openSteps === 0 && isEndSeen) await isEndSeen;
    if (openSteps === 0 && dispatchCommand) dispatchCommand('begin_undo_group', { label });
    openSteps += 1;
    let isOpen = true;
    const end = () => {
      if (!isOpen) return;
      isOpen = false;
      openSteps -= 1;
      if (openSteps > 0 || !dispatchCommand) return;
      dispatchCommand('end_undo_group', {});
      const seen = seenByEngine().then(() => { if (isEndSeen === seen) isEndSeen = null; });
      isEndSeen = seen;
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

  holdSceneSettings: (held) => {
    if (dispatchCommand) dispatchCommand('hold_scene_settings', { held });
  },

  setHistoryState: (canUndo, canRedo, undoDescription, redoDescription) => {
    set({ canUndo, canRedo, undoDescription, redoDescription });
  },
});
