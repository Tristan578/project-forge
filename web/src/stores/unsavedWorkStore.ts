import { create } from 'zustand';

/** What would be lost: the open scene, or whatever of the project is not saved. */
export type UnsavedScope = 'scene' | 'project';
export type UnsavedAnswer = 'save' | 'lose' | 'cancel';
/** Who wants to replace it. */
export type UnsavedAsker = 'author' | 'assistant';

interface UnsavedWorkState {
  question: { scope: UnsavedScope; asker: UnsavedAsker; answer: (answer: UnsavedAnswer) => void } | null;
  /** Whether the editor is on the page: `UnsavedWorkGuard` is there to show a question. */
  isWatched: boolean;
  /** One at a time: `askBeforeLosingWork` lets the next one wait. */
  ask: (scope: UnsavedScope, asker: UnsavedAsker) => Promise<UnsavedAnswer>;
}

/** The question that `askBeforeLosingWork` asks, for `UnsavedWorkGuard` to show. */
export const useUnsavedWorkStore = create<UnsavedWorkState>((set, get) => ({
  question: null,
  isWatched: false,
  ask: (scope, asker) => {
    // Nobody could answer.
    if (!get().isWatched) return Promise.resolve('cancel');
    return new Promise((resolve) => {
      const answer = (choice: UnsavedAnswer) => {
        set({ question: null });
        resolve(choice);
      };
      set({ question: { scope, asker, answer } });
    });
  },
}));
