/**
 * Physics feel profiler — auto-tune game physics to match a target genre feel.
 *
 * Provides 8 built-in presets (floaty platformer, snappy platformer, weighty RPG, etc.),
 * analysis of current physics settings, profile blending, and AI-powered custom profile generation.
 */

import { buildStoreComponent, toWireComponent } from '@/lib/engine/gameComponentWire';
import { buildPhysicsPatch } from '@/lib/physics/updatePhysicsPayload';
import { buildUpdatePhysics2dPayload } from '@/lib/physics/physics2dPayload';
import type { GameComponentData } from '@/stores/slices/types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PhysicsProfile {
  name: string;
  description: string;
  gravity: number;
  jumpForce: number;
  moveSpeed: number;
  friction: number;
  restitution: number;
  airControl: number;
  terminalVelocity: number;
  acceleration: number;
  deceleration: number;
}

export interface PhysicsAnalysis {
  currentFeel: string;
  closestPreset: string;
  similarity: number;
  suggestions: string[];
}

/** Minimal scene context subset needed for analysis. */
export interface PhysicsSceneContext {
  entities: Array<{
    entityId: string;
    physics?: {
      gravityScale: number;
      friction: number;
    } | null;
    gameComponents?: Array<{
      type: string;
      characterController?: {
        speed: number;
        jumpHeight: number;
        gravityScale: number;
      };
    }>;
  }>;
}

/** A dispatcher that can send engine commands. */
export type CommandDispatcher = (command: string, payload: unknown) => void;

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

export const PHYSICS_PRESETS: Record<string, PhysicsProfile> = {
  platformer_floaty: {
    name: 'Floaty Platformer',
    description: 'Low gravity, high air control — like Celeste or Ori.',
    gravity: 5,
    jumpForce: 8,
    moveSpeed: 6,
    friction: 0.3,
    restitution: 0.1,
    airControl: 0.9,
    terminalVelocity: 15,
    acceleration: 20,
    deceleration: 15,
  },
  platformer_snappy: {
    name: 'Snappy Platformer',
    description: 'Medium gravity, instant acceleration — like Super Meat Boy.',
    gravity: 15,
    jumpForce: 14,
    moveSpeed: 10,
    friction: 0.5,
    restitution: 0.05,
    airControl: 0.7,
    terminalVelocity: 30,
    acceleration: 100,
    deceleration: 100,
  },
  rpg_weighty: {
    name: 'Weighty Action RPG',
    description: 'High gravity, slow acceleration, momentum-based — like Dark Souls.',
    gravity: 20,
    jumpForce: 12,
    moveSpeed: 4,
    friction: 0.6,
    restitution: 0.1,
    airControl: 0.2,
    terminalVelocity: 25,
    acceleration: 8,
    deceleration: 6,
  },
  arcade_classic: {
    name: 'Classic Arcade',
    description: 'Medium gravity, instant direction changes — like Pac-Man or Mega Man.',
    gravity: 10,
    jumpForce: 10,
    moveSpeed: 7,
    friction: 0.4,
    restitution: 0.3,
    airControl: 0.5,
    terminalVelocity: 20,
    acceleration: 50,
    deceleration: 50,
  },
  space_zero_g: {
    name: 'Zero Gravity / Space',
    description: 'Near-zero gravity, full air control, drift physics — like Asteroids.',
    gravity: 0.5,
    jumpForce: 3,
    moveSpeed: 5,
    friction: 0.05,
    restitution: 0.8,
    airControl: 1.0,
    terminalVelocity: 50,
    acceleration: 10,
    deceleration: 2,
  },
  underwater: {
    name: 'Underwater',
    description: 'Low gravity, high friction, slow movement — like Ecco the Dolphin.',
    gravity: 3,
    jumpForce: 5,
    moveSpeed: 3,
    friction: 0.8,
    restitution: 0.05,
    airControl: 0.8,
    terminalVelocity: 8,
    acceleration: 12,
    deceleration: 18,
  },
  racing: {
    name: 'Racing',
    description: 'No gravity effect on gameplay, high speed, low friction — like racing games.',
    gravity: 10,
    jumpForce: 0,
    moveSpeed: 30,
    friction: 0.15,
    restitution: 0.2,
    airControl: 0.1,
    terminalVelocity: 60,
    acceleration: 25,
    deceleration: 10,
  },
  puzzle_precise: {
    name: 'Precise Puzzle',
    description: 'Medium gravity, instant stop, pixel-perfect control — like Baba Is You.',
    gravity: 10,
    jumpForce: 8,
    moveSpeed: 5,
    friction: 0.9,
    restitution: 0.0,
    airControl: 0.6,
    terminalVelocity: 15,
    acceleration: 80,
    deceleration: 80,
  },
};

