import { maxApexHeightForAirtime } from '@/lib/ai/physicsFeel';
import { CHARACTER_CONTROLLER_DEFAULTS } from '@/lib/engine/gameComponentWire';
import type { CharacterControllerData } from '@/stores/slices/types';

/**
 * What "Add Component -> Character Controller" hands a creator, in 2D and in 3D, and
 * how far the Jump Height slider goes.
 *
 * `jumpHeight` is the height of the jump in metres: for a 3D character with a collider,
 * and for a 2D character on a dynamic 2D physics body (#10378).
 *
 * A character without such a body has no gravity to jump against, and gets a small hop
 * whatever the number is (`system_character_controller` in the engine).
 *
 * The values are those of the engine and of the assistant (`CHARACTER_CONTROLLER_DEFAULTS`).
 * The test compares them with the preset that every generated player is built from
 * (`characterSetupExecutor`), so all of them start out feeling the same.
 */
export function defaultCharacterController(): CharacterControllerData {
  return { ...CHARACTER_CONTROLLER_DEFAULTS };
}

/**
 * How far the Jump Height slider goes under the gravity that pulls the character down:
 * the controller's own Gravity Scale in 3D, and the one of its 2D physics in 2D.
 *
 * The ceiling is the airtime cap the generated-game path already enforces
 * ({@link maxApexHeightForAirtime}), so the two paths agree on what counts as a
 * jump rather than a slow ascent. It tracks `gravityScale` because the apex
 * reachable in a fixed airtime scales with gravity: pinning a constant would
 * either cut a heavy-gravity game's jump short or hand a floaty one a range it
 * can never use.
 *
 * `currentValue` raises the ceiling when a controller is already holding
 * something higher — an imported scene, or a value typed before this bound
 * existed. Without it the thumb would sit pinned at the end of the track while
 * the readout showed a larger number, which reads as a broken slider and
 * invites a drag that silently discards the authored value.
 */
export function jumpHeightSliderMax(gravityScale: number, currentValue: number): number {
  const ceiling = maxApexHeightForAirtime(gravityScale);
  return Number.isFinite(currentValue) && currentValue > ceiling ? currentValue : ceiling;
}
