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

/** The scene-file key of the creator's own choices. The engine drops it, so the editor puts it back into each save. */
export const TOUCH_CONTROLS_KEY = 'touchControls';

/** How a creator wants the controls on a phone. */
export interface MobileTouchConfig {
  enabled: boolean;
  /** The side of the stick. The buttons are on the other one. */
  stick: 'left' | 'right' | 'none';
  /** The names of the actions that have a button, from the corner on. `null` for those that the game uses. */
  buttons: string[] | null;
  /** Of a button, in pixels. The stick is twice as large. */
  size: number;
  opacity: number;
  /** Lower the quality of an exported game on a phone. */
  autoReduceQuality: boolean;
}
export const DEFAULT_TOUCH_CONFIG: MobileTouchConfig = { enabled: true, stick: 'left', buttons: null, size: 64, opacity: 1, autoReduceQuality: true };
/** Below 44 pixels a thumb misses a button. */
export const TOUCH_SIZE_LIMITS = { min: 44, max: 96 };
export const MIN_TOUCH_OPACITY = 0.3;

/** `value` is a browser's `event.code`, or `Left`, `Right` or `Middle` (`InputSource` in engine/src/core/input.rs). */
export interface TouchKey { type: 'Key' | 'MouseButton'; value: string }
export type StickDirection = 'up' | 'down' | 'left' | 'right';

export interface TouchLayout {
  /** What each direction of the stick holds down. `null` when the game needs no directions. */
  stick: Record<StickDirection, TouchKey[]> | null;
  buttons: { label: string; key: TouchKey }[];
  look: Pick<MobileTouchConfig, 'stick' | 'size' | 'opacity'>;
}

const STICK_CODES: Record<StickDirection, readonly string[]> = {
  up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
};
const MOUSE_BUTTONS = ['Left', 'Right', 'Middle'];
/** What `system_character_controller` reads in engine/src/core/game_components.rs. */
const CHARACTER_ACTIONS = ['jump', 'move_horizontal', 'move_right', 'move_left', 'move_vertical', 'move_forward', 'move_backward'];
/** More do not fit beside the stick. The first ones count. */
export const MAX_BUTTONS = 8;
const MAX_NAME = 64;

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

const between = (value: unknown, min: number, max: number, instead: number) =>
  (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : instead);

/** @returns What a scene from anywhere says about the controls, with the default for the rest. */
export function readTouchConfig(scene: unknown): MobileTouchConfig {
  const given = isRecord(scene) ? scene[TOUCH_CONTROLS_KEY] : null;
  if (!isRecord(given)) return DEFAULT_TOUCH_CONFIG;
  const { enabled, stick, buttons, size, opacity, autoReduceQuality } = given;
  return {
    enabled: enabled !== false,
    stick: stick === 'right' || stick === 'none' ? stick : 'left',
    buttons: Array.isArray(buttons)
      ? [...new Set(buttons.filter((name): name is string => typeof name === 'string' && name !== '' && name.length <= MAX_NAME))].slice(0, MAX_BUTTONS) : null,
    size: between(size, TOUCH_SIZE_LIMITS.min, TOUCH_SIZE_LIMITS.max, DEFAULT_TOUCH_CONFIG.size),
    opacity: between(opacity, MIN_TOUCH_OPACITY, 1, DEFAULT_TOUCH_CONFIG.opacity),
    autoReduceQuality: autoReduceQuality !== false,
  };
}

/** Add the choices to a scene from the engine, which has none. A scene with the defaults stays as it is, like the scenes from before. */
export function withTouchConfig<T extends object>(scene: T, config: MobileTouchConfig | undefined): T {
  const isDefault = !config || JSON.stringify(readTouchConfig({ [TOUCH_CONTROLS_KEY]: config })) === JSON.stringify(DEFAULT_TOUCH_CONFIG);
  return isDefault ? scene : { ...scene, [TOUCH_CONTROLS_KEY]: config };
}

/** The same for its text. What cannot be read stays as it is. */
export function foldTouchConfigIntoSceneJson(json: string, config: MobileTouchConfig | undefined): string {
  try {
    const scene: unknown = JSON.parse(json);
    if (!isRecord(scene)) return json;
    const folded = withTouchConfig(scene, config);
    return folded === scene ? json : JSON.stringify(folded);
  } catch {
    return json;
  }
}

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

const isDirection = ({ value }: TouchKey) => Object.values(STICK_CODES).some((codes) => codes.includes(value));
/** An action with a key beside W, A, S, D and the arrows is more than walking: a jump with Space and W. */
const ownKey = (keys: TouchKey[]) => keys.find((key) => key.type === 'Key' && !isDirection(key)) ?? keys.find(({ type }) => type === 'MouseButton');

/**
 * @param scene A stranger's scene.
 * @returns `null` for a game that reads no action, or whose creator has turned the controls off.
 */
export function readTouchLayout(scene: unknown): TouchLayout | null {
  const { enabled, buttons: chosen, ...look } = readTouchConfig(scene);
  if (!enabled) return null;
  const bindings = isRecord(scene) ? scene.inputBindings : null;
  const actions = isRecord(bindings) && isRecord(bindings.actions) ? bindings.actions : {};
  const used = actionsInUse(scene, actions);
  const sides = (names: string[]) => names.filter((name) => Object.hasOwn(actions, name)).flatMap((name) => sidesOf(name, actions[name]));

  const buttons: TouchLayout['buttons'] = [];
  for (const { label, keys } of sides(chosen ?? used)) {
    // A creator can choose a button for a direction, too.
    const key = ownKey(keys) ?? (chosen ? keys[0] : undefined);
    if (key && !buttons.some((button) => button.key.value === key.value)) buttons.push({ label, key });
  }
  const stick: Record<StickDirection, TouchKey[]> = { up: [], down: [], left: [], right: [] };
  for (const { keys } of look.stick === 'none' ? [] : sides(used)) {
    if (ownKey(keys)) continue;
    for (const direction of Object.keys(stick) as StickDirection[]) {
      const held = keys.find(({ value }) => STICK_CODES[direction].includes(value));
      if (held && !stick[direction].some(({ value }) => value === held.value)) stick[direction].push(held);
    }
  }
  const hasStick = Object.values(stick).some((keys) => keys.length > 0);
  if (!hasStick && buttons.length === 0) return null;
  return { stick: hasStick ? stick : null, buttons: buttons.slice(0, MAX_BUTTONS), look: { stick: look.stick, size: look.size, opacity: look.opacity } };
}