// ---------------------------------------------------------------------------
// Jump calibration
// ---------------------------------------------------------------------------

/**
 * The engine's gravity constant, in m/s^2.
 *
 * Mirrors `GRAVITY_ACCEL` in `engine/src/core/character_controller.rs` (the
 * sign is dropped here — every formula below uses the magnitude). The engine
 * scales it by the controller's `gravityScale`.
 */
export const GRAVITY_ACCEL_MPS2 = 9.81;

/**
 * Metres per second of launch speed per unit of a preset's `jumpForce`.
 *
 * `jumpForce` is an authoring dial with no unit — a preset says 8 or 14 to
 * mean "a small hop" or "a big leap" relative to the other presets. It was
 * never a height and never a speed. This constant is the one place it is given
 * a physical meaning, chosen so the presets land in the 0.5-1.5s airtime band
 * that platformers actually use (pinned by `web/src/lib/ai/__tests__/physicsFeelJump.test.ts`).
 */
export const JUMP_FORCE_TO_LAUNCH_SPEED = 0.45;

/**
 * The longest airtime a jump may produce, in seconds.
 *
 * Two presets are deliberately near-weightless (`space_zero_g` at gravity 0.5,
 * `underwater` at 3). Their launch speed against that gravity gives a 5.5s and
 * a 1.5s hang time, which is not a jump so much as a slow ascent the player
 * cannot cancel. Capping the airtime and deriving the height back from it
 * keeps them floaty without making them unplayable.
 */
export const MAX_JUMP_AIRTIME_SECONDS = 1.5;

/**
 * The tallest apex, in metres, a jump can have and still land inside
 * {@link MAX_JUMP_AIRTIME_SECONDS} at this gravity: `h = t^2 * g / 8`.
 *
 * This is the ceiling {@link jumpForceToApexHeight} already enforces on every
 * generated game, so it is also the honest upper bound for a creator typing the
 * number by hand — above it the character is not jumping, it is ascending. The
 * manual Jump Height slider stops here for that reason (see
 * `lib/game/characterControllerDefaults.ts`).
 *
 * A non-positive or non-finite `gravityScale` is answered at scale 1, matching
 * the engine's own fallback in `jump_speed_for_height`
 * (`engine/src/core/character_controller.rs`): with no gravity there is no apex
 * to compute, and answering 0 would collapse the slider to a single point.
 */
export function maxApexHeightForAirtime(gravityScale: number): number {
  const scale = Number.isFinite(gravityScale) && gravityScale > 0 ? gravityScale : 1;
  const g = GRAVITY_ACCEL_MPS2 * scale;
  return (MAX_JUMP_AIRTIME_SECONDS * MAX_JUMP_AIRTIME_SECONDS * g) / 8;
}

/**
 * Convert a preset's unitless `jumpForce` into the apex HEIGHT, in metres,
 * that the engine's character controller expects as `jumpHeight`.
 *
 * The engine reads `CharacterControllerData::jump_height` as a real height and
 * converts it to a launch speed with `v = sqrt(2 * g * s * h)`. Passing
 * `jumpForce` straight through (what every call site used to do) therefore
 * asked for a 14-METRE jump on the snappy platformer preset — roughly a
 * four-storey building, with a 3.4s hang time. Nothing rejected it, because a
 * large height is a perfectly valid height (PF-1214, finding #1).
 *
 * Returns 0 for a preset that does not jump (`racing`), for a non-positive or
 * non-finite input, and for a non-positive `gravityScale` — with no gravity
 * there is no apex to compute, and the engine's own conversion would produce a
 * NaN the payload builder would then have to reject.
 */
