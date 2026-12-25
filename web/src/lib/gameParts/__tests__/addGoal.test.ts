/**
 * @vitest-environment jsdom
 *
 * On the real editor store. The engine is a double that loses what the real one loses: a
 * command for an object that does not exist yet, and a physics change before physics is on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { recordEntityObservation } from '@/lib/game-creation/engineObservation';
import { validateWinnability } from '@/lib/playMode/winnabilityValidator';
import type { GameComponentData } from '@/stores/slices/types';
import { addGoal, freePlace } from '../addGoal';

type Thing = { name: string; position: number[]; scale: number[]; physics?: Record<string, unknown>; physicsEnabled?: boolean };
let things: Record<string, Thing>;

const state = () => useEditorStore.getState();
const canBeWon = () => validateWinnability(state().sceneGraph, state().allGameComponents).winnable;
const named = (name: string) => Object.values(things).filter((thing) => thing.name === name);

function addThing(id: string, name: string, thing: Partial<Thing> = {}) {
  things[id] = { name, position: [0, 0, 0], scale: [1, 1, 1], ...thing };
  const { sceneGraph } = state();
  useEditorStore.setState({
    sceneGraph: {
      ...sceneGraph,
      nodes: { ...sceneGraph.nodes, [id]: { entityId: id, name, parentId: null, children: [], components: [], visible: true } },
      rootIds: [...sceneGraph.rootIds, id],
    },
  });
}

/** What the engine does after the call has returned. */
const later = (work: () => void) => { setImmediate(work); };

const answer = (command: string, payload: unknown) => {
  const { entityId = '', ...rest } = payload as { entityId?: string } & Record<string, unknown>;
  const known = things[entityId];
  switch (command) {
    case 'spawn_entity':
      later(() => addThing(rest.id as string, rest.name as string, { position: rest.position as number[] }));
      break;
    case 'get_entity_details':
      if (known) later(() => recordEntityObservation({ entityId, rotation: [0, 0, 0], physics: null, physicsEnabled: false, ...known }));
      break;
    case 'update_transform': if (known) Object.assign(known, rest); break;
    case 'toggle_physics': if (known) later(() => { known.physics ??= {}; known.physicsEnabled = rest.enabled as boolean; }); break;
    case 'update_physics': if (known?.physics) Object.assign(known.physics, rest); break;
    case 'stop': later(() => useEditorStore.setState({ engineMode: 'edit' })); break;
  }
  return { success: true };
};
const dispatch = vi.fn(answer);

beforeEach(() => {
  dispatch.mockImplementation(answer);
  things = {};
  setCommandDispatcher(dispatch);
  useEditorStore.setState({
    sceneGraph: { nodes: {}, rootIds: [] }, allGameComponents: {}, engineMode: 'edit', projectType: '3d',
    projectId: null, openedSceneCount: 0,
  });
});
afterEach(() => { dispatch.mockClear(); });

