/**
 * @vitest-environment jsdom
 *
 * The buttons and the assistant, on the real editor store. The engine is a double that
 * loses what the real one loses: a command for an object that does not exist yet, and a
 * physics change before physics is on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { executeToolCall } from '@/lib/chat/executor';
import { recordCameraObservation, recordEntityObservation } from '@/lib/game-creation/engineObservation';
import { validateWinnability } from '@/lib/playMode/winnabilityValidator';
import { partOf } from '../gameParts';
import { addGamePart, addMissingPhysics, addObject, addWayToWin, setGamePart } from '../gamePartActions';

type Thing = { position: number[]; scale: number[]; physics?: Record<string, unknown>; physicsEnabled?: boolean };
let things: Record<string, Thing>;
let selected: string | null;

const state = () => useEditorStore.getState();
const componentsOf = (id: string) => state().allGameComponents[id] ?? [];
const canBeWon = () => validateWinnability(state().sceneGraph, state().allGameComponents).winnable;
const idOf = (result: Awaited<ReturnType<typeof addGamePart>>) => {
  if (!result.ok || !result.entityId) throw new Error(JSON.stringify(result));
  return result.entityId;
};

function addThing(id: string, name: string, thing: Partial<Thing> = {}) {
  things[id] = { position: [0, 0, 0], scale: [1, 1, 1], ...thing };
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

const dispatch = vi.fn((command: string, payload: unknown) => {
  const { entityId = '', ...rest } = payload as { entityId?: string } & Record<string, unknown>;
  const known = things[entityId];
  switch (command) {
    case 'spawn_entity':
      later(() => addThing(rest.id as string, (rest.name as string | undefined) ?? 'Object', { ...(rest.position ? { position: rest.position as number[] } : {}) }));
      break;
    case 'get_entity_details':
      if (known) later(() => recordEntityObservation({ entityId, rotation: [0, 0, 0], physics: null, physicsEnabled: false, ...known }));
      break;
    case 'get_camera_state':
      later(() => recordCameraObservation({ yaw: 0.785, pitch: 0.615, radius: 8.66, focus: [0, 0, 0] }));
      break;
    case 'update_transform':
      if (known) Object.assign(known, rest);
      break;
    case 'toggle_physics':
      if (known) later(() => { known.physicsEnabled = rest.enabled as boolean; if (rest.enabled) known.physics ??= {}; else delete known.physics; });
      break;
    case 'update_physics':
      if (known?.physics) Object.assign(known.physics, rest);
      break;
    case 'select_entity':
      if (known) selected = entityId;
      break;
    case 'play': useEditorStore.setState({ engineMode: 'play' }); break;
    case 'stop': later(() => useEditorStore.setState({ engineMode: 'edit' })); break;
  }
  return { success: true };
});

beforeEach(() => {
  things = {};
  selected = null;
  setCommandDispatcher(dispatch);
  useEditorStore.setState({
    sceneGraph: { nodes: {}, rootIds: [] }, allGameComponents: {}, engineMode: 'edit', projectType: '3d', noWayToWin: false,
    projectId: null, openedSceneCount: 0,
  });
});
afterEach(() => { dispatch.mockClear(); });

describe('adding parts', () => {
  it('makes a game that can be won from a player and three coins, clicked quickly', async () => {
    const results = await Promise.all([addGamePart('player'), addGamePart('coin'), addGamePart('coin'), addGamePart('coin')]);
    const [player, ...coins] = results.map(idOf);

    expect(canBeWon()).toBe(true);
    expect(things[player].physics).toMatchObject({ bodyType: 'dynamic', isSensor: false, lockRotationX: true });
    for (const coin of coins) expect(things[coin].physics).toMatchObject({ bodyType: 'fixed', isSensor: true });
    // Each stands on its own place, and the last one is selected.
    expect(new Set(Object.values(things).map(({ position: [x, , z] }) => `${x} ${z}`)).size).toBe(4);
    expect(selected).toBe(coins[2]);
    expect(Object.values(state().sceneGraph.nodes).map(({ name }) => name)).toEqual(['Player', 'Coin', 'Coin 2', 'Coin 3']);
  });

  it('makes the floor solid for a player, unless it was given physics by hand', async () => {
    addThing('floor', 'Ground', { scale: [5, 1, 5] });
    addThing('ice', 'Ice', { scale: [5, 1, 5], physics: { bodyType: 'dynamic' } });
    addThing('box', 'Box');
    await addGamePart('player');
    expect(things.floor.physics).toMatchObject({ bodyType: 'fixed', isSensor: false });
    expect(things.ice.physics).toEqual({ bodyType: 'dynamic' });
    expect(things.box.physics).toBeUndefined();
  });

  it('gives coins their rule when the player comes last', async () => {
    await addGamePart('coin');
    expect(canBeWon()).toBe(false);
    await addGamePart('player');
    expect(canBeWon()).toBe(true);
  });

  it('wins at the goal, not with the coins, once there is a goal', async () => {
    const player = idOf(await addGamePart('player'));
    await addGamePart('coin');
    const goal = idOf(await addGamePart('goal'));
    expect(componentsOf(player).some(({ type }) => type === 'winCondition')).toBe(false);
    expect(componentsOf(goal)).toEqual([
      { type: 'winCondition', winCondition: { conditionType: 'reachGoal', targetScore: null, targetEntityId: goal } },
    ]);
    // Without the goal the coins count again.
    await setGamePart(goal, null);
    expect(componentsOf(player).at(-1)).toMatchObject({ winCondition: { conditionType: 'collectAll' } });
  });

  it('puts an enemy away from the player, and turns the view when there is no room in it', async () => {
    addThing('floor', 'Ground', { position: [0, -0.25, 0], scale: [20, 0.5, 20] });
    const player = idOf(await addGamePart('player'));
    const enemy = idOf(await addGamePart('enemy'));
    const far = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
    expect(far(things[player].position, things[enemy].position)).toBeGreaterThan(3);
    expect(dispatch.mock.calls.some(([command]) => command === 'focus_camera')).toBe(false);

    things.floor.position = [60, -0.25, 60];
    const coin = idOf(await addGamePart('coin'));
    expect(dispatch).toHaveBeenCalledWith('focus_camera', { entityId: coin });
  });

  it('makes a large ground under everything when there is none', async () => {
    const ground = idOf(await addGamePart('ground'));
    expect(things[ground]).toMatchObject({ position: [0, -0.25, 0], scale: [20, 0.5, 20] });
  });

  it('does nothing while a game runs or before the engine is there', async () => {
    useEditorStore.setState({ engineMode: 'play' });
    expect(await addGamePart('coin')).toMatchObject({ ok: false, error: expect.stringContaining('Stop the game') });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('adding a plain object (#10674)', () => {
  it('selects it, and puts the next one on another place', async () => {
    const first = idOf(await addObject('cube'));
    expect(selected).toBe(first);
    const second = idOf(await addObject('cube'));
    expect(selected).toBe(second);
    expect(things[second].position).not.toEqual(things[first].position);
  });

  it('leaves the place of a light to the engine', async () => {
    await addObject('directional_light');
    expect(dispatch.mock.calls.find(([command]) => command === 'spawn_entity')?.[1]).not.toHaveProperty('position');
  });
});

it('lets a coin that was made by hand be touched (#10667)', async () => {
  addThing('box', 'Box');
  await addMissingPhysics('box');
  expect(things.box.physics).toMatchObject({ bodyType: 'fixed', isSensor: true });
});

describe('changing the part of an object', () => {
  it('takes away what the last part added and nothing else', async () => {
    addThing('box', 'Box');
    state().addGameComponent('box', { type: 'checkpoint', checkpoint: { autoSave: true } });
    await setGamePart('box', 'enemy');
    expect(componentsOf('box').map(({ type }) => type)).toEqual(['checkpoint', 'damageZone', 'follower']);
    await setGamePart('box', 'coin');
    expect(componentsOf('box').map(({ type }) => type)).toEqual(['checkpoint', 'collectible']);
    await setGamePart('box', null);
    expect(componentsOf('box').map(({ type }) => type)).toEqual(['checkpoint']);
    expect(things.box.physics).toBeUndefined();
  });

  it('keeps what a person changed by hand', async () => {
    addThing('box', 'Box');
    await setGamePart('box', 'player');
    const change = (type: 'health' | 'characterController', fields: object) => {
      const component = componentsOf('box').find((one) => one.type === type) as unknown as Record<string, object>;
      state().updateGameComponent('box', { type, [type]: { ...component[type], ...fields } } as never);
    };
    change('health', { maxHp: 300 });
    change('characterController', { speed: 9 });
    things.box.physics!.friction = 0.9;

    // The same choice once more changes nothing.
    await setGamePart('box', 'player');
    expect(componentsOf('box')).toMatchObject([{ characterController: { speed: 9 } }, { health: { maxHp: 300 } }]);

    // Another part cannot be played with the keys, but the health stays on the object.
    expect(await setGamePart('box', 'coin')).toMatchObject({ message: expect.stringContaining('come back if you choose Player again') });
    expect(componentsOf('box').map(({ type }) => type)).toEqual(['health', 'collectible']);
    expect(things.box.physics).toMatchObject({ friction: 0.9, isSensor: true });

    await setGamePart('box', 'player');
    expect(componentsOf('box').find(({ type }) => type === 'characterController')).toMatchObject({ characterController: { speed: 9 } });
  });

  it('starts the player again where it stands', async () => {
    addThing('box', 'Box', { position: [3, 1, -2] });
    await setGamePart('box', 'player');
    expect(componentsOf('box').find(({ type }) => type === 'health')).toMatchObject({ health: { respawnPoint: [3, 1, -2] } });
  });
});

describe('the assistant', () => {
  it('does the same as the buttons', async () => {
    addThing('box', 'Box');
    const changed = await executeToolCall('set_game_part', { part: 'coin', entityId: 'box' }, state());
    expect(changed).toMatchObject({ success: true, result: { entityId: 'box' } });
    const added = await executeToolCall('set_game_part', { part: 'player' }, state());
    expect(added.success).toBe(true);
    expect(canBeWon()).toBe(true);
    await executeToolCall('set_game_part', { part: 'none', entityId: 'box' }, state());
    expect(partOf('box', componentsOf('box'), null)).toBeNull();
  });

  it.each([[{ part: 'none' }], [{ part: 'boss' }], [{ part: 'coin', entityId: 'gone' }]])('refuses %j', async (args) => {
    expect(await executeToolCall('set_game_part', args, state())).toMatchObject({ success: false, error: expect.any(String) });
  });
});

describe('addWayToWin', () => {
  it('stops the game and adds a player and a goal', async () => {
    state().play();
    expect(state().noWayToWin).toBe(true);
    const result = await addWayToWin();
    expect(result).toEqual({ ok: true, entityId: expect.any(String), message: 'The game was stopped. Added a player and a goal. Reach the goal to win. Press Play to try it.' });
    expect(state().engineMode).toBe('edit');
    expect(canBeWon()).toBe(true);
  });

  it('lets an object called Player be the player', async () => {
    addThing('hero', 'Player');
    expect(await addWayToWin()).toMatchObject({ ok: true, message: 'Added a goal. Reach the goal to win. Press Play to try it.' });
    expect(partOf('hero', componentsOf('hero'), null)).toBe('player');
  });

  const CONTROLLER = {
    type: 'characterController' as const, characterController: { speed: 5, jumpHeight: 2, gravityScale: 1, canDoubleJump: false },
  };

  it('gives a player and coins made in the Inspector the physics that they lack (#10668)', async () => {
    addThing('hero', 'Hero');
    addThing('gem', 'Gem');
    addThing('ruby', 'Ruby', { physics: { bodyType: 'fixed', friction: 0.9 }, physicsEnabled: false });
    const collectible = { type: 'collectible' as const, collectible: { value: 1, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 90 } };
    useEditorStore.setState({ allGameComponents: { hero: [CONTROLLER], gem: [collectible], ruby: [collectible] } });
    expect(await addWayToWin()).toMatchObject({ ok: true, message: expect.stringContaining('Collect all coins') });
    expect(canBeWon()).toBe(true);
    expect(things.hero).toMatchObject({ physicsEnabled: true, physics: { bodyType: 'dynamic', isSensor: false } });
    expect(things.gem).toMatchObject({ physicsEnabled: true, physics: { bodyType: 'fixed', isSensor: true } });
    expect(things.ruby).toEqual(expect.objectContaining({ physicsEnabled: true, physics: { bodyType: 'fixed', friction: 0.9 } }));
  });

  it('gives an empty scene ground to stand on', async () => {
    await addWayToWin();
    expect(Object.values(things)).toContainEqual(expect.objectContaining({ scale: [20, 0.5, 20], physics: expect.objectContaining({ bodyType: 'fixed' }) }));
  });

  it.each([
    ['another project is opened', { projectId: 'other' }],
    ['another scene is opened', { openedSceneCount: 99 }],
    ['Play is pressed', { engineMode: 'play' as const }],
  ])('adds nothing more when %s meanwhile', async (_when, change) => {
    addThing('box', 'Box');
    const adding = addWayToWin();
    await Promise.resolve();
    await Promise.resolve();
    useEditorStore.setState(change);
    expect(await adding).toMatchObject({ ok: false, error: expect.stringContaining('nothing more was changed') });
    expect(dispatch.mock.calls.filter(([command]) => command === 'spawn_entity')).toEqual([]);
  });

  it('replaces a goal that was deleted', async () => {
    await addGamePart('player');
    state().addGameComponent(Object.keys(things)[0], {
      type: 'winCondition', winCondition: { conditionType: 'reachGoal', targetScore: null, targetEntityId: 'gone' },
    });
    expect(await addWayToWin()).toMatchObject({ ok: true, message: expect.stringContaining('Added a goal.') });
    expect(canBeWon()).toBe(true);
  });
});