export function jumpForceToApexHeight(jumpForce: number, gravityScale: number): number {
  if (!Number.isFinite(jumpForce) || jumpForce <= 0) return 0;
  if (!Number.isFinite(gravityScale) || gravityScale <= 0) return 0;

  const g = GRAVITY_ACCEL_MPS2 * gravityScale;
  const launchSpeed = JUMP_FORCE_TO_LAUNCH_SPEED * jumpForce;
  const airtime = (2 * launchSpeed) / g;

  if (airtime > MAX_JUMP_AIRTIME_SECONDS) {
    // Re-derive the height from the capped airtime rather than clamping the
    // height directly, so the number that ships is one the engine can actually
    // reach in `MAX_JUMP_AIRTIME_SECONDS`.
    return maxApexHeightForAirtime(gravityScale);
  }

  return (launchSpeed * launchSpeed) / (2 * g);
}

/**
 * The inverse of {@link jumpForceToApexHeight}: recover the authoring dial from
 * a height the engine is holding.
 *
 * `analyzePhysicsFeel` classifies a live scene by building a virtual
 * `PhysicsProfile` from it and measuring the distance to each preset. The
 * controller stores a height, the profile field is a dial, and comparing one
 * against the other makes every scene look like whichever preset happens to
 * have the largest numbers.
 *
 * Not an exact inverse above the airtime cap — a capped height maps back to a
 * smaller dial than the one that produced it. That is the right direction for a
 * classifier: it reports the jump the scene actually has, not the one that was
 * asked for.
 */
export function apexHeightToJumpForce(apexHeight: number, gravityScale: number): number {
  if (!Number.isFinite(apexHeight) || apexHeight <= 0) return 0;
  if (!Number.isFinite(gravityScale) || gravityScale <= 0) return 0;

  const g = GRAVITY_ACCEL_MPS2 * gravityScale;
  const launchSpeed = Math.sqrt(2 * g * apexHeight);
  return launchSpeed / JUMP_FORCE_TO_LAUNCH_SPEED;
}

/**
 * The airtime, in seconds, of a jump to `apexHeight` under `gravityScale`.
 *
 * Exists so the calibration test can assert what a player FEELS (hang time)
 * rather than re-deriving the physics next to the code under test, where a
 * mistake in the formula would cancel itself out and the test would pass on a
 * broken conversion.
 */
export function jumpAirtimeSeconds(apexHeight: number, gravityScale: number): number {
  if (!Number.isFinite(apexHeight) || apexHeight <= 0) return 0;
  if (!Number.isFinite(gravityScale) || gravityScale <= 0) return 0;

  const g = GRAVITY_ACCEL_MPS2 * gravityScale;
  return 2 * Math.sqrt((2 * apexHeight) / g);
}

export const PRESET_KEYS = Object.keys(PHYSICS_PRESETS) as Array<keyof typeof PHYSICS_PRESETS>;

// ---------------------------------------------------------------------------
// Profile parameters used for distance calculations
// ---------------------------------------------------------------------------

const PROFILE_FIELDS: (keyof PhysicsProfile)[] = [
  'gravity',
  'jumpForce',
  'moveSpeed',
  'friction',
  'airControl',
  'terminalVelocity',
  'acceleration',
  'deceleration',
];

/**
 * Normalization ranges for each parameter used in distance calculations.
 * Range = typical max value for the field, used to normalize to 0-1 scale.
 */
