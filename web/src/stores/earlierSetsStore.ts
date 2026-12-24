/** The menus and dialogue that scenes of the open project had of their own (#10571). */

import { create } from 'zustand';
import type { EarlierSet } from '@/lib/scenes/sceneSetKeys';

interface EarlierSetsState {
  sets: EarlierSet[];
  /** The author does not want to see the offer now. */
  hidden: boolean;
}

/** Mirrors the scene list. Changed through `lib/scenes/projectSet.ts`, which stores it too. */
export const useEarlierSetsStore = create<EarlierSetsState>(() => ({ sets: [], hidden: false }));
