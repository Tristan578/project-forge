/** Asks the author what to do with the menus, HUDs and dialogue of a file or checkpoint (#10571). */

import { create } from 'zustand';
import type { SetChoice } from '@/lib/scenes/projectSet';

interface ProjectSetChoiceState {
  /** What is being opened, while the question is on screen. */
  source: 'file' | 'checkpoint' | null;
  /** Ask. Resolves to `null` when the author cancels, or when another question replaces this one. */
  ask: (source: 'file' | 'checkpoint') => Promise<SetChoice | null>;
  answer: (choice: SetChoice | null) => void;
}

let resolve: ((choice: SetChoice | null) => void) | null = null;

export const useProjectSetChoiceStore = create<ProjectSetChoiceState>((set) => ({
  source: null,
  ask: (source) => {
    resolve?.(null);
    set({ source });
    return new Promise((done) => { resolve = done; });
  },
  answer: (choice) => {
    const done = resolve;
    resolve = null;
    set({ source: null });
    done?.(choice);
  },
}));