const NORMALIZATION_RANGES: Record<string, number> = {
  gravity: 25,
  jumpForce: 20,
  moveSpeed: 35,
  friction: 1,
  airControl: 1,
  terminalVelocity: 60,
  acceleration: 100,
  deceleration: 100,
};

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

/**
 * Weights for each parameter in distance calculations.
 * Observable parameters (gravity, friction, moveSpeed, jumpForce) are weighted higher
 * because they are directly readable from the scene. Inferred parameters (airControl,
 * acceleration, deceleration, terminalVelocity) use defaults and are weighted lower.
 */
const PARAMETER_WEIGHTS: Record<string, number> = {
  gravity: 3,
  jumpForce: 2,
  moveSpeed: 2,
  friction: 3,
  airControl: 1,
  terminalVelocity: 1,
  acceleration: 1,
  deceleration: 1,
};

/** Compute weighted normalized Euclidean distance between two profiles (0 = identical). */
function profileDistance(a: PhysicsProfile, b: PhysicsProfile): number {
  let sumSq = 0;
  let totalWeight = 0;
  for (const field of PROFILE_FIELDS) {
    const va = a[field] as number;
    const vb = b[field] as number;
    const range = NORMALIZATION_RANGES[field] ?? 1;
    const weight = PARAMETER_WEIGHTS[field] ?? 1;
    const diff = (va - vb) / range;
    sumSq += weight * diff * diff;
    totalWeight += weight;
  }
  return Math.sqrt(sumSq / totalWeight);
}

/** Convert distance to a 0-1 similarity score. */
function distanceToSimilarity(dist: number): number {
  // Use exponential decay so small differences still read as "high similarity"
  return Math.max(0, Math.min(1, Math.exp(-dist * 3)));
}

// ---------------------------------------------------------------------------
// Core functions
// ---------------------------------------------------------------------------

/**
 * Interpolate (blend) between two physics profiles.
 * @param a - First profile
 * @param b - Second profile
 * @param t - Blend factor: 0 = fully a, 1 = fully b
 */
export function interpolateProfiles(
  a: PhysicsProfile,
  b: PhysicsProfile,
  t: number,
): PhysicsProfile {
  const clampedT = Math.max(0, Math.min(1, t));
  const lerp = (va: number, vb: number) => va + (vb - va) * clampedT;

  return {
    name: clampedT < 0.5 ? a.name : b.name,
    description:
      clampedT === 0
        ? a.description
        : clampedT === 1
          ? b.description
          : `Blend of ${a.name} and ${b.name}`,
    gravity: lerp(a.gravity, b.gravity),
    jumpForce: lerp(a.jumpForce, b.jumpForce),
    moveSpeed: lerp(a.moveSpeed, b.moveSpeed),
    friction: lerp(a.friction, b.friction),
    restitution: lerp(a.restitution, b.restitution),
    airControl: lerp(a.airControl, b.airControl),
    terminalVelocity: lerp(a.terminalVelocity, b.terminalVelocity),
    acceleration: lerp(a.acceleration, b.acceleration),
    deceleration: lerp(a.deceleration, b.deceleration),
  };
}

/**
 * Analyze current scene physics and classify the feel.
 * Extracts physics properties from entities that have physics and/or game components,
 * then compares against known presets.
 */
