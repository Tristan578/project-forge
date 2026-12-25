/**
 * What a 2D plan needs beyond a 3D one (#10464).
 *
 * `buildPlan` calls this once, before it plans a step, and gets back the brief
 * it should build from and where every entity goes. Everything here is decided
 * at plan time, so the executors stay dispatch-only and the approval gate shows
 * the game that will be built.
 *
 * PURE and server-safe: no VALUE import on `@/stores` or `@/hooks`
 * (see `entityShape.ts`).
 */

import { characterController2dFromProfile, type View2d } from '@/lib/ai/physicsFeel';
import { builtinSpriteFor, builtinSpriteId } from '@/lib/sprite/builtinSprites';
import { looksLikeCameraName } from './cameraResolution';
import { resolveInputPreset } from './inputPresetResolution';
import { layoutEntities2d, type JumpReach } from './layout2d';
import { resolvePhysicsProfile } from './physicsProfileResolution';
import type { PlannedEntity } from './systems/registry';
import type { GameSystem, OrchestratorGDD } from './types';
import { buildWorldGeometry, type WorldEntityDescriptor } from './worldGeometry';

/** How one entity of a 2D game is drawn and where it stands. */
export interface SpritePlacement {
  position: [number, number];
  /** `builtin:<name>`; absent for something that is never drawn. */
  textureAssetId?: string;
  sortingOrder: number;
  visible: boolean;
}

export interface Plan2d {
  gdd: OrchestratorGDD;
  view: View2d;
  reach: JumpReach;
  /** The entity the 2D view follows from; never drawn, saved with the scene. */
  camera: PlannedEntity;
  /** The cast, without the lights a 2D game has no use for. Holds `camera`. */
  entities: PlannedEntity[];
  placements: Map<string, SpritePlacement>;
}

const TOP_VIEW = /top[\s_-]*down|overhead|isometric|twin[\s_-]*stick|bird.?s.?eye/i;
const SIDE_VIEW = /platform|side[\s_-]*scroll|\bjump|\brunner\b|auto[\s_-]*run/i;

function systemOf(gdd: OrchestratorGDD, category: string): GameSystem | undefined {
  return gdd.systems.find(system => system.category === category);
}

/**
 * Side view or top view. The systems say it first, then what the person wrote.
 * With no word about either, the movement system's own bindings decide, so the
 * keys and the gravity always belong to the same kind of game.
 */
export function resolveView2d(gdd: OrchestratorGDD): View2d {
  const movement = systemOf(gdd, 'movement')?.type;
  const stated = [movement, systemOf(gdd, 'camera')?.type, systemOf(gdd, 'world')?.type, gdd.description];
  for (const text of stated) {
    if (!text) continue;
    if (TOP_VIEW.test(text)) return 'top';
    if (SIDE_VIEW.test(text)) return 'side';
  }
  return resolveInputPreset('2d', movement) === 'platformer' ? 'side' : 'top';
}

/** What the player will be able to do, from the numbers the rig step will set. */
function reachOf(gdd: OrchestratorGDD, view: View2d): JumpReach {
  const profile = resolvePhysicsProfile(gdd.feelDirective, systemOf(gdd, 'movement')?.config);
  return characterController2dFromProfile(profile, view);
}

/**
 * A level to stand in and a camera that follows, for a brief that named
 * neither. In 3D a missing floor is repaired at the end of the build; a 2D
 * player would already have fallen out of the picture.
 */
function withRequiredSystems(gdd: OrchestratorGDD, view: View2d): OrchestratorGDD {
  const missing: GameSystem[] = [];
  if (!systemOf(gdd, 'world')) {
    missing.push({ category: 'world', type: view === 'side' ? 'platformer' : 'room', config: {}, priority: 'core', dependsOn: [] });
  }
  if (!systemOf(gdd, 'camera')) {
    missing.push({ category: 'camera', type: view === 'side' ? 'side-scroll' : 'top-down', config: {}, priority: 'core', dependsOn: [] });
  }
  return missing.length === 0 ? gdd : { ...gdd, systems: [...gdd.systems, ...missing] };
}

/** "SunLight", "Key Light": a lamp for a 3D scene. A "Street Lamp" is a prop and stays. */
function isLightRig(entity: PlannedEntity): boolean {
  if (entity.entity.role !== 'decoration') return false;
  const name = entity.entity.name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return /^sun$/i.test(name)
    || /^(?:(?:main|key|sun|ambient|directional|point|fill|spot|scene)\s*)*light(?:ing)?$/i.test(name);
}

