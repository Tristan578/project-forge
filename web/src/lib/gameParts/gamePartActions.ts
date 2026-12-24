/**
 * Give an object a part in the game, or add a new object that plays one (#10667).
 *
 * The buttons and the assistant's `set_game_part` call the same functions. Each waits for
 * the engine between steps: a command for an object that was made in the same frame, or a
 * physics change in the frame that turns physics on, is lost without an error
 * (see `waitForEngineFrame`).
 */
import { useEditorStore, getCommandDispatcher } from '@/stores/editorStore';
import { buildMaterialFromPartial, buildPhysicsFromPartial } from '@/lib/chat/handlers/helpers';
import { ownEntry } from '@/lib/chat/handlers/types';
import { readEntityObservation } from '@/lib/game-creation/engineObservation';
import { waitForEngineFrame } from '@/lib/game-creation/executors/engineDispatch';
import { resolveCameraEntityId } from '@/lib/game-creation/cameraResolution';
import type { EntityType, SceneNode } from '@/stores/slices/types';
import {
  GAME_PART_INFO, componentsFor, componentsToRemove, freePlace, missingLinks, missingWayToWin,
  partOf, rulesReplacedByGoal, type GameLink, type GamePart,
} from './gameParts';

export type GamePartResult =
  | { ok: true; entityId: string | null; message: string }
  | { ok: false; error: string };

/** About two seconds at 60 frames per second, since each wait takes two. */
const MAX_WAITS = 60;
/** An object at least this wide or deep is something to stand on, so others may stand on it. */
const FLOOR_SIZE = 3;

const NOT_READY = 'The game engine is still loading. Try again in a moment.';
const NOT_WHILE_PLAYING = 'Stop the game first, then change it.';
const ONLY_3D = 'This works in 3D games only.';

const state = () => useEditorStore.getState();

async function waitUntil(isDone: () => boolean): Promise<boolean> {
  for (let waits = 0; waits < MAX_WAITS; waits += 1) {
    if (isDone()) return true;
    await waitForEngineFrame();
  }
  return isDone();
}

// One change at a time, so that three quick clicks on Coin find three free places.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => { /* reported to its own caller */ });
  return result;
}

function whyNot(): string | null {
  if (!getCommandDispatcher()) return NOT_READY;
  if (state().engineMode !== 'edit') return NOT_WHILE_PLAYING;
  if (state().projectType === '2d') return ONLY_3D;
  return null;
}

type Placed = { position: [number, number, number]; scale: [number, number, number]; hasPhysics: boolean };

/** Ask the engine where objects are. One that does not answer is left out. */
async function placesOf(entityIds: readonly string[]): Promise<Map<string, Placed>> {
  const dispatch = getCommandDispatcher();
  if (!dispatch) return new Map();
  const before = new Map(entityIds.map((id) => [id, readEntityObservation(id)]));
  for (const entityId of entityIds) dispatch('get_entity_details', { entityId });
  const answered = (id: string) => readEntityObservation(id) !== before.get(id);
  await waitUntil(() => entityIds.every(answered));
  const places = new Map<string, Placed>();
  for (const id of entityIds) {
    const answer = answered(id) ? readEntityObservation(id) : undefined;
    if (answer?.transform) {
      const { position, scale } = answer.transform;
      places.set(id, { position, scale, hasPhysics: answer.hasPhysics ?? false });
    }
  }
  return places;
}

const isLight = (node: SceneNode) => node.components.some((name) => name.endsWith('Light'));

/** Where everything is that a player could see or touch. */
function placesOfObjects(): Promise<Map<string, Placed>> {
  const nodes = Object.values(state().sceneGraph.nodes);
  const camera = resolveCameraEntityId(nodes);
  return placesOf(nodes
    .filter((node) => node.entityId !== camera && !isLight(node))
    .map((node) => node.entityId));
}

const isFloor = ({ scale: [width, , depth] }: Placed) => width >= FLOOR_SIZE && depth >= FLOOR_SIZE;

