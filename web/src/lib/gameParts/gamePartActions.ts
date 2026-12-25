/**
 * Give an object a part in the game, or add a new object that plays one (#10667).
 *
 * The buttons and the assistant's `set_game_part` call the same functions. Each waits for
 * the engine between steps: a command for an object that was made in the same frame, or a
 * physics change in the frame that turns physics on, is lost without an error
 * (see `waitForEngineFrame`).
 */
import { useEditorStore, getCommandDispatcher } from '@/stores/editorStore';
import { buildMaterialFromPartial } from '@/lib/chat/handlers/helpers';
import { ownEntry } from '@/lib/chat/handlers/types';
import { readCameraObservation, readEntityObservation } from '@/lib/game-creation/engineObservation';
import { EDITOR_CANVAS_ID } from '@/lib/engine/canvasId';
import { waitForEngineFrame } from '@/lib/game-creation/executors/engineDispatch';
import { resolveCameraEntityId } from '@/lib/game-creation/cameraResolution';
import type { EntityType, GameComponentData, SceneNode } from '@/stores/slices/types';
import {
  GAME_PART_INFO, componentsFor, componentsToRemove, definesPart, isOwnGoal, missingLinks, missingWayToWin,
  partOf, rulesReplacedByGoal, wasChanged, type GameLink, type GamePart,
} from './gameParts';
import { findPlace, isFloor, type Place, type Placed, type View, type Wish } from './freePlace';

export type GamePartResult =
  | { ok: true; entityId: string | null; message: string }
  | { ok: false; error: string };

/** About two seconds at 60 frames per second, since each wait takes two. */
const MAX_WAITS = 60;
/** A new enemy starts this far from the player, who then has time to look around. */
const ENEMY_DISTANCE = 5;
/** Under everything, when there is no ground at all yet. Its top is at height 0. */
const FIRST_GROUND = { scale: [20, 0.5, 20] as [number, number, number], height: -0.25 };

const CHANGED = 'Another scene was opened, or the game was started or stopped, so nothing more was changed.';
const NOT_READY = 'The game engine is still loading. Try again in a moment.';
const NOT_WHILE_PLAYING = 'Stop the game first, then change it.';
const ONLY_3D = 'This works in 3D games only.';

const state = () => useEditorStore.getState();

/** What a change works on. Every wait checks that it is still the same scene, in the same mode. */
class SceneChanged extends Error {}
const now = () => {
  const { projectId, openedSceneCount, engineMode } = state();
  return { projectId, openedSceneCount, engineMode };
};
let target: ReturnType<typeof now> = { projectId: null, openedSceneCount: 0, engineMode: 'edit' };

async function nextFrame() {
  await waitForEngineFrame();
  const { projectId, openedSceneCount, engineMode } = now();
  if (projectId !== target.projectId || openedSceneCount !== target.openedSceneCount || engineMode !== target.engineMode) {
    throw new SceneChanged();
  }
}

async function waitUntil(isDone: () => boolean): Promise<boolean> {
  for (let waits = 0; waits < MAX_WAITS; waits += 1) {
    if (isDone()) return true;
    await nextFrame();
  }
  return isDone();
}

// One change at a time, so that three quick clicks on Coin find three free places.
let queue: Promise<unknown> = Promise.resolve();
function inTurn(work: () => Promise<GamePartResult>): Promise<GamePartResult> {
  const result = queue.then(() => {
    target = now();
    return work();
  }).catch((error: unknown): GamePartResult => {
    if (error instanceof SceneChanged) return { ok: false, error: CHANGED };
    throw error;
  });
  queue = result.catch(() => { /* reported to its own caller */ });
  return result;
}

function whyNot(): string | null {
  if (!getCommandDispatcher()) return NOT_READY;
  if (state().engineMode !== 'edit') return NOT_WHILE_PLAYING;
  if (state().projectType === '2d') return ONLY_3D;
  return null;
}

type Found = Placed & { hasPhysics: boolean; physicsEnabled: boolean };

/** Ask the engine where objects are. One that does not answer is left out. */
async function placesOf(entityIds: readonly string[]): Promise<Map<string, Found>> {
  const dispatch = getCommandDispatcher();
  if (!dispatch) return new Map();
  const before = new Map(entityIds.map((id) => [id, readEntityObservation(id)]));
  for (const entityId of entityIds) dispatch('get_entity_details', { entityId });
  const answered = (id: string) => readEntityObservation(id) !== before.get(id);
  await waitUntil(() => entityIds.every(answered));
  const places = new Map<string, Found>();
  for (const id of entityIds) {
    const answer = answered(id) ? readEntityObservation(id) : undefined;
    if (answer?.transform) {
      const { position, rotation, scale } = answer.transform;
      const name = ownEntry(state().sceneGraph.nodes, id)?.name ?? '';
      places.set(id, { name, position, rotation, scale, hasPhysics: answer.hasPhysics ?? false, physicsEnabled: answer.physicsEnabled ?? false });
    }
  }
  return places;
}

