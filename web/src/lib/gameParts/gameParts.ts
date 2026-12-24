/**
 * The parts an object can play in a game: player, coin, enemy, goal, ground (#10667).
 *
 * One part stands for everything the engine needs to make it work: physics, game
 * components and the links between objects. The Inspector, the Add menu, the note in
 * Play and the assistant all go through `gamePartActions.ts`, so a click and a request
 * give the same result. This file holds the rules and touches nothing.
 */
import { ownEntry } from '@/lib/chat/handlers/types';
import { requiresWinCondition } from '@/lib/playMode/completionMode';
import { validateWinnability } from '@/lib/playMode/winnabilityValidator';
import { gameComponentFields } from '@/lib/engine/gameComponentWire';
import { defaultCharacterController } from '@/lib/game/characterControllerDefaults';
import type { GameComponentData, PhysicsData, SceneGraph } from '@/stores/slices/types';

export const GAME_PARTS = ['player', 'coin', 'enemy', 'goal', 'ground'] as const;
export type GamePart = (typeof GAME_PARTS)[number];

type Vec3 = [number, number, number];

export interface GamePartInfo {
  /** The name on the button, and of a new object. */
  label: string;
  /** What it does in the game, in words a child knows. */
  description: string;
  shape: 'cube' | 'sphere' | 'cylinder';
  scale: Vec3;
  /** Height of the object's centre when it is added, with the ground at 0. */
  height: number;
  rotation?: Vec3;
  /** Linear, as the engine reads it: 0.2 already looks like middle grey. */
  color: [number, number, number, number];
  physics: Pick<PhysicsData, 'bodyType' | 'isSensor'> & { upright?: true };
}

export const GAME_PART_INFO: Readonly<Record<GamePart, GamePartInfo>> = {
  player: {
    label: 'Player',
    description: 'You move it with the keys.',
    shape: 'cube', scale: [1, 1, 1], height: 1, color: [0.02, 0.1, 0.8, 1],
    // The engine needs a dynamic body on one side of every touch, or it reports none.
    physics: { bodyType: 'dynamic', isSensor: false, upright: true },
  },
  coin: {
    label: 'Coin',
    description: 'Touch it to collect it.',
    // A cylinder on its edge: the engine spins it around the vertical axis.
    shape: 'cylinder', scale: [0.8, 0.12, 0.8], height: 0.6, rotation: [Math.PI / 2, 0, 0],
    color: [1, 0.45, 0.01, 1],
    physics: { bodyType: 'fixed', isSensor: true },
  },
  enemy: {
    label: 'Enemy',
    description: 'It follows the player. If it touches you, you start again.',
    shape: 'sphere', scale: [1, 1, 1], height: 0.5, color: [0.75, 0.02, 0.02, 1],
    physics: { bodyType: 'fixed', isSensor: true },
  },
  goal: {
    label: 'Goal',
    description: 'Reach it to win.',
    shape: 'cylinder', scale: [1, 2, 1], height: 1, color: [0.02, 0.6, 0.12, 1],
    physics: { bodyType: 'fixed', isSensor: true },
  },
  ground: {
    label: 'Ground',
    description: 'You can stand on it.',
    shape: 'cube', scale: [4, 0.5, 4], height: 0.25, color: [0.06, 0.2, 0.05, 1],
    physics: { bodyType: 'fixed', isSensor: false },
  },
};

export function isGamePart(value: unknown): value is GamePart {
  return (GAME_PARTS as readonly unknown[]).includes(value);
}

type Components = Record<string, GameComponentData[]>;
type Scene = { sceneGraph: SceneGraph; allGameComponents: Components };

const has = (components: readonly GameComponentData[], type: GameComponentData['type']) =>
  components.some((component) => component.type === type);

export const isOwnGoal = (entityId: string, component: GameComponentData) =>
  component.type === 'winCondition'
  && component.winCondition.conditionType === 'reachGoal'
  && component.winCondition.targetEntityId === entityId;