/** A place on the ground where no other object stands. */
export async function findFreePlace(): Promise<[x: number, z: number]> {
  const places = await placesOfObjects();
  return freePlace([...places.values()].filter((place) => !isFloor(place)).map(({ position }) => position));
}

function applyLinks(links: readonly GameLink[]): void {
  for (const link of links) {
    if (link.action === 'add') state().addGameComponent(link.entityId, link.component);
    else state().removeGameComponent(link.entityId, link.type);
  }
}

async function givePhysics(entityId: string, part: GamePart) {
  const { bodyType, isSensor, upright = false } = GAME_PART_INFO[part].physics;
  state().togglePhysics(entityId, true);
  await waitForEngineFrame();
  // Not the store's `updatePhysics`: it writes the values into the Inspector of
  // whatever is selected. The engine reports them for the right object.
  getCommandDispatcher()?.('update_physics', {
    entityId,
    ...buildPhysicsFromPartial({
      bodyType, isSensor, lockRotationX: upright, lockRotationY: upright, lockRotationZ: upright,
    }),
  });
}

/** A player falls through a floor without physics. One that was given physics by hand stays as it is. */
async function makeFloorsSolid() {
  for (const [entityId, place] of await placesOfObjects()) {
    if (isFloor(place) && !place.hasPhysics) await givePhysics(entityId, 'ground');
  }
}

async function givePart(entityId: string, part: GamePart | null, position: [number, number, number]) {
  const components = ownEntry(state().allGameComponents, entityId) ?? [];
  const last = partOf(entityId, components, null);
  if (last && last !== part) {
    for (const type of componentsToRemove(last, entityId, components)) state().removeGameComponent(entityId, type);
  }

  if (part) {
    await givePhysics(entityId, part);
    if (part === 'player') await makeFloorsSolid();
    if (part === 'goal') applyLinks(rulesReplacedByGoal(state()));
    for (const component of componentsFor(part, entityId, position)) state().addGameComponent(entityId, component);
  } else {
    state().togglePhysics(entityId, false);
  }
  applyLinks(missingLinks(state(), last === 'player' && part !== 'player' ? entityId : undefined));
  await waitForEngineFrame();
}

function newName(label: string): string {
  const names = new Set(Object.values(state().sceneGraph.nodes).map((node) => node.name));
  if (!names.has(label)) return label;
  let number = 2;
  while (names.has(`${label} ${number}`)) number += 1;
  return `${label} ${number}`;
}

async function addNow(part: GamePart): Promise<GamePartResult> {
  const info = GAME_PART_INFO[part];
  const name = newName(info.label);
  const [x, z] = await findFreePlace();
  const position: [number, number, number] = [x, info.height, z];
  const entityId = state().spawnEntity(info.shape, name, position);
  if (!entityId) return { ok: false, error: NOT_READY };
  if (!await waitUntil(() => Object.hasOwn(state().sceneGraph.nodes, entityId))) {
    return { ok: false, error: `${name} could not be added. Try again.` };
  }
  state().updateTransform(entityId, 'scale', info.scale);
  if (info.rotation) state().updateTransform(entityId, 'rotation', info.rotation);
  state().updateMaterial(entityId, buildMaterialFromPartial({ baseColor: info.color }));
  await givePart(entityId, part, position);
  state().selectEntity(entityId, 'replace');
  return { ok: true, entityId, message: `Added ${name}. ${info.description}` };
}

/** Add a new object that plays `part`, on a free place, and select it. */
export function addGamePart(part: GamePart): Promise<GamePartResult> {
  return inTurn(async () => {
    const error = whyNot();
    return error ? { ok: false, error } : addNow(part);
  });
}

async function setNow(entityId: string, part: GamePart | null): Promise<GamePartResult> {
  const node = ownEntry(state().sceneGraph.nodes, entityId);
  if (!node) return { ok: false, error: 'This object is not in the scene any more.' };
  const place = (await placesOf([entityId])).get(entityId);
  if (!place) return { ok: false, error: `${node.name} could not be changed. Try again.` };
  await givePart(entityId, part, place.position);
  return {
    ok: true, entityId,
    message: part
      ? `${node.name} is now: ${GAME_PART_INFO[part].label}. ${GAME_PART_INFO[part].description}`
      : `${node.name} does nothing special now.`,
  };
}

