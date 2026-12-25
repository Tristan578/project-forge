import { create } from 'zustand';

/** What would be lost: the open scene, or whatever of the project is not saved. */
export type UnsavedScope = 'scene' | 'project';
export type UnsavedAnswer = 'save' | 'lose' | 'cancel';

interface UnsavedWorkState {
  question: { scope: UnsavedScope; answer: (answer: UnsavedAnswer) => void } | null;
  ask: (scope: UnsavedScope) => Promise<UnsavedAnswer>;
}

/** The question that `askBeforeLosingWork` asks, for `UnsavedWorkGuard` to show. */
export const useUnsavedWorkStore = create<UnsavedWorkState>((set, get) => ({
  question: null,
  ask: (scope) => new Promise((resolve) => {
    // The later one takes its place, and what the earlier one was about does not happen.
    get().question?.answer('cancel');
    const answer = (choice: UnsavedAnswer) => {
      set({ question: null });
      resolve(choice);
    };
    set({ question: { scope, answer } });
  }),
}));