export function analyzePhysicsFeel(ctx: PhysicsSceneContext): PhysicsAnalysis {
  // Extract an average "virtual profile" from the scene
  let frictionSum = 0;
  let speedSum = 0;
  let jumpForceSum = 0;
  let gravityScaleSum = 0;
  let count = 0;
  // Counted separately from `count`: that one counts entities with PHYSICS,
  // and a scene has many of those but normally one character controller.
  let controllerCount = 0;

  for (const entity of ctx.entities) {
    if (entity.physics) {
      gravityScaleSum += entity.physics.gravityScale;
      frictionSum += entity.physics.friction;
      count++;
    }
    if (entity.gameComponents) {
      for (const gc of entity.gameComponents) {
        if (gc.type === 'characterController' && gc.characterController) {
          speedSum += gc.characterController.speed;
          // The controller stores a HEIGHT; `PhysicsProfile.jumpForce` is the
          // unitless authoring dial. Convert per controller, against the
          // gravity scale THAT controller integrates its jump under — the
          // kinematic path reads `CharacterControllerData.gravity_scale`, not
          // the rigid-body scale of whatever else is in the scene. Averaging
          // the scene's body gravity first would let a heavy crate make every
          // player look like it jumps harder than it does.
          jumpForceSum += apexHeightToJumpForce(
            gc.characterController.jumpHeight,
            gc.characterController.gravityScale,
          );
          controllerCount++;
        }
      }
    }
  }

  // Build a virtual profile from scene data (fall back to arcade defaults)
  const avgGravityScale = count > 0 ? gravityScaleSum / count : 1;
  const avgFriction = count > 0 ? frictionSum / count : 0.4;
  // These two really are averages now. They were bare sums, so a scene with two
  // character controllers classified as twice as fast and twice as jumpy as it
  // is — invisible in the single-controller case every test used.
  const avgSpeed = controllerCount > 0 ? speedSum / controllerCount : 7;
  const absGravity = avgGravityScale * 10; // Convert scale to absolute

  // Comparing a stored height against the dial directly made every scene look
  // like whichever preset carried the biggest numbers (PF-1214); the per-
  // controller conversion above is what makes this an average of dials.
  const avgJump = controllerCount > 0 && jumpForceSum > 0 ? jumpForceSum / controllerCount : 10;

  // Infer non-observable parameters from observable ones for better classification.
  // Low gravity -> high air control, low terminal velocity. High friction -> high deceleration.
  const inferredAirControl = Math.max(0, Math.min(1, 1 - absGravity / 25));
  const inferredTerminalVelocity = 10 + absGravity * 1.5;
  const inferredAcceleration = avgFriction > 0.6 ? 70 : avgFriction < 0.2 ? 15 : 40;
  const inferredDeceleration = avgFriction > 0.6 ? 70 : avgFriction < 0.2 ? 5 : 40;

  const virtualProfile: PhysicsProfile = {
    name: 'Current Scene',
    description: 'Derived from scene entities',
    gravity: absGravity,
    jumpForce: avgJump,
    moveSpeed: avgSpeed,
    friction: avgFriction,
    restitution: 0.3,
    airControl: inferredAirControl,
    terminalVelocity: inferredTerminalVelocity,
    acceleration: inferredAcceleration,
    deceleration: inferredDeceleration,
  };

  // Find closest preset
  let closestKey = PRESET_KEYS[0];
  let closestDist = Infinity;

  for (const key of PRESET_KEYS) {
    const dist = profileDistance(virtualProfile, PHYSICS_PRESETS[key]);
    if (dist < closestDist) {
      closestDist = dist;
      closestKey = key;
    }
  }

  const similarity = distanceToSimilarity(closestDist);
  const closestPreset = PHYSICS_PRESETS[closestKey];

  // Generate suggestions
  const suggestions: string[] = [];

  if (count === 0) {
    suggestions.push('No physics entities found. Add physics components to entities to get meaningful analysis.');
  }

  if (virtualProfile.gravity < 3) {
    suggestions.push('Gravity is very low. Consider increasing for more grounded gameplay, or embrace the floaty feel for space/underwater themes.');
  }
  if (virtualProfile.gravity > 18) {
    suggestions.push('Gravity is very high. Characters may feel sluggish. Consider reducing for more responsive movement.');
  }
  if (virtualProfile.friction > 0.7) {
    suggestions.push('High friction detected. Movement may feel "sticky". Lower friction for smoother sliding.');
  }
  if (virtualProfile.friction < 0.1) {
    suggestions.push('Very low friction. Characters will slide on surfaces. Increase friction for tighter control.');
  }
  if (virtualProfile.moveSpeed > 20) {
    suggestions.push('High move speed. Ensure your level design accounts for fast traversal.');
  }

  return {
    currentFeel: closestPreset.name,
    closestPreset: closestKey,
    similarity,
    suggestions,
  };
}