describe('addGoal', () => {
  it('stops the game first, and gives an empty scene ground, a player and a goal', async () => {
    useEditorStore.setState({ engineMode: 'play' });
    expect(await addGoal()).toEqual({ ok: true, message: 'The game was stopped. Added a player and a goal. Press Play and win.' });
    expect(canBeWon()).toBe(true);
    expect(dispatch.mock.calls[0][0]).toBe('stop');
    const [ground, player, goal] = ['Ground', 'Player', 'Goal'].map((name) => named(name)[0]);
    expect(ground.physics).toMatchObject({ bodyType: 'fixed', isSensor: false });
    expect(player.physics).toMatchObject({ bodyType: 'dynamic', isSensor: false, lockRotationX: true });
    expect(goal.physics).toMatchObject({ bodyType: 'fixed', isSensor: true });
    // On the ground, whose top is at height 0, and apart.
    expect(player.position[1]).toBe(1);
    expect(Math.hypot(player.position[0] - goal.position[0], player.position[2] - goal.position[2])).toBeGreaterThan(1.7);
  });

  it('uses the floor and the object called Player that are there', async () => {
    addThing('floor', 'Floor', { position: [30, 4.75, 0], scale: [12, 0.5, 12] });
    addThing('ice', 'Ice', { scale: [5, 0.5, 5], physics: { bodyType: 'dynamic' } });
    addThing('hero', 'Player', { position: [30, 6, 0] });
    expect(await addGoal()).toEqual({ ok: true, message: 'Added a goal. Press Play and win.' });
    expect(canBeWon()).toBe(true);
    expect(named('Ground')).toEqual([]);
    expect(named('Player')).toHaveLength(1);
    expect(things.hero.physics).toMatchObject({ bodyType: 'dynamic' });
    expect(things.floor.physics).toMatchObject({ bodyType: 'fixed' });
    expect(things.ice.physics).toEqual({ bodyType: 'dynamic' });
    const [goal] = named('Goal');
    expect(goal.position[1]).toBe(6);
    expect(Math.abs(goal.position[0] - 30)).toBeLessThanOrEqual(6);
  });

  it('puts the goal beside the player of the first scene, and on its flat ground', async () => {
    addThing('plane', 'Ground', { scale: [5, 1, 5] });
    addThing('hero', 'Player', { position: [0, 0.5, 0] });
    await addGoal();
    const [{ position: [x, y, z] }] = named('Goal');
    expect(Math.hypot(x, z)).toBeGreaterThan(1.75);
    expect(y).toBe(1);
  });

  it('adds only a player for a goal that waited for one, and leaves a broken rule alone', async () => {
    const rule = (targetEntityId: string): GameComponentData =>
      ({ type: 'winCondition', winCondition: { conditionType: 'reachGoal', targetScore: null, targetEntityId } });
    addThing('flag', 'Flag');
    addThing('sign', 'Sign');
    useEditorStore.setState({ allGameComponents: { flag: [rule('flag')], sign: [rule('gone')] } });
    expect(await addGoal()).toMatchObject({ message: 'Added a player. Press Play and win.' });
    // Nothing would notice the touch without it.
    expect(things.flag).toMatchObject({ physicsEnabled: true, physics: { bodyType: 'fixed', isSensor: true } });
    expect(named('Goal')).toEqual([]);
    expect(state().allGameComponents.sign).toEqual([rule('gone')]);
  });

  const CONTROLLER: GameComponentData = {
    type: 'characterController', characterController: { speed: 5, jumpHeight: 2, gravityScale: 1, canDoubleJump: false },
  };

  it('gives a player made in the Inspector the physics that it lacks', async () => {
    addThing('hero', 'Hero');
    useEditorStore.setState({ allGameComponents: { hero: [CONTROLLER] } });
    expect(await addGoal()).toMatchObject({ message: 'Added a goal. Press Play and win.' });
    expect(named('Player')).toEqual([]);
    expect(things.hero).toMatchObject({ physicsEnabled: true, physics: { bodyType: 'dynamic', isSensor: false } });
  });

  it('switches physics on again without changing what was set by hand', async () => {
    addThing('hero', 'Hero', { physics: { bodyType: 'dynamic', friction: 0.9 }, physicsEnabled: false });
    useEditorStore.setState({ allGameComponents: { hero: [CONTROLLER] } });
    await addGoal();
    expect(things.hero).toMatchObject({ physicsEnabled: true, physics: { bodyType: 'dynamic', friction: 0.9 } });
    expect(things.hero.physics).not.toHaveProperty('isSensor');
  });

  it.each([
    ['another project is opened', { projectId: 'other' }],
    ['another scene is opened', { openedSceneCount: 99 }],
    ['Play is pressed', { engineMode: 'play' as const }],
  ])('adds nothing more when %s meanwhile', async (_when, change) => {
    addThing('box', 'Box');
    const adding = addGoal();
    useEditorStore.setState(change);
    expect(await adding).toMatchObject({ ok: false, error: expect.stringContaining('nothing more was added') });
    expect(dispatch.mock.calls.filter(([command]) => command === 'spawn_entity')).toEqual([]);
  });

  it('says so when the game does not stop, and adds nothing', async () => {
    useEditorStore.setState({ engineMode: 'play' });
    dispatch.mockImplementation(() => ({ success: true }));
    expect(await addGoal()).toEqual({ ok: false, error: 'The game did not stop. Press Stop and try again.' });
    expect(dispatch.mock.calls.map(([command]) => command)).toEqual(['stop']);
  });

  it('does it once for two quick clicks', async () => {
    await Promise.all([addGoal(), addGoal()]);
    expect(named('Goal')).toHaveLength(1);
  });

  it('refuses a 2D game with a reason', async () => {
    useEditorStore.setState({ projectType: '2d' });
    expect(await addGoal()).toEqual({ ok: false, error: 'This works in 3D games only.' });
  });
});

it('freePlace keeps away from what is there and stays on the floor', () => {
  const [x, z] = freePlace({ position: [0, 0, 0], scale: [10, 1, 10] }, [[0, 0, 0]]);
  expect(Math.hypot(x, z)).toBeCloseTo(2.5);
  // On a small floor, as far away as it goes.
  const [nearX, nearZ] = freePlace({ position: [3, 0, 3], scale: [5, 1, 5] }, [[3, 0, 3]]);
  expect(Math.hypot(nearX - 3, nearZ - 3)).toBeCloseTo(2);
});
