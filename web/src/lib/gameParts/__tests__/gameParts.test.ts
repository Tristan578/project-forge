import { describe, expect, it } from 'vitest';
import { validateWinnability } from '@/lib/playMode/winnabilityValidator';
import type { GameComponentData, PhysicsData, SceneGraph } from '@/stores/slices/types';
import { GAME_PARTS, componentsFor, missingLinks, missingWayToWin, partOf, wasChanged } from '../gameParts';

const graph = (...ids: string[]): SceneGraph => ({
  nodes: Object.fromEntries(ids.map((id) => [id, {
    entityId: id, name: id, parentId: null, children: [], components: [], visible: true,
  }])),
  rootIds: ids,
});
const player = componentsFor('player', 'player', [0, 1, 0]);
const coin = componentsFor('coin', 'coin', [0, 1, 0]);
const rule = (conditionType: 'reachGoal' | 'collectAll' | 'score', targetEntityId: string | null = null): GameComponentData =>
  ({ type: 'winCondition', winCondition: { conditionType, targetScore: null, targetEntityId } });

describe('partOf', () => {
  it('recognizes every part by what the part adds', () => {
    const physics = { data: { bodyType: 'fixed', isSensor: false } as PhysicsData, enabled: true };
    for (const part of GAME_PARTS) expect(partOf('it', componentsFor(part, 'it', [0, 0, 0]), physics)).toBe(part);
  });

  it('calls nothing special what only carries a rule about another object', () => {
    expect(partOf('it', [rule('reachGoal', 'other')], null)).toBeNull();
  });
});

describe('missingLinks', () => {
  it('lets coins win the game, with the rule on the player, who stays when coins are collected', () => {
    const links = missingLinks({ sceneGraph: graph('coin', 'player'), allGameComponents: { player, coin } });
    expect(links).toEqual([{ action: 'add', entityId: 'player', component: rule('collectAll') }]);
  });

  it.each([
    ['there is a goal', { player, coin, goal: componentsFor('goal', 'goal', [0, 0, 0]) }, undefined],
    ['the game is not meant to be won', { player, coin }, 'sandbox' as const],
    ['there is no player yet', { coin }, undefined],
  ])('adds no rule when %s', (_name, allGameComponents, completionMode) => {
    const sceneGraph = { ...graph('coin', 'player', 'goal'), ...(completionMode ? { completionMode } : {}) };
    expect(missingLinks({ sceneGraph, allGameComponents })).toEqual([]);
  });

  it('points an enemy at the player, unless it follows something else that exists', () => {
    const enemyOf = (targetEntityId: string | null) => componentsFor('enemy', 'enemy', [0, 0, 0]).map((component) =>
      (component.type === 'follower' ? { ...component, follower: { ...component.follower, targetEntityId } } : component));
    const targets = (target: string | null, former?: string) => missingLinks({
      sceneGraph: graph('enemy', 'player', 'friend'),
      allGameComponents: { player, enemy: enemyOf(target) },
    }, former).map((link) => (link.action === 'add' && link.component.type === 'follower' ? link.component.follower.targetEntityId : null));
    expect(targets(null)).toEqual(['player']);
    expect(targets('deleted')).toEqual(['player']);
    expect(targets('friend')).toEqual([]);
    expect(targets('friend', 'friend')).toEqual(['player']);
  });

  it('ignores what a deleted object left behind', () => {
    expect(missingLinks({ sceneGraph: graph('coin'), allGameComponents: { player, coin } })).toEqual([]);
  });
});

describe('missingWayToWin', () => {
  const missing = (allGameComponents: Record<string, GameComponentData[]>, ids = ['player', 'coin', 'other']) =>
    missingWayToWin({ sceneGraph: graph(...ids), allGameComponents });

  it('asks for a player and a goal in an empty scene', () => {
    expect(missing({})).toEqual({ needsPlayer: true, needsGoal: true, brokenRules: [] });
  });
  it('is content with coins', () => {
    expect(missing({ player, coin })).toEqual({ needsPlayer: false, needsGoal: false, brokenRules: [] });
  });
  it('replaces rules that can never be met', () => {
    expect(missing({ player, other: [rule('reachGoal', 'deleted')] })).toEqual({ needsPlayer: false, needsGoal: true, brokenRules: ['other'] });
    expect(missing({ player, other: [rule('score')] })).toEqual({ needsPlayer: false, needsGoal: true, brokenRules: ['other'] });
  });
  it('keeps a rule that only waits for a player', () => {
    expect(missing({ other: [rule('reachGoal', 'other')] })).toEqual({ needsPlayer: true, needsGoal: false, brokenRules: [] });
  });
  it('has nothing to say about a game that can be won', () => {
    const won = { player: [...player, rule('collectAll')], coin };
    expect(validateWinnability(graph('player', 'coin'), won).winnable).toBe(true);
    expect(missing(won)).toBeNull();
  });
});

describe('wasChanged', () => {
  const [, health] = componentsFor('player', 'hero', [4, 1, 4]);
  it('sees what a person changed, and nothing that the editor or the engine did', () => {
    if (health.type !== 'health') throw new Error('health expected');
    expect(wasChanged(health, 'player', 'hero')).toBe(false);
    expect(wasChanged({ type: 'health', health: { ...health.health, currentHp: 20, invincibilitySecs: 0.50001 } }, 'player', 'hero')).toBe(false);
    expect(wasChanged({ type: 'health', health: { ...health.health, maxHp: 300 } }, 'player', 'hero')).toBe(true);
  });
});
