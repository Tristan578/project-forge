/** Asks the author what to do with menus, HUDs and dialogue that are not the project's (#10571). */

import { create } from 'zustand';
import type { SetChoice, SetSource } from '@/lib/scenes/projectSet';

export interface SetQuestion {
  source: SetSource;
  /** What "Keep both" would add. */
  names: string[];
  /** Whether that can leave two versions of a screen on top of each other. */
  overlaps: boolean;
  otherTheme: boolean;
}

interface ProjectSetChoiceState {
  /** What is asked, while the question is on screen. */
  question: SetQuestion | null;
  /** Ask. Resolves to `null` when the author cancels, or when another question replaces this one. */
  ask: (question: SetQuestion) => Promise<SetChoice | null>;
  answer: (choice: SetChoice | null) => void;
}

let resolve: ((choice: SetChoice | null) => void) | null = null;

export const useProjectSetChoiceStore = create<ProjectSetChoiceState>((set) => ({
  question: null,
  ask: (question) => {
    resolve?.(null);
    set({ question });
    return new Promise((done) => { resolve = done; });
  },
  answer: (choice) => {
    const done = resolve;
    resolve = null;
    set({ question: null });
    done?.(choice);
  },
}));
