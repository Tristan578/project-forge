import { describe, it, expect } from 'vitest';
import {
  defaultCharacterController,
  jumpHeightSliderMax,
} from '../characterControllerDefaults';
import { DEFAULT_PRESET_KEY, characterControllerFromProfile } from '@/lib/game-creation/physicsProfileResolution';
import {
  PHYSICS_PRESETS,
  jumpAirtimeSeconds,
  maxApexHeightForAirtime,
  MAX_JUMP_AIRTIME_SECONDS,
} from '@/lib/ai/physicsFeel';

/**
 * What a manually-added CharacterController starts with, and how far its Jump
 * Height slider goes (PF-1228, #10378). The number is a height in metres, so the
 * engine's former default of 8 was a jump with 2.6 seconds in the air. Nothing could
 * report it: a large height is a perfectly valid height.
 */
describe('defaultCharacterController', () => {
  it('gives a jump that lands soon, and the character of the default preset', () => {
    const d = defaultCharacterController();

    // Full key set, not `objectContaining`: an invented key sitting alongside
    // the asserted ones is exactly what this defect class hides behind.
    expect(Object.keys(d).sort()).toEqual([
      'canDoubleJump',
      'gravityScale',
      'jumpHeight',
      'speed',
    ]);
    expect(d.speed).toBe(7);
    expect(d.gravityScale).toBe(1);
    expect(d.canDoubleJump).toBe(false);

    // 4.5 m/s launch (jumpForce 10 x 0.45) against 9.81 m/s^2 puts the apex at
    // v^2/2g = 1.032 m. Computed here by hand rather than by calling the same
    // helper the module calls, so this is a pin and not a restatement.
    expect(d.jumpHeight).toBeCloseTo(1.03, 2);
    const generated = characterControllerFromProfile(PHYSICS_PRESETS[DEFAULT_PRESET_KEY]);
    expect(d.speed).toBe(generated.speed);
    expect(d.gravityScale).toBe(generated.gravityScale);
    expect(d.jumpHeight).toBeCloseTo(generated.jumpHeight, 2);
  });

  it('keeps the jump inside the airtime cap the generated path enforces', () => {
    const d = defaultCharacterController();
    expect(jumpAirtimeSeconds(d.jumpHeight, d.gravityScale)).toBeLessThanOrEqual(
      MAX_JUMP_AIRTIME_SECONDS,
    );
    // The regression itself: 8 metres is 2.55s of hang time, well past the cap.
    expect(jumpAirtimeSeconds(8, 1)).toBeGreaterThan(MAX_JUMP_AIRTIME_SECONDS);
    expect(d.jumpHeight).not.toBe(8);
  });
});

describe('jumpHeightSliderMax', () => {
  it('is bounded by the airtime cap at the current gravity', () => {
    expect(jumpHeightSliderMax(1, 1)).toBeCloseTo(maxApexHeightForAirtime(1), 10);
    // h = t^2 * g / 8 = 2.25 * 9.81 / 8, computed by hand.
    expect(jumpHeightSliderMax(1, 1)).toBeCloseTo(2.76, 2);
  });

  it('tracks gravity rather than pinning a constant', () => {
    const light = jumpHeightSliderMax(0.5, 0);
    const heavy = jumpHeightSliderMax(4, 0);
    // The apex reachable in a fixed airtime is linear in gravity: a heavier
    // world needs a taller number for the same hang time, so a constant ceiling
    // would cut it short.
    expect(heavy).toBeGreaterThan(light);
    expect(heavy / light).toBeCloseTo(8, 6);
  });

  it('falls back to scale 1 when gravity is zero, matching the engine', () => {
    // `jump_speed_for_height` treats a non-positive scale as 1.0. A 0-wide
    // slider would be the alternative, which is not a control.
    expect(jumpHeightSliderMax(0, 0)).toBeCloseTo(maxApexHeightForAirtime(1), 10);
    expect(jumpHeightSliderMax(Number.NaN, 0)).toBeCloseTo(
      maxApexHeightForAirtime(1),
      10,
    );
  });

  it('raises the ceiling for a value already above it', () => {
    // An imported scene, or a number typed before this bound existed. Without
    // this the thumb sits pinned at the end of the track while the readout
    // shows something larger, and the first drag silently discards the value.
    expect(jumpHeightSliderMax(1, 40)).toBe(40);
  });

  it('ignores a non-finite current value', () => {
    expect(jumpHeightSliderMax(1, Number.NaN)).toBeCloseTo(maxApexHeightForAirtime(1), 10);
    expect(jumpHeightSliderMax(1, Number.POSITIVE_INFINITY)).toBeCloseTo(
      maxApexHeightForAirtime(1),
      10,
    );
  });
});
