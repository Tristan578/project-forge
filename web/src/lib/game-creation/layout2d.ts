/**
 * Where a generated 2D game puts everything (#10464).
 *
 * The brief names a cast but never a position, so before this module every
 * entity of a 2D game spawned on the same spot at the origin: the player stood
 * inside the berries and the goal, and the game was over (or unreadable) on the
 * first frame. This module turns "a fox, three berries and an exit" into a level
 * a person can finish: the player starts at the left end of the floor, the goal
 * stands at the right end, and everything that has to be touched is only ever
 * placed on ground the player's own jump can reach.
 *
 * PURE, like `worldGeometry.ts`: descriptors in, positions out. It dispatches
 * nothing and takes no VALUE import on `@/stores` or `@/hooks` (RSC boundary,
 * see `entityShape.ts`).
 */

import type { PlannedEntity } from './systems/registry';
import type { WorldEntityDescriptor } from './worldGeometry';

/** World 2D gravity, `Gravity2d::default()` in engine/src/core/physics_2d_sim.rs. */
export const WORLD_GRAVITY_2D = 9.81;

/** What the player can do, in world units. Every sprite is one unit square. */
export interface JumpReach {
  speed: number;
  /** Apex above the take-off point. */
  jumpHeight: number;
  /** The body's own gravity scale; multiplies `WORLD_GRAVITY_2D`. */
  gravityScale: number;
}

/** A flat top the player can stand on. */
export interface Surface {
  left: number;
  right: number;
  top: number;
}

/** Aim for less than the theoretical limit: a jump that needs a perfect press is not a route. */
const RISE_MARGIN = 0.85;
const GAP_MARGIN = 0.7;
/** Half a sprite: the distance from a surface to the centre of what stands on it. */
const HALF_BODY = 0.5;
/** Clear floor between the end walls and whatever stands nearest to them. */
const EDGE_MARGIN = 2.5;
/** Nothing is placed closer to the player's start than this. */
const START_CLEARANCE = 4;
/** Room between neighbouring pickups on one surface. */
const PICKUP_SPACING = 1.5;

/** How high a surface may be above the player's feet and still be reached. */
export function safeRise(reach: JumpReach): number {
  return Math.max(0, reach.jumpHeight * RISE_MARGIN);
}

/** How wide a gap the player clears when the landing is `rise` above the take-off. */
export function safeGap(reach: JumpReach, rise: number): number {
  const gravity = WORLD_GRAVITY_2D * reach.gravityScale;
  if (!(gravity > 0) || rise > reach.jumpHeight) return 0;
  // Up to the apex, then down to the landing height.
  const airtime =
    Math.sqrt((2 * reach.jumpHeight) / gravity)
    + Math.sqrt((2 * (reach.jumpHeight - rise)) / gravity);
  return airtime * reach.speed * GAP_MARGIN;
}

function canStep(from: Surface, to: Surface, reach: JumpReach): boolean {
  const rise = to.top - from.top;
  if (rise > safeRise(reach)) return false;
  const gap = Math.max(0, to.left - from.right, from.left - to.right);
  if (gap > safeGap(reach, Math.max(rise, 0))) return false;
  // Straight above, a platform is a ceiling. The player needs floor beside it
  // to jump up past its edge.
  if (gap === 0 && rise > 0) return from.left <= to.left - 1 || from.right >= to.right + 1;
  return true;
}

/** Every surface the player can get to from `surfaces[start]`, `start` included. */
export function reachableSurfaces(
  surfaces: readonly Surface[],
  start: number,
  reach: JumpReach,
): Surface[] {
  const first = surfaces[start];
  if (!first) return [];
  const seen = new Set<number>([start]);
  const queue: Surface[] = [first];
  for (let head = 0; head < queue.length; head += 1) {
    const from = queue[head];
    if (!from) continue;
    for (let i = 0; i < surfaces.length; i += 1) {
      const to = surfaces[i];
      if (!to || seen.has(i) || !canStep(from, to, reach)) continue;
      seen.add(i);
      queue.push(to);
    }
  }
  return queue;
}

function surfaceOf(descriptor: WorldEntityDescriptor): Surface {
  const [x, y] = descriptor.position;
  const [width, height] = descriptor.scale;
  return { left: x - width / 2, right: x + width / 2, top: y + height / 2 };
}

/** `count` positions spread evenly over [from, to], ends included. */
function spread(count: number, from: number, to: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [(from + to) / 2];
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) out.push(from + ((to - from) * i) / (count - 1));
  return out;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export type Position2d = [number, number];

