/**
 * Give a 3D game an end that the player can reach, with one click in Play's note (#10668).
 *
 * It waits for the engine between steps: a command for an object that was made in the same
 * frame, or a physics change in the frame that turns physics on, is lost without an error
 * (see `waitForEngineFrame`). The assistant does the same with the tools it has.
 */
import { useEditorStore, getCommandDispatcher } from '@/stores/editorStore';
import { buildMaterialFromPartial } from '@/lib/chat/handlers/helpers';
import { ownEntry } from '@/lib/chat/handlers/types';
import { defaultCharacterController } from '@/lib/game/characterControllerDefaults';
import { resolveCameraEntityId } from '@/lib/game-creation/cameraResolution';
import { readEntityObservation } from '@/lib/game-creation/engineObservation';
import { waitForEngineFrame } from '@/lib/game-creation/executors/engineDispatch';
import type { ObservedEntity } from '@/lib/game-creation/types';
import { validateWinnability } from '@/lib/playMode/winnabilityValidator';
import type { EntityType, GameComponentData } from '@/stores/slices/types';

export type AddGoalResult = { ok: true; message: string } | { ok: false; error: string };

type Vec3 = [number, number, number];
type Placed = { name: string; position: Vec3; scale: Vec3; hasPhysics: boolean };

/** About two seconds at 60 frames per second, since each wait takes two. */
const MAX_WAITS = 60;
const NOT_READY = 'The game engine is still loading. Try again in a moment.';

const PLAYER = { name: 'Player', shape: 'cube', scale: [1, 1, 1], color: [0.2, 0.45, 0.95, 1] } as const;
const GOAL = { name: 'Goal', shape: 'cylinder', scale: [1, 2, 1], color: [0.15, 0.8, 0.35, 1] } as const;
const GROUND = { name: 'Ground', shape: 'cube', scale: [20, 0.5, 20], color: [0.06, 0.2, 0.05, 1] } as const;
type Look = { name: string; shape: EntityType; scale: Readonly<Vec3>; color: readonly number[] };

// The engine needs a dynamic body on one side of every touch, or it reports none.
const PLAYER_BODY = { bodyType: 'dynamic', isSensor: false, lockRotationX: true, lockRotationY: true, lockRotationZ: true };
const GOAL_BODY = { bodyType: 'fixed', isSensor: true };
const GROUND_BODY = { bodyType: 'fixed', isSensor: false };

const state = () => useEditorStore.getState();

async function waitUntil(isDone: () => boolean): Promise<boolean> {
  for (let waits = 0; waits < MAX_WAITS; waits += 1) {
    if (isDone()) return true;
    await waitForEngineFrame();
  }
  return isDone();
}

/** Ask the engine where everything is that a player could touch. What does not answer is left out. */
async function askForPlaces(): Promise<Map<string, Placed>> {
  const nodes = Object.values(state().sceneGraph.nodes);
  const camera = resolveCameraEntityId(nodes);
  const ids = nodes
    .filter((node) => node.entityId !== camera && !node.components.some((name) => name.endsWith('Light')))
    .map((node) => node.entityId);
  const before = new Map(ids.map((id) => [id, readEntityObservation(id)]));
  for (const entityId of ids) getCommandDispatcher()?.('get_entity_details', { entityId });
  const answer = (id: string): ObservedEntity | undefined => {
    const now = readEntityObservation(id);
    return now === before.get(id) ? undefined : now;
  };
  await waitUntil(() => ids.every((id) => answer(id) !== undefined));
  return new Map(ids.flatMap((id): [string, Placed][] => {
    const found = answer(id);
    if (!found?.transform) return [];
    const { position, scale } = found.transform;
    return [[id, { name: state().sceneGraph.nodes[id]?.name ?? '', position, scale, hasPhysics: found.hasPhysics ?? false }]];
  }));
}

/** Wide, deep and flat: something to stand on. */
const isFloor = ({ scale: [width, height, depth] }: Placed) =>
  Math.min(width, depth) >= 3 && height <= Math.min(width, depth) / 3;

/** Height of a floor's top. A Plane is flat, whatever its height says, and the engine does not tell which object is one. */
const topOf = ({ name, position, scale: [, height] }: Placed) =>
  position[1] + (height === 1 && /^(plane|ground)/i.test(name) ? 0 : height / 2);