const isLight = (node: SceneNode) => node.components.some((name) => name.endsWith('Light'));

/** Where everything is that a player could see or touch. */
function placesOfObjects(): Promise<Map<string, Found>> {
  const nodes = Object.values(state().sceneGraph.nodes);
  const camera = resolveCameraEntityId(nodes);
  return placesOf(nodes
    .filter((node) => node.entityId !== camera && !isLight(node))
    .map((node) => node.entityId));
}

/** How the editor looks at the scene, or undefined if the engine does not say. */
async function currentView(): Promise<View | undefined> {
  const before = readCameraObservation();
  getCommandDispatcher()?.('get_camera_state', {});
  await waitUntil(() => readCameraObservation() !== before);
  const camera = readCameraObservation();
  if (!camera) return undefined;
  const canvas = document.getElementById(EDITOR_CANVAS_ID);
  const aspect = canvas && canvas.clientHeight > 0 ? canvas.clientWidth / canvas.clientHeight : 1;
  return { ...camera, aspect };
}

async function findFreePlace(awayFromPlayer = 0): Promise<Place & { hasGround: boolean }> {
  const places = await placesOfObjects();
  const wish: Wish = { view: await currentView() };
  if (awayFromPlayer > 0) {
    const player = [...places].find(([id]) => partOf(id, ownEntry(state().allGameComponents, id) ?? [], null) === 'player');
    if (player) wish.awayFrom = { position: player[1].position, distance: awayFromPlayer };
  }
  const objects = [...places.values()];
  return { ...findPlace(objects, wish), hasGround: objects.some(isFloor) };
}

/** Select a new object, and turn the view to it if there was no place for it in the view. */
function showNew(entityId: string, { inView }: Place) {
  state().selectEntity(entityId, 'replace');
  if (!inView) getCommandDispatcher()?.('focus_camera', { entityId });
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
  await nextFrame();
  // Not the store's `updatePhysics`: it writes the values into the Inspector of
  // whatever is selected. The engine reports them for the right object. Only what the
  // part is about, so that a friction or bounce that someone chose stays.
  getCommandDispatcher()?.('update_physics', {
    entityId, bodyType, isSensor, lockRotationX: upright, lockRotationY: upright, lockRotationZ: upright,
  });
}

/**
 * Give objects that were made in the Inspector the physics without which nothing notices a
 * touch. What was set by hand stays, and so does a floor that someone made the goal.
 */
async function makeTouchable(entityIds: readonly string[], part: GamePart) {
  const places = await placesOf(entityIds);
  for (const [entityId, place] of places) {
    if (place.physicsEnabled || isFloor(place)) continue;
    if (place.hasPhysics) state().togglePhysics(entityId, true);
    else await givePhysics(entityId, part);
  }
}

/** A player falls through a floor without physics. One that was given physics by hand stays as it is. */
async function makeFloorsSolid() {
  for (const [entityId, place] of await placesOfObjects()) {
    if (isFloor(place) && !place.hasPhysics) await givePhysics(entityId, 'ground');
  }
}

/**
 * What someone changed by hand on a part that the object does not play any more, by object.
 * It comes back when the object plays that part again.
 */
const setAside = new Map<string, GameComponentData[]>();

/** Take a part away. @returns Whether settings made by hand were set aside. */
function takePart(entityId: string, part: GamePart, components: readonly GameComponentData[]): boolean {
  const kept: GameComponentData[] = [];
  for (const type of componentsToRemove(part, entityId, components)) {
    const component = components.find((candidate) => candidate.type === type);
    const changed = component !== undefined && wasChanged(component, part, entityId);
    if (changed && !definesPart(type)) continue;
    if (changed) kept.push(component);
    state().removeGameComponent(entityId, type);
  }
  const older = (setAside.get(entityId) ?? []).filter((old) => !kept.some(({ type }) => type === old.type));
  if (kept.length > 0) setAside.set(entityId, [...older, ...kept]);
  return kept.length > 0;
}

