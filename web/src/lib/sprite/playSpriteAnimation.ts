/**
 * Keeps what happens to sprite animation in Play out of what was authored (#10559).
 *
 * During Play the store follows the game: scripts, the AI and the panel all change the
 * same entries, so that the panel shows what is running. On Stop the engine goes back
 * to the authored values, and so must the store, or the next edit would send a value
 * that a script had set and save it.
 */

import type { EngineMode } from '@/stores/slices/types';
import type { SceneSpriteAnimation } from './spriteAnimationWire';

/** Tilesets are not here: the engine keeps its own across Stop. */
type PlayedState = Pick<SceneSpriteAnimation, 'spriteSheets' | 'spriteAnimators' | 'animationStateMachines'>;

let authored: PlayedState | null = null;

/**
 * Call for each mode the engine reports, before the store takes it over.
 * @param state The store as it is now, before it takes over the mode.
 * @param mode The mode the engine has changed to.
 * @returns What the store must also take over: the authored entries on Stop, otherwise null.
 */
export function spriteAnimationAtModeChange(
  state: PlayedState,
  mode: EngineMode,
): PlayedState | null {
  if (mode === 'edit') {
    const restored = authored;
    authored = null;
    return restored;
  }
  // Also when a game starts again: the editor stays in Play then, but the engine was in Edit.
  if (authored === null) {
    const { spriteSheets, spriteAnimators, animationStateMachines } = state;
    authored = { spriteSheets, spriteAnimators, animationStateMachines };
  }
  return null;
}

/**
 * Call when another scene is opened. One that is opened during Play is what Stop goes back
 * to (#10615), so the authored entries are its own from then on.
 * @param opened What the scene file holds.
 */
export function sceneSpriteAnimationOpened(opened: PlayedState): void {
  if (authored === null) return;
  const { spriteSheets, spriteAnimators, animationStateMachines } = opened;
  authored = { spriteSheets, spriteAnimators, animationStateMachines };
}