/** A place on the floor with nothing around it: its middle, or on rings around that. */
export function freePlace(floor: Pick<Placed, 'position' | 'scale'>, taken: readonly (readonly number[])[]): [x: number, z: number] {
  const [middleX, , middleZ] = floor.position;
  const reach = Math.min(floor.scale[0], floor.scale[2]) / 2 - 0.5;
  const places: [number, number][] = [[middleX, middleZ]];
  // On a small floor, as far out as it goes.
  for (const radius of [Math.min(2.5, reach), 4.5, 6.5, 8.5].filter((ring) => ring <= reach)) {
    for (let step = 0; step < 8; step += 1) {
      const angle = (step / 8) * Math.PI * 2;
      places.push([middleX + Math.cos(angle) * radius, middleZ + Math.sin(angle) * radius]);
    }
  }
  const space = ([x, z]: [number, number]) => Math.min(...taken.map(([otherX, , otherZ]) => Math.hypot(otherX - x, otherZ - z)));
  return places.find((place) => space(place) >= 1.75) ?? places.reduce((best, place) => (space(place) > space(best) ? place : best));
}

async function givePhysics(entityId: string, body: object) {
  state().togglePhysics(entityId, true);
  await waitForEngineFrame();
  // Not the store's `updatePhysics`: it writes the values into the Inspector of whatever is selected.
  getCommandDispatcher()?.('update_physics', { entityId, ...body });
}

async function spawn({ name, shape, scale, color }: Look, position: Vec3): Promise<string | null> {
  const entityId = state().spawnEntity(shape, name, position);
  if (!entityId || !await waitUntil(() => Object.hasOwn(state().sceneGraph.nodes, entityId))) return null;
  state().updateTransform(entityId, 'scale', [...scale]);
  state().updateMaterial(entityId, buildMaterialFromPartial({ baseColor: color }));
  return entityId;
}

const canBeWon = () => validateWinnability(state().sceneGraph, state().allGameComponents, 'win').winnable;

const hasPlayer = () => Object.keys(state().sceneGraph.nodes).some((id) =>
  ownEntry(state().allGameComponents, id)?.some(({ type }) => type === 'characterController'));

async function add(): Promise<AddGoalResult> {
  if (!getCommandDispatcher()) return { ok: false, error: NOT_READY };
  if (state().projectType === '2d') return { ok: false, error: 'This works in 3D games only.' };
  // Stop would undo what is changed while the game runs.
  if (state().engineMode !== 'edit') {
    state().stop();
    if (!await waitUntil(() => state().engineMode === 'edit')) {
      return { ok: false, error: 'The game did not stop. Press Stop and try again.' };
    }
    await waitForEngineFrame();
  }
  if (canBeWon()) return { ok: true, message: 'This game can be won already.' };

  const places = await askForPlaces();
  let floor = [...places.values()].filter(isFloor)
    .sort((a, b) => b.scale[0] * b.scale[2] - a.scale[0] * a.scale[2])[0];
  if (!floor) {
    floor = { name: GROUND.name, position: [0, -GROUND.scale[1] / 2, 0], scale: [...GROUND.scale], hasPhysics: true };
    const ground = await spawn(GROUND, floor.position);
    if (!ground) return { ok: false, error: 'The ground could not be added. Try again.' };
    await givePhysics(ground, GROUND_BODY);
  }
  // A player falls through a floor without physics. One that was given physics by hand stays as it is.
  for (const [entityId, place] of places) {
    if (isFloor(place) && !place.hasPhysics) await givePhysics(entityId, GROUND_BODY);
  }

  const top = topOf(floor);
  const taken = [...places.values()].filter((place) => !isFloor(place)).map(({ position }) => position);
  const added: string[] = [];

  if (!hasPlayer()) {
    // The object that its maker calls the player already, or a new one.
    let player = [...places.keys()].find((id) => state().sceneGraph.nodes[id]?.name.trim().toLowerCase() === 'player') ?? null;
    if (!player) {
      const [x, z] = freePlace(floor, taken);
      taken.push([x, top, z]);
      player = await spawn(PLAYER, [x, top + 1, z]);
      if (!player) return { ok: false, error: 'The player could not be added. Try again.' };
      added.push('a player');
    }
    await givePhysics(player, PLAYER_BODY);
    const controller: GameComponentData = { type: 'characterController', characterController: defaultCharacterController('3d') };
    state().addGameComponent(player, controller);
  }

  // A goal that only waited for a player works now.
  if (!canBeWon()) {
    const [x, z] = freePlace(floor, taken);
    const goal = await spawn(GOAL, [x, top + 1, z]);
    if (!goal) return { ok: false, error: 'The goal could not be added. Try again.' };
    await givePhysics(goal, GOAL_BODY);
    state().addGameComponent(goal, {
      type: 'winCondition', winCondition: { conditionType: 'reachGoal', targetScore: null, targetEntityId: goal },
    });
    state().selectEntity(goal, 'replace');
    added.push('a goal');
  }
  await waitForEngineFrame();
  return { ok: true, message: `${added.length > 0 ? `Added ${added.join(' and ')}. ` : ''}Press Play and win.` };
}

let running: Promise<AddGoalResult> | null = null;

/** Add what is missing to win: a player, a goal, and ground to stand on. A second click waits for the first. */
export function addGoal(): Promise<AddGoalResult> {
  running ??= add().finally(() => { running = null; });
  return running;
}