/** @returns What to tell the person besides the result, or an empty text. */
async function givePart(entityId: string, part: GamePart | null, position: [number, number, number]): Promise<string> {
  const components = ownEntry(state().allGameComponents, entityId) ?? [];
  const last = partOf(entityId, components, null);
  const remembered = last !== null && last !== part && takePart(entityId, last, components);

  if (part) {
    await givePhysics(entityId, part);
    if (part === 'player') await makeFloorsSolid();
    if (part === 'goal') applyLinks(rulesReplacedByGoal(state()));
    for (const component of componentsFor(part, entityId, position)) {
      const present = components.find(({ type }) => type === component.type);
      // What is there already may be someone's work. A rule about another object is no goal.
      if (present && (present.type !== 'winCondition' || isOwnGoal(entityId, present))) continue;
      const old = setAside.get(entityId)?.find(({ type }) => type === component.type);
      state().addGameComponent(entityId, old ?? component);
    }
  } else {
    state().togglePhysics(entityId, false);
  }
  applyLinks(missingLinks(state(), last === 'player' && part !== 'player' ? entityId : undefined));
  await nextFrame();
  return remembered && last ? ` Your settings come back if you choose ${GAME_PART_INFO[last].label} again.` : '';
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
  const place = await findFreePlace(part === 'enemy' ? ENEMY_DISTANCE : 0);
  const isFirstGround = part === 'ground' && !place.hasGround;
  const position: [number, number, number] = isFirstGround
    ? [0, FIRST_GROUND.height, 0]
    : [place.x, place.ground + info.height, place.z];
  const entityId = state().spawnEntity(info.shape, name, position);
  if (!entityId) return { ok: false, error: NOT_READY };
  if (!await waitUntil(() => Object.hasOwn(state().sceneGraph.nodes, entityId))) {
    return { ok: false, error: `${name} could not be added. Try again.` };
  }
  state().updateTransform(entityId, 'scale', isFirstGround ? FIRST_GROUND.scale : info.scale);
  if (info.rotation) state().updateTransform(entityId, 'rotation', info.rotation);
  state().updateMaterial(entityId, buildMaterialFromPartial({ baseColor: info.color }));
  await givePart(entityId, part, position);
  showNew(entityId, isFirstGround ? { ...place, inView: true } : place);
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
  const [x, y, z] = place.position;
  const note = await givePart(entityId, part, [x, y, z]);
  return {
    ok: true, entityId,
    message: `${part
      ? `${node.name} is now: ${GAME_PART_INFO[part].label}. ${GAME_PART_INFO[part].description}`
      : `${node.name} does nothing special now.`}${note}`,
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
    let place: Place | undefined;
    let position: [number, number, number] | undefined;
    if (height !== undefined && state().projectType !== '2d') {
      place = await findFreePlace();
      position = [place.x, place.ground + height, place.z];
    }
    const entityId = state().spawnEntity(type, undefined, position);
    if (!entityId) return { ok: false, error: NOT_READY };
    if (await waitUntil(() => Object.hasOwn(state().sceneGraph.nodes, entityId))) {
      showNew(entityId, place ?? { x: 0, z: 0, ground: 0, inView: true });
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

const componentsInScene = () => Object.keys(state().sceneGraph.nodes)
  .flatMap((id) => (ownEntry(state().allGameComponents, id) ?? []).map((component) => ({ id, component })));
const objectsWith = (is: (component: GameComponentData) => boolean) =>
  componentsInScene().filter(({ component }) => is(component)).map(({ id }) => id);
const goalTargets = () => componentsInScene().flatMap(({ component }) => (
  component.type === 'winCondition' && component.winCondition.conditionType === 'reachGoal' && component.winCondition.targetEntityId !== null
    ? [component.winCondition.targetEntityId] : []))
  .filter((id) => Object.hasOwn(state().sceneGraph.nodes, id));

/**
 * Do what is missing so that the game can be won: a player, and coins or a goal.
 * A running game is stopped first, because Stop would undo changes made while it runs.
 */
export function addWayToWin(): Promise<GamePartResult> {
  return inTurn(async () => {
    const wasRunning = state().engineMode !== 'edit';
    if (wasRunning) {
      state().stop();
      for (let waits = 0; waits < MAX_WAITS && state().engineMode !== 'edit'; waits += 1) await waitForEngineFrame();
      if (state().engineMode !== 'edit') return { ok: false, error: 'The game did not stop. Press Stop and try again.' };
      target = { ...target, engineMode: 'edit' };
      await nextFrame();
    }
    const error = whyNot();
    if (error) return { ok: false, error };
    const missing = missingWayToWin(state());
    if (!missing) return { ok: true, entityId: null, message: 'This game can be won already.' };

    for (const entityId of missing.brokenRules) state().removeGameComponent(entityId, 'winCondition');
    if (![...(await placesOfObjects()).values()].some(isFloor)) {
      const ground = await addNow('ground');
      if (!ground.ok) return ground;
    }
    let entityId: string | null = null;
    const added: string[] = [];
    if (missing.needsPlayer) {
      const candidate = namedPlayer();
      const result = candidate ? await setNow(candidate, 'player') : await addNow('player');
      if (!result.ok) return result;
      ({ entityId } = result);
      if (!candidate) added.push('a player');
    } else {
      await makeTouchable(objectsWith((component) => component.type === 'characterController'), 'player');
      await makeFloorsSolid();
    }
    if (missing.needsGoal) {
      const result = await addNow('goal');
      if (!result.ok) return result;
      ({ entityId } = result);
      added.push('a goal');
    }
    applyLinks(missingLinks(state()));
    await makeTouchable(objectsWith((component) => component.type === 'collectible'), 'coin');
    await makeTouchable(goalTargets(), 'goal');
    await nextFrame();
    const how = missing.needsGoal ? 'Reach the goal to win.' : 'Collect all coins to win.';
    return {
      ok: true, entityId,
      message: `${wasRunning ? 'The game was stopped. ' : ''}${added.length > 0 ? `Added ${added.join(' and ')}. ` : ''}${how} Press Play to try it.`,
    };
  });
}