/** Height at which a new object stands on the ground. The engine's own places for the rest. */
const HEIGHT_ON_GROUND: Partial<Record<EntityType, number>> = {
  cube: 0.5, sphere: 0.5, cylinder: 0.5, cone: 0.5, torus: 0.5, capsule: 0.75, plane: 0.01,
};

/** Add a plain object on a free place and select it, so that it can be seen and changed (#10674). */
export function addObject(type: EntityType): Promise<GamePartResult> {
  return inTurn(async () => {
    if (!getCommandDispatcher()) return { ok: false, error: NOT_READY };
    const height = HEIGHT_ON_GROUND[type];
    let position: [number, number, number] | undefined;
    if (height !== undefined && state().projectType !== '2d') {
      const [x, z] = await findFreePlace();
      position = [x, height, z];
    }
    const entityId = state().spawnEntity(type, undefined, position);
    if (!entityId) return { ok: false, error: NOT_READY };
    if (await waitUntil(() => Object.hasOwn(state().sceneGraph.nodes, entityId))) {
      state().selectEntity(entityId, 'replace');
    }
    return { ok: true, entityId, message: 'Added.' };
  });
}

/** Give an object the physics that its components need, such as a coin that nothing can touch. */
export function addMissingPhysics(entityId: string): Promise<GamePartResult> {
  return inTurn(async () => {
    const error = whyNot();
    if (error) return { ok: false, error };
    const isPlayer = partOf(entityId, ownEntry(state().allGameComponents, entityId) ?? [], null) === 'player';
    await givePhysics(entityId, isPlayer ? 'player' : 'coin');
    if (isPlayer) await makeFloorsSolid();
    return { ok: true, entityId, message: 'Now it can be touched.' };
  });
}

/** Let an object play `part`, or nothing special with null. Its look and place stay. */
export function setGamePart(entityId: string, part: GamePart | null): Promise<GamePartResult> {
  return inTurn(async () => {
    const error = whyNot();
    return error ? { ok: false, error } : setNow(entityId, part);
  });
}

/** An object the creator already calls the player, but which cannot be moved yet. */
function namedPlayer(): string | undefined {
  return Object.values(state().sceneGraph.nodes).find((node) =>
    node.name.trim().toLowerCase() === 'player'
    && partOf(node.entityId, ownEntry(state().allGameComponents, node.entityId) ?? [], null) === null)?.entityId;
}

/**
 * Do what is missing so that the game can be won: a player, and coins or a goal.
 * A running game is stopped first, because Stop would undo changes made while it runs.
 */
export function addWayToWin(): Promise<GamePartResult> {
  return inTurn(async () => {
    if (state().engineMode !== 'edit') {
      state().stop();
      if (!await waitUntil(() => state().engineMode === 'edit')) {
        return { ok: false, error: 'The game did not stop. Press Stop and try again.' };
      }
      await waitForEngineFrame();
    }
    const error = whyNot();
    if (error) return { ok: false, error };
    const missing = missingWayToWin(state());
    if (!missing) return { ok: true, entityId: null, message: 'This game can be won already.' };

    for (const entityId of missing.brokenRules) state().removeGameComponent(entityId, 'winCondition');
    let entityId: string | null = null;
    const added: string[] = [];
    if (missing.needsPlayer) {
      const candidate = namedPlayer();
      const result = candidate ? await setNow(candidate, 'player') : await addNow('player');
      if (!result.ok) return result;
      ({ entityId } = result);
      if (!candidate) added.push('a player');
    }
    if (missing.needsGoal) {
      const result = await addNow('goal');
      if (!result.ok) return result;
      ({ entityId } = result);
      added.push('a goal');
    }
    applyLinks(missingLinks(state()));
    const how = missing.needsGoal ? 'Reach the goal to win.' : 'Collect all coins to win.';
    return {
      ok: true, entityId,
      message: `${added.length > 0 ? `Added ${added.join(' and ')}. ` : ''}${how} Press Play to try it.`,
    };
  });
}