/** How a 2D game is seen: from the side with gravity and a jump, or from above. */
export type View2d = 'side' | 'top';

/**
 * The player of a 2D game, from the same profile a 3D game uses.
 *
 * A 2D sprite is one unit tall and a platform has to be worth jumping to, so
 * the 3D calibration (about one unit of jump) does not carry over. Heavier
 * profiles fall faster, stronger ones jump higher, and both stay inside a range
 * where a jump clears a step and still feels like a jump. A 2D character's
 * apex is worked out against its body's gravity scale
 * (`jump_speed_for_apex_2d` in engine/src/core/character_controller.rs), so the
 * two numbers can be chosen separately. Seen from above there is no gravity.
 */
export function characterController2dFromProfile(
  profile: PhysicsProfile,
  view: View2d,
): { speed: number; jumpHeight: number; gravityScale: number } {
  const between = (value: number, min: number, max: number): number =>
    Number.isFinite(value) ? Math.min(Math.max(value, min), max) : min;
  return {
    speed: between(profile.moveSpeed, 3, 12),
    jumpHeight: between(profile.jumpForce * 0.25, 2, 3.5),
    gravityScale: view === 'top' ? 0 : between(profile.gravity / 5, 1, 4),
  };
}

/**
 * Apply a physics profile to all physics entities in the scene via dispatch commands.
 * Updates gravity scale, friction and restitution on every listed entity, and the
 * character controller's speed / jump height / gravity scale ONLY on entities that
 * already have a controller — see the comment at the skip below for why creating one
 * here would be worse than skipping.
 *
 * `existingComponents` is the store's `allGameComponents` map. It is REQUIRED, not
 * defaulted: `update_game_component` replaces the whole component engine-side
 * (`build_game_component` merges the `properties` bag onto the type's `Default` and
 * `GameComponentRuntime::add` replaces the existing entry of the same type), so
 * dispatching without the entity's current values silently resets every field this
 * profile does not own — `canDoubleJump` above all. A defaulted parameter would let a
 * future call site reintroduce that data loss with no compile error (PF-1118).
 */
export function applyPhysicsProfile(
  profile: PhysicsProfile,
  dispatch: CommandDispatcher,
  entityIds: string[],
  existingComponents: Record<string, GameComponentData[]>,
  /** Set in a 2D project: its bodies live in the 2D simulation (#10464). */
  view2d?: View2d,
): void {
  const player2d = view2d ? characterController2dFromProfile(profile, view2d) : null;
  // Convert absolute gravity to gravity scale (relative to default ~10)
  const gravityScale = player2d ? player2d.gravityScale : profile.gravity / 10;

  for (const entityId of entityIds) {
    // A PARTIAL payload on purpose. The engine deserializes `update_physics` into
    // `PhysicsPatch` (every field `Option`), so only the keys named here are written
    // and the other ten `PhysicsData` fields — body type, collider shape, the six
    // lock flags — keep their live values. Sending a full `PhysicsData` from here is
    // impossible: the store only ever holds the SELECTED entity's physics
    // (`physicsSlice.primaryPhysics`), so the rest would have to be invented from
    // defaults, which would flip every static platform to dynamic.
    if (player2d) {
      // No bounciness here. A 2D character is a dynamic body, so a profile's
      // restitution would make it hop after every landing. It stays each
      // object's own setting.
      dispatch(
        'update_physics2d',
        buildUpdatePhysics2dPayload(entityId, { gravityScale, friction: profile.friction }),
      );
    } else {
      dispatch(
        'update_physics',
        buildPhysicsPatch(entityId, {
          gravityScale,
          friction: profile.friction,
          restitution: profile.restitution,
        }),
      );
    }

    // Tune the character controller only on entities that ALREADY have one.
    //
    // `entityIds` here is every physics-enabled entity in the scene — crates,
    // platforms, enemies, pickups. Creating a controller for each of them would
    // make every one of them WASD-drivable and give the scene several "players",
    // which is a far worse outcome than leaving a profile field unapplied. The
    // physics half above still reaches all of them, which is what a physics
    // profile is actually for.
    const existing = existingComponents[entityId]?.find(
      (c): c is Extract<GameComponentData, { type: 'characterController' }> =>
        c.type === 'characterController',
    );
    if (!existing) continue;

    // Merge onto the existing controller so fields this profile does not own —
    // `canDoubleJump` above all — survive the round trip.
    const merged = buildStoreComponent('character_controller', {
      ...existing.characterController,
      speed: player2d ? player2d.speed : profile.moveSpeed,
      // A HEIGHT, not the raw dial — see `jumpForceToApexHeight`.
      jumpHeight: player2d
        ? player2d.jumpHeight
        : jumpForceToApexHeight(profile.jumpForce, gravityScale),
      gravityScale,
    });
    // `buildStoreComponent` only returns null for an unrecognized name, and
    // 'character_controller' is a literal here.
    if (!merged) continue;

    // `toWireComponent` is what puts the fields under `properties`. Without it the
    // engine sees an absent bag, defaults it to `{}`, and rebuilds the component
    // from scratch — see gameComponentWire.ts.
    dispatch('update_game_component', { entityId, ...toWireComponent(merged) });
  }
}

