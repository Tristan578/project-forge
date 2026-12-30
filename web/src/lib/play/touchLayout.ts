/**
 * Which on-screen controls a game needs on a phone, worked out from its scene (#10632).
 *
 * A control holds down a key that the author bound to an action. So scripts, and the
 * engine's own Character Controller, get it as they get the key.
 *
 * It must import nothing of the editor, because the player bundles it.
 */
import { readPlayDataFromSceneData } from '@/lib/scenes/scenePlayData';
import { readSceneScripts } from '@/lib/scripting/sceneScripts';

/** The scene-file key of the creator's own choices. The engine drops it. */
export const TOUCH_CONTROLS_KEY = 'touchControls';

/** `value` is a browser's `event.code`, or `Left`, `Right` or `Middle` (`InputSource` in engine/src/core/input.rs). */
export interface TouchKey { type: 'Key' | 'MouseButton'; value: string }
export type StickDirection = 'up' | 'down' | 'left' | 'right';

export interface TouchLayout {
  /** What each direction of the stick holds down. `null` when the game needs no directions. */
  stick: Record<StickDirection, TouchKey[]> | null;
  buttons: { label: string; key: TouchKey }[];
}

const STICK_CODES: Record<StickDirection, readonly string[]> = {
  up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
};
const MOUSE_BUTTONS = ['Left', 'Right', 'Middle'];
/** What `system_character_controller` reads in engine/src/core/game_components.rs. */
const CHARACTER_ACTIONS = ['jump', 'move_horizontal', 'move_right', 'move_left', 'move_vertical', 'move_forward', 'move_backward'];
/** More do not fit beside the stick. The first ones that a game asks for count. */
const MAX_BUTTONS = 8;
const MAX_NAME = 64;

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

function readKeys(value: unknown): TouchKey[] {
  return (Array.isArray(value) ? value.slice(0, 20) : []).filter((source): source is TouchKey => isRecord(source) && typeof source.value === 'string'
    && (source.type === 'Key' ? /^\w{1,32}$/.test(source.value) : source.type === 'MouseButton' && MOUSE_BUTTONS.includes(source.value)));
}

/** An action, or each side of one that is an axis, with the keys that do it. */
function sidesOf(name: string, action: unknown): { label: string; keys: TouchKey[] }[] {
  if (!isRecord(action)) return [];
  const words = name.replace(/[_\W]+/g, ' ').trim();
  const label = words.charAt(0).toUpperCase() + words.slice(1);
  const { actionType } = action;
  if (!isRecord(actionType) || actionType.type !== 'Axis') return [{ label, keys: readKeys(action.sources) }];
  return [{ label: `${label} +`, keys: readKeys(actionType.positive) }, { label: `${label} −`, keys: readKeys(actionType.negative) }];
}

/** The names of actions that the game reads, in a fixed order: first those of a character, then those of the scripts. */
function actionsInUse(scene: unknown, actions: Fields): string[] {
  const named = new Set<string>();
  for (const component of Object.values(readPlayDataFromSceneData(scene).allGameComponents).flat()) {
    if (component.type === 'characterController') for (const name of CHARACTER_ACTIONS) named.add(name);
    if (component.type === 'dialogueTrigger' && component.dialogueTrigger.requireInteract) {
      const { interactKey } = component.dialogueTrigger;
      // As `interaction_action` in game_components.rs.
      named.add(/^e$/i.test(interactKey) && !Object.hasOwn(actions, interactKey) ? 'interact' : interactKey);
    }
  }
  for (const { source } of readSceneScripts(scene).scripts) {
    if (!/\binput\b/.test(source)) continue;
    for (const [, , text] of source.matchAll(/(['"`])([^'"`\n\\]{1,64})\1/g)) named.add(text);
  }
  return [...named].filter((name) => name.length <= MAX_NAME && Object.hasOwn(actions, name));
}

/**
 * @param scene A stranger's scene.
 * @returns `null` for a game that reads no action, or whose creator has turned the controls off.
 */
export function readTouchLayout(scene: unknown): TouchLayout | null {
  const chosen = isRecord(scene) ? scene[TOUCH_CONTROLS_KEY] : null;
  if (isRecord(chosen) && chosen.enabled === false) return null;
  const bindings = isRecord(scene) ? scene.inputBindings : null;
  const actions = isRecord(bindings) && isRecord(bindings.actions) ? bindings.actions : {};
  const stick: TouchLayout['stick'] = { up: [], down: [], left: [], right: [] };
  const buttons: TouchLayout['buttons'] = [];
  for (const { label, keys } of actionsInUse(scene, actions).flatMap((name) => sidesOf(name, actions[name]))) {
    if (keys.length === 0) continue;
    const isDirection = ({ value }: TouchKey) => Object.values(STICK_CODES).some((codes) => codes.includes(value));
    // One that also has a key beside W, A, S, D and the arrows is more than walking: a jump with Space and W.
    const key = keys.find((each) => each.type === 'Key' && !isDirection(each)) ?? keys.find(({ type }) => type === 'MouseButton');
    if (key) {
      if (!buttons.some((button) => button.key.value === key.value)) buttons.push({ label, key });
      continue;
    }
    for (const direction of Object.keys(stick) as StickDirection[]) {
      const held = keys.find(({ value }) => STICK_CODES[direction].includes(value));
      if (held && !stick[direction].some(({ value }) => value === held.value)) stick[direction].push(held);
    }
  }
  const hasStick = Object.values(stick).some((keys) => keys.length > 0);
  if (!hasStick && buttons.length === 0) return null;
  return { stick: hasStick ? stick : null, buttons: buttons.slice(0, MAX_BUTTONS) };
}
