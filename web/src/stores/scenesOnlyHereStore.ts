/** Scenes of the open project that only this browser has (#10600). */

import { create } from 'zustand';
import type { SceneEntry } from '@/lib/scenes/sceneManager';

/** Mirrors the browser's storage. Changed through `lib/scenes/scenesOnlyHere.ts`. */
export const useScenesOnlyHereStore = create<{ scenes: SceneEntry[] }>(() => ({ scenes: [] }));