/** Which part an object plays, or null. A ground has no components, only physics. */
export function partOf(
  entityId: string,
  components: readonly GameComponentData[],
  physics: { data: PhysicsData | null; enabled: boolean } | null,
): GamePart | null {
  if (has(components, 'characterController')) return 'player';
  if (has(components, 'collectible')) return 'coin';
  if (components.some((component) => isOwnGoal(entityId, component))) return 'goal';
  if (has(components, 'damageZone')) return 'enemy';
  if (physics?.enabled && physics.data?.bodyType === 'fixed' && !physics.data.isSensor) return 'ground';
  return null;
}

/** Components that only work when something can touch the object, which takes physics. */
const NEEDS_TOUCH: ReadonlySet<GameComponentData['type']> = new Set([
  'characterController', 'collectible', 'damageZone', 'checkpoint', 'teleporter', 'triggerZone',
]);

export function needsPhysics(entityId: string, components: readonly GameComponentData[]): boolean {
  return components.some((component) => NEEDS_TOUCH.has(component.type) || isOwnGoal(entityId, component));
}

/** The components a part puts on the object itself. */
export function componentsFor(part: GamePart, entityId: string, position: Vec3): GameComponentData[] {
  switch (part) {
    case 'player':
      return [
        { type: 'characterController', characterController: defaultCharacterController('3d') },
        {
          type: 'health',
          health: {
            maxHp: 100, currentHp: 100, invincibilitySecs: 0.5,
            respawnOnDeath: true, respawnPoint: position, despawnOnDeath: false,
          },
        },
      ];
    case 'coin':
      return [{
        type: 'collectible',
        collectible: { value: 1, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 90 },
      }];
    case 'enemy':
      return [
        { type: 'damageZone', damageZone: { damagePerSecond: 100, oneShot: true } },
        // It has to reach the player: with the usual stop distance it would never touch.
        { type: 'follower', follower: { targetEntityId: null, speed: 2, stopDistance: 0, lookAtTarget: true } },
      ];
    case 'goal':
      return [{
        type: 'winCondition',
        winCondition: { conditionType: 'reachGoal', targetScore: null, targetEntityId: entityId },
      }];
    case 'ground':
      return [];
  }
}

const isCoinRule = (component: GameComponentData) =>
  component.type === 'winCondition' && component.winCondition.conditionType === 'collectAll';

const PART_COMPONENTS: Readonly<Record<GamePart, readonly GameComponentData['type'][]>> = {
  // The coin rule sits on the player, see `missingLinks`.
  player: ['characterController', 'health', 'winCondition'],
  coin: ['collectible'],
  enemy: ['damageZone', 'follower'],
  goal: ['winCondition'],
  ground: [],
};

/** The components that go when an object stops playing `part`. Everything else on it stays. */
export function componentsToRemove(
  part: GamePart,
  entityId: string,
  components: readonly GameComponentData[],
): GameComponentData['type'][] {
  return components
    .filter((component) => PART_COMPONENTS[part].includes(component.type)
      && (component.type !== 'winCondition'
        || (part === 'goal' ? isOwnGoal(entityId, component) : isCoinRule(component))))
    .map((component) => component.type);
}

/** Without these an object does not play the part. The rest only helps, such as the player's health. */
const DEFINING: ReadonlySet<GameComponentData['type']> = new Set([
  'characterController', 'collectible', 'damageZone', 'winCondition',
]);
export const definesPart = (type: GameComponentData['type']) => DEFINING.has(type);

/** Set by the editor itself, or while a game runs. They do not show that a person changed anything. */
const NOT_BY_HAND = new Set(['respawnPoint', 'targetEntityId', 'currentHp']);

/** Whether a component differs from what the part gave it, so that someone's work is in it. */
export function wasChanged(component: GameComponentData, part: GamePart, entityId: string): boolean {
  const given = componentsFor(part, entityId, [0, 0, 0]).find(({ type }) => type === component.type);
  if (!given) return false;
  const now = gameComponentFields(component);
  return Object.entries(gameComponentFields(given)).some(([field, value]) => {
    if (NOT_BY_HAND.has(field)) return false;
    // The engine keeps numbers less exactly than the browser.
    return typeof value === 'number' && typeof now[field] === 'number'
      ? Math.abs(value - now[field]) > 1e-3
      : JSON.stringify(value) !== JSON.stringify(now[field]);
  });
}

