import { z } from 'zod';
import type { Physics2dData } from '@/stores/slices/types';
import { buildUpdatePhysics2dPayload } from '@/lib/physics/physics2dPayload';
import type { PhysicsRole } from '../physicsRoles';
import { PHYSICS_ROLE_PROFILES } from '../physicsRoles';
import type { EngineCommand } from './engineDispatch';

/**
 * The commands a 2D build sends where a 3D one sends meshes and 3D physics
 * (#10464). A 2D camera draws sprites and nothing else, and the 2D inspector
 * and the 2D character controller read the 2D simulation only, so a 2D run
 * never sends `spawn_entity`, `toggle_physics` or `update_physics`.
 *
 * Every sprite is one unit square and is sized by its entity's scale. The
 * 2D simulation multiplies a collider by the same scale, so picture and
 * collider always match.
 */

const coordinate = z.number().finite().min(-10_000).max(10_000);

/** Where a planned entity stands and which picture it shows. */
export const spritePlacementSchema = z.object({
  position: z.tuple([coordinate, coordinate]),
  textureAssetId: z.string().min(1).max(200).optional(),
  sortingOrder: z.number().int().min(-1000).max(1000),
  visible: z.boolean(),
});

export type ColorTint = [number, number, number, number];

export interface SpriteSpawn {
  entityId?: string | undefined;
  name: string;
  position: readonly [number, number];
  textureAssetId?: string | undefined;
  colorTint?: ColorTint | undefined;
  sortingLayer?: 'Background' | 'Default';
  sortingOrder: number;
}

export function spawnSpriteCommand(sprite: SpriteSpawn): EngineCommand {
  return {
    command: 'spawn_sprite',
    payload: {
      ...(sprite.entityId ? { id: sprite.entityId } : {}),
      name: sprite.name,
      position: [sprite.position[0], sprite.position[1], 0],
      ...(sprite.textureAssetId ? { textureAssetId: sprite.textureAssetId } : {}),
      ...(sprite.colorTint ? { colorTint: sprite.colorTint } : {}),
      customSize: [1, 1],
      sortingLayer: sprite.sortingLayer ?? 'Default',
      sortingOrder: sprite.sortingOrder,
    },
  };
}

/** Plain colours for the level itself, behind everything that acts. */
export const WORLD_SPRITE_LOOK: Readonly<
  Record<'ground' | 'platform' | 'wall' | 'floor', Pick<SpriteSpawn, 'colorTint' | 'sortingLayer' | 'sortingOrder'>>
> = {
  ground: { colorTint: [0.13, 0.32, 0.14, 1], sortingOrder: -10 },
  platform: { colorTint: [0.3, 0.16, 0.08, 1], sortingOrder: -5 },
  wall: { colorTint: [0.08, 0.1, 0.18, 1], sortingOrder: -9 },
  floor: { colorTint: [0.18, 0.38, 0.17, 1], sortingLayer: 'Background', sortingOrder: 0 },
};

const BODY_TYPE_2D = {
  dynamic: 'dynamic',
  fixed: 'static',
  kinematic_position: 'kinematic',
  kinematic_velocity: 'kinematic',
} as const satisfies Record<
  (typeof PHYSICS_ROLE_PROFILES)[PhysicsRole]['bodyType'],
  Physics2dData['bodyType']
>;

/** The 2D body of a role, from the same table 3D uses. */
export function physics2dForRole(role: PhysicsRole, view: 'side' | 'top'): Partial<Physics2dData> {
  const profile = PHYSICS_ROLE_PROFILES[role];
  const round = role === 'interactable' || role === 'projectile';
  return {
    bodyType: BODY_TYPE_2D[profile.bodyType],
    colliderShape: round ? 'circle' : 'box',
    // A little narrower than the picture, which has clear pixels at its sides.
    ...(round ? { radius: 0.45 } : { size: role === 'player' ? [0.7, 1] : [1, 1] }),
    isSensor: profile.isSensor,
    lockRotation: role === 'projectile' ? false : true,
    ...(role === 'player' ? { continuousDetection: true } : {}),
    // Seen from above, nothing falls.
    ...(view === 'top' ? { gravityScale: 0 } : {}),
  };
}

export function togglePhysics2dCommand(entityId: string): EngineCommand {
  return { command: 'toggle_physics2d', payload: { entityId, enabled: true } };
}

export function updatePhysics2dCommand(
  entityId: string,
  patch: Partial<Physics2dData>,
): EngineCommand {
  return { command: 'update_physics2d', payload: buildUpdatePhysics2dPayload(entityId, patch) };
}
