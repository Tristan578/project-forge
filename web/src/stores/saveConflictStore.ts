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
}

export const useSaveConflictStore = create<SaveConflictState>((set, get) => ({
  conflict: null,
  ask: (conflict) => new Promise((resolve) => {
    get().conflict?.answer('cancel');
    const answer = (choice: 'replace' | 'cancel') => {
      set({ conflict: null });
      resolve(choice);
    };
    set({ conflict: { ...conflict, answer } });
  }),
}));