function isCameraRig(entity: PlannedEntity): boolean {
  return entity.entity.role === 'decoration' && looksLikeCameraName(entity.entity.name);
}

/** Drawn in this order where sprites overlap: the player is always in front. */
const SORTING_ORDER: Readonly<Record<string, number>> = {
  decoration: -1,
  player: 10,
};

export function planGame2d(
  input: OrchestratorGDD,
  cast: readonly PlannedEntity[],
): Plan2d {
  const view = resolveView2d(input);
  const gdd = withRequiredSystems(input, view);
  const reach = reachOf(gdd, view);

  let camera: PlannedEntity | undefined;
  const drawn: PlannedEntity[] = [];
  for (const entity of cast) {
    if (isCameraRig(entity)) camera ??= entity;
    // A design with several scenes names its hero in each, and all of them become
    // one level: two of them would answer to the same keys.
    else if (entity.entity.role === 'player' && drawn.some(other => other.entity.role === 'player')) continue;
    else if (!isLightRig(entity)) drawn.push(entity);
  }
  // One name whatever the design calls it: the editor has a "Main Camera" of
  // its own, and two of them in the Hierarchy cannot be told apart.
  camera = {
    entityId: camera?.entityId ?? crypto.randomUUID(),
    scene: camera?.scene ?? gdd.scenes[0]?.name ?? 'Scene',
    entity: { name: 'Game Camera', role: 'decoration', systems: ['camera'], appearance: 'camera' },
  };

  // The same pure builder `systems/world.ts` calls for the spawns, so what the
  // layout stands things on is what will be there. Its warnings are reported
  // by that system, once.
  const world: WorldEntityDescriptor[] = [];
  for (const system of gdd.systems) {
    if (system.category !== 'world') continue;
    world.push(
      ...buildWorldGeometry({
        worldType: system.type,
        worldConfig: system.config,
        projectType: '2d',
        view2d: { view, reach },
      }).descriptors,
    );
  }

  const positions = layoutEntities2d(drawn, world, view, reach);
  const placements = new Map<string, SpritePlacement>();
  for (const { entityId, entity } of drawn) {
    placements.set(entityId, {
      position: positions.get(entityId) ?? [0, 0],
      textureAssetId: builtinSpriteId(builtinSpriteFor(entity.role, entity.name, entity.appearance)),
      sortingOrder: SORTING_ORDER[entity.role] ?? 0,
      visible: true,
    });
  }
  const player = drawn.find(entity => entity.entity.role === 'player');
  placements.set(camera.entityId, {
    position: (player && positions.get(player.entityId)) ?? [0, 0],
    sortingOrder: 0,
    visible: false,
  });

  return { gdd, view, reach, camera, entities: [...drawn, camera], placements };
}

/** Depth of an ordinary sprite: the `Default` layer in engine/src/core/sprite.rs. */
const DEFAULT_LAYER_Z = 100;
/** Short enough that a walking enemy never reaches the player's start. */
const MAX_PATROL_DISTANCE = 3;

/**
 * The 2D form of a gameplay component step.
 *
 * Three of them are written for a 3D world. Turning to face a target, or
 * spinning about the upright axis, turns a flat picture edge-on, where it
 * cannot be seen. A chase flies straight at the player, so an enemy nobody gave
 * a behaviour walks its stretch of floor instead. And a player who lost all
 * health came back at the origin rather than at the start.
 */
export function componentFor2d(
  input: Record<string, unknown>,
  plan: Pick<Plan2d, 'view' | 'placements'>,
  options: { authoredBehavior: boolean },
): Record<string, unknown> {
  switch (input.type) {
    case 'collectible':
      return { ...input, rotateSpeed: 0 };
    case 'follower': {
      if (options.authoredBehavior || plan.view === 'top') return { ...input, lookAtTarget: false };
      const speed = typeof input.speed === 'number' ? Math.min(input.speed, 2) : 2;
      return {
        entityId: input.entityId,
        type: 'movingPlatform',
        speed,
        waypoints: [[0, 0, 0], [-MAX_PATROL_DISTANCE, 0, 0]],
        pauseDuration: 0.5,
        loopMode: 'pingPong',
      };
    }
    case 'health': {
      const start = typeof input.entityId === 'string' ? plan.placements.get(input.entityId) : undefined;
      if (!start) return input;
      return { ...input, respawnPoint: [start.position[0], start.position[1], DEFAULT_LAYER_Z] };
    }
    default:
      return input;
  }
}