export type GameLink =
  | { action: 'add'; entityId: string; component: GameComponentData }
  | { action: 'remove'; entityId: string; type: GameComponentData['type'] };

/**
 * What has to be linked between objects for the parts to work together:
 * enemies need someone to follow, and coins need a rule that says they win the game.
 *
 * The rule sits on the player, because the engine removes a collected coin and would
 * remove the rule with it.
 * @param formerPlayer An object that was the player until now. Enemies stop following it.
 */
export function missingLinks({ sceneGraph, allGameComponents }: Scene, formerPlayer?: string): GameLink[] {
  const present = Object.keys(sceneGraph.nodes)
    .map((entityId) => ({ entityId, components: ownEntry(allGameComponents, entityId) ?? [] }));
  const player = present.find(({ components }) => has(components, 'characterController'));
  if (!player) return [];

  const links: GameLink[] = [];
  for (const { entityId, components } of present) {
    if (!has(components, 'damageZone')) continue;
    for (const component of components) {
      if (component.type !== 'follower') continue;
      const target = component.follower.targetEntityId;
      if (target && target !== formerPlayer && Object.hasOwn(sceneGraph.nodes, target)) continue;
      links.push({
        action: 'add', entityId,
        component: { type: 'follower', follower: { ...component.follower, targetEntityId: player.entityId } },
      });
    }
  }

  const hasRule = present.some(({ components }) => has(components, 'winCondition'));
  const hasCoins = present.some(({ components }) => has(components, 'collectible'));
  if (!hasRule && hasCoins && requiresWinCondition(sceneGraph.completionMode)) {
    links.push({
      action: 'add', entityId: player.entityId,
      component: {
        type: 'winCondition',
        winCondition: { conditionType: 'collectAll', targetScore: null, targetEntityId: null },
      },
    });
  }
  return links;
}

/** With a goal in the game, reaching it wins and coins only give points. */
export function rulesReplacedByGoal({ sceneGraph, allGameComponents }: Scene): GameLink[] {
  return Object.keys(sceneGraph.nodes).flatMap((entityId) =>
    (ownEntry(allGameComponents, entityId) ?? [])
      .filter(isCoinRule)
      .map((component): GameLink => ({ action: 'remove', entityId, type: component.type })));
}

export interface WayToWin {
  needsPlayer: boolean;
  /** Rules that can never be met, such as a goal that was deleted. */
  brokenRules: string[];
  /** Coins in the scene are enough. Without any, a goal is added. */
  needsGoal: boolean;
}

/** What is missing before the game can be won, or null if it can be won already. */
export function missingWayToWin({ sceneGraph, allGameComponents }: Scene): WayToWin | null {
  if (validateWinnability(sceneGraph, allGameComponents, sceneGraph.completionMode).winnable) return null;
  const present = Object.keys(sceneGraph.nodes)
    .map((entityId) => ({ entityId, components: ownEntry(allGameComponents, entityId) ?? [] }));
  const needsPlayer = !present.some(({ components }) => has(components, 'characterController'));
  // Each rule on its own, and with a player: a rule that only waits for one is not broken.
  const others = present.flatMap(({ components }) => components.filter(({ type }) => type !== 'winCondition'));
  const player: GameComponentData = {
    type: 'characterController', characterController: defaultCharacterController('3d'),
  };
  const works = (entityId: string, rule: GameComponentData) =>
    validateWinnability(sceneGraph, { [entityId]: [rule, player, ...others] }).winnable;
  const rules = present.flatMap(({ entityId, components }) => components
    .filter((component) => component.type === 'winCondition')
    .map((component) => ({ entityId, works: works(entityId, component) })));
  return {
    needsPlayer,
    brokenRules: rules.filter((rule) => !rule.works).map(({ entityId }) => entityId),
    needsGoal: !rules.some((rule) => rule.works)
      && !present.some(({ components }) => has(components, 'collectible')),
  };
}
