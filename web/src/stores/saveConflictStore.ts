import { create } from 'zustand';
import type { NewestSave } from '@/lib/projects/cloudScenes';
import type { SceneEntry } from '@/lib/scenes/sceneManager';

export interface SaveConflict {
  projectId: string;
  newest: NewestSave;
  /** The open scene as the author has it. */
  mine: SceneEntry;
}

interface SaveConflictState {
  conflict: (SaveConflict & { answer: (choice: 'replace' | 'cancel') => void }) | null;
  /** Ask which version of the project to keep. Opening the newer one reloads the page, so that has no answer. */
  ask: (conflict: SaveConflict) => Promise<'replace' | 'cancel'>;
  /** Whether `SaveConflictHost` is on the page to show the question. */
  isHosted: boolean;
  setHosted: (isHosted: boolean) => void;
}

export const useSaveConflictStore = create<SaveConflictState>((set, get) => ({
  conflict: null,
  isHosted: false,
  setHosted: (isHosted) => {
    set({ isHosted });
    // Nobody is left to answer, and whoever has asked would wait for ever.
    if (!isHosted) get().conflict?.answer('cancel');
  },
  ask: (conflict) => new Promise((resolve) => {
    get().conflict?.answer('cancel');
    // The editor can have closed while it was saving.
    if (!get().isHosted) {
      resolve('cancel');
      return;
    }
    const answer = (choice: 'replace' | 'cancel') => {
      set({ conflict: null });
      resolve(choice);
    };
    set({ conflict: { ...conflict, answer } });
  }),
}));