/** Side view: a floor, platforms, gravity and a jump. */
function layoutSideView(
  entities: readonly PlannedEntity[],
  world: readonly WorldEntityDescriptor[],
  reach: JumpReach,
): Map<string, Position2d> {
  const positions = new Map<string, Position2d>();
  const groundDescriptor = world.find(d => d.role === 'ground');
  const ground: Surface = groundDescriptor
    ? surfaceOf(groundDescriptor)
    : { left: -20, right: 20, top: 0 };
  const surfaces: Surface[] = [ground];
  for (const descriptor of world) {
    if (descriptor.role === 'platform') surfaces.push(surfaceOf(descriptor));
  }
  const reachable = reachableSurfaces(surfaces, 0, reach);

  // A very short floor still needs a start left of its goal.
  const margin = Math.min(EDGE_MARGIN, (ground.right - ground.left) / 4);
  const startX = ground.left + margin;
  const goalX = ground.right - margin;
  const from = Math.min(startX + START_CLEARANCE, goalX);
  // Enemies walk a few units toward the start, so they begin further out.
  const walkersFrom = Math.min(startX + START_CLEARANCE * 1.5, goalX);
  const to = Math.max(from, goalX - START_CLEARANCE / 2);

  const put = (entity: PlannedEntity, x: number, top: number): void => {
    positions.set(entity.entityId, [round2(x), round2(top + HALF_BODY)]);
  };

  const pickups: PlannedEntity[] = [];
  const bystanders: PlannedEntity[] = [];
  let players = 0;
  let goals = 0;
  for (const entity of entities) {
    switch (entity.entity.role) {
      case 'player':
        put(entity, startX + players * 1.2, ground.top);
        players += 1;
        break;
      case 'trigger':
        put(entity, goalX - goals * PICKUP_SPACING, ground.top);
        goals += 1;
        break;
      case 'interactable':
        pickups.push(entity);
        break;
      default:
        bystanders.push(entity);
    }
  }

  const bystanderXs = spread(bystanders.length, walkersFrom, Math.max(walkersFrom, to));
  bystanders.forEach((entity, i) => put(entity, bystanderXs[i] ?? walkersFrom, ground.top));

  // Pickups: one on each reachable surface in turn, so a jump is worth making,
  // then the next round, until everything has a place.
  const shelves = reachable.map((surface, i) =>
    i === 0
      ? { left: from, right: to, top: surface.top }
      : { left: surface.left + HALF_BODY, right: surface.right - HALF_BODY, top: surface.top },
  );
  // Platforms first: with a single berry, the berry is up there.
  const order = [...shelves.slice(1), ...shelves.slice(0, 1)].sort((a, b) => a.left - b.left);
  const perShelf = new Map<Surface, PlannedEntity[]>(order.map(shelf => [shelf, []]));
  pickups.forEach((entity, i) => {
    const shelf = order[i % order.length];
    if (shelf) perShelf.get(shelf)?.push(entity);
  });
  for (const [shelf, items] of perShelf) {
    const xs = spread(items.length, shelf.left, shelf.right);
    items.forEach((entity, i) => put(entity, xs[i] ?? shelf.left, shelf.top));
  }

  return positions;
}

/** Top view: no gravity, everything lies on one floor around the player. */
function layoutTopDown(
  entities: readonly PlannedEntity[],
  world: readonly WorldEntityDescriptor[],
): Map<string, Position2d> {
  const positions = new Map<string, Position2d>();
  const floor = world.find(d => d.role === 'ground');
  const halfWidth = (floor?.scale[0] ?? 30) / 2 - 1.5;
  const halfHeight = (floor?.scale[1] ?? 20) / 2 - 1.5;
  const obstacles = world.filter(d => d.role === 'platform');
  const blocked = (x: number, y: number): boolean =>
    obstacles.some(
      d =>
        Math.abs(x - d.position[0]) < d.scale[0] / 2 + 1
        && Math.abs(y - d.position[1]) < d.scale[1] / 2 + 1,
    );

  // An evenly filled ellipse (the sunflower pattern): deterministic, no two
  // things on one spot, and nothing in the middle where the player starts.
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  const others = entities.filter(e => e.entity.role !== 'player');
  let slot = 0;
  const slots = others.length * 2 + 8;
  const next = (): Position2d => {
    for (; slot < slots; slot += 1) {
      const radius = 0.35 + 0.65 * Math.sqrt((slot + 0.5) / slots);
      const x = radius * halfWidth * Math.cos(slot * GOLDEN_ANGLE);
      const y = radius * halfHeight * Math.sin(slot * GOLDEN_ANGLE);
      if (blocked(x, y)) continue;
      slot += 1;
      return [round2(x), round2(y)];
    }
    return [0, round2(halfHeight)];
  };

  let players = 0;
  for (const entity of entities) {
    if (entity.entity.role === 'player') {
      positions.set(entity.entityId, [round2(players * 1.2), 0]);
      players += 1;
    } else {
      positions.set(entity.entityId, next());
    }
  }
  return positions;
}

/** A position for every entity handed in. */
export function layoutEntities2d(
  entities: readonly PlannedEntity[],
  world: readonly WorldEntityDescriptor[],
  view: 'side' | 'top',
  reach: JumpReach,
): Map<string, Position2d> {
  return view === 'side'
    ? layoutSideView(entities, world, reach)
    : layoutTopDown(entities, world);
}