/**
 * Generate a custom physics profile from a natural-language description.
 * Uses heuristic keyword matching for deterministic output.
 * Returns a profile tuned to the description.
 */
export function generateCustomProfile(description: string): PhysicsProfile {
  const lower = description.toLowerCase();

  // Start from arcade_classic as a balanced baseline
  const base = { ...PHYSICS_PRESETS.arcade_classic };

  // Keyword modifiers
  if (lower.includes('floaty') || lower.includes('float') || lower.includes('moon')) {
    base.gravity = 4;
    base.airControl = 0.9;
    base.terminalVelocity = 12;
  }
  if (lower.includes('heavy') || lower.includes('weighty') || lower.includes('tank')) {
    base.gravity = 22;
    base.acceleration = 6;
    base.deceleration = 4;
    base.airControl = 0.15;
  }
  if (lower.includes('fast') || lower.includes('speed') || lower.includes('sonic')) {
    base.moveSpeed = 25;
    base.acceleration = 60;
    base.terminalVelocity = 50;
  }
  if (lower.includes('slow') || lower.includes('methodical') || lower.includes('careful')) {
    base.moveSpeed = 3;
    base.acceleration = 10;
  }
  if (lower.includes('snappy') || lower.includes('responsive') || lower.includes('tight')) {
    base.acceleration = 100;
    base.deceleration = 100;
    base.airControl = 0.7;
  }
  if (lower.includes('slippery') || lower.includes('ice') || lower.includes('slide')) {
    base.friction = 0.05;
    base.deceleration = 3;
  }
  if (lower.includes('sticky') || lower.includes('precise') || lower.includes('grid')) {
    base.friction = 0.9;
    base.deceleration = 80;
    base.acceleration = 80;
  }
  if (lower.includes('space') || lower.includes('zero') || lower.includes('drift')) {
    base.gravity = 0.5;
    base.friction = 0.05;
    base.airControl = 1.0;
    base.terminalVelocity = 50;
  }
  if (lower.includes('water') || lower.includes('swim') || lower.includes('underwater')) {
    base.gravity = 3;
    base.friction = 0.8;
    base.moveSpeed = 3;
    base.terminalVelocity = 8;
  }
  if (lower.includes('bouncy') || lower.includes('spring') || lower.includes('trampoline')) {
    base.jumpForce = 18;
    base.gravity = 8;
  }
  if (lower.includes('no jump') || lower.includes('racing') || lower.includes('vehicle')) {
    base.jumpForce = 0;
    base.moveSpeed = 30;
    base.friction = 0.15;
  }

  base.name = 'Custom';
  base.description = description;

  return base;
}
