/**
 * What the six 2D starter games are built from (#10464, #9815).
 *
 * A 2D view draws sprites and nothing else, and a 2D character is moved by the
 * 2D simulation. Every object here is therefore a sprite one unit square, sized
 * by its scale, with a 2D body of the same size. That is also what a generated
 * 2D game is made of (`lib/game-creation/plan2d.ts`).
 */

import { builtinSpriteId, type BuiltinSpriteName } from '@/lib/sprite/builtinSprites';
import type { Physics2dData } from '@/stores/slices/types';
import type { EntitySnapshotData, SceneFileData } from './index';

type Color = [number, number, number, number];
type Components = NonNullable<EntitySnapshotData['gameComponents']>;

export interface SpriteOptions {
  /** A picture that ships with the engine. Without one the sprite is a plain colour. */
  picture?: BuiltinSpriteName;
  color?: Color;
  scale?: [number, number];
  /** Higher is drawn on top. */
  order?: number;
  visible?: boolean;
  body?: Partial<Physics2dData>;
  components?: Components;
}

export function sprite(
  entityId: string,
  entityName: string,
  [x, y]: [number, number],
  options: SpriteOptions = {},
): EntitySnapshotData {
  const { picture, color = [1, 1, 1, 1], scale = [1, 1], order = 0, visible = true, body, components } = options;
  return {
    entityId,
    entityName,
    entityType: 'Sprite',
    parentId: null,
    visible,
    transform: { translation: [x, y, 0], rotation: [0, 0, 0, 1], scale: [scale[0], scale[1], 1] },
    sprite: { textureAssetId: picture ? builtinSpriteId(picture) : null, colorTint: color, sortingOrder: order },
    ...(body ? { physics2d: body } : {}),
    ...(components ? { gameComponents: components } : {}),
  };
}

/** Stands still and stops whatever runs into it. */
export const SOLID: Partial<Physics2dData> = { bodyType: 'static', friction: 0.5 };
/** Notices a touch and stops nothing: a pickup, a goal, something that hurts. */
export const TOUCH: Partial<Physics2dData> = { bodyType: 'static', isSensor: true };

/** A character with gravity. `gravityScale` 2 makes a jump quick rather than floaty. */
export const SIDE_VIEW_BODY: Partial<Physics2dData> = {
  bodyType: 'dynamic', size: [0.7, 1], lockRotation: true, continuousDetection: true, gravityScale: 2,
};
/** A character seen from above: nothing pulls it anywhere. */
export const TOP_VIEW_BODY: Partial<Physics2dData> = { ...SIDE_VIEW_BODY, gravityScale: 0 };

/**
 * The game camera. It is part of the scene, so it is saved with it, and never
 * drawn. In Play the 2D view follows `target`.
 */
export function followCamera(target: string, [x, y]: [number, number]): EntitySnapshotData {
  return { ...sprite('camera', 'Game Camera', [x, y], { visible: false }), gameCamera: { targetEntity: target } };
}

/** Holds the script that keeps score. Never drawn. */
export function gameManager(components?: Components): EntitySnapshotData {
  return sprite('game_manager', 'GameManager', [0, -30], { visible: false, ...(components ? { components } : {}) });
}

/** Walks from where it stands to `distance` units further and back. */
export function patrol(distance: number, speed: number): Components[number] {
  return {
    type: 'movingPlatform',
    movingPlatform: { speed, waypoints: [[0, 0, 0], [distance, 0, 0]], pauseDuration: 0.3, loopMode: 'pingPong' },
  };
}

/** One touch costs the game: the player starts again from `respawnPoint`. */
export const DEADLY: Components[number] = { type: 'damageZone', damageZone: { damagePerSecond: 100, oneShot: true } };

/** Back to `start` when hit. Depth 100 is the ordinary sprite layer. */
export function startsAgainAt([x, y]: [number, number]): Components[number] {
  return {
    type: 'health',
    health: { maxHp: 3, currentHp: 3, respawnOnDeath: true, respawnPoint: [x, y, 100], despawnOnDeath: false },
  };
}

export const PICKUP: Components[number] = { type: 'collectible', collectible: { value: 1, rotateSpeed: 0 } };

/** Everything of a 2D scene file except its objects. */
export function scene2d(
  name: string,
  options: { zoom: number; inputBindings?: SceneFileData['inputBindings']; entities: EntitySnapshotData[] },
): SceneFileData {
  return {
    formatVersion: 3,
    metadata: { name, createdAt: '2026-12-24T00:00:00.000Z', modifiedAt: '2026-12-24T00:00:00.000Z' },
    environment: {},
    ambientLight: { color: [1, 1, 1], brightness: 300 },
    inputBindings: options.inputBindings ?? {},
    camera2d: { zoom: options.zoom },
    entities: options.entities,
  };
}
