/** How a game changes to another scene when its script says nothing else. For the editor and the player. */
import type { SceneTransitionConfig } from '@/stores/slices/types';

export const DEFAULT_TRANSITION: SceneTransitionConfig = {
  type: 'fade',
  duration: 500,
  color: '#000000',
  easing: 'ease-in-out',
};

/** A script can ask for any time. */
export const MAX_TRANSITION_MS = 5000;
