/**
 * Reads what the script worker posts.
 *
 * The worker is where strangers' scripts run, and a script that escapes its sandbox can post
 * anything. So the main thread takes a message as unknown data: every field is checked here
 * before anything uses it, and what does not fit is dropped or replaced. Some parts stay
 * `unknown`: each command, the values of `forge.state` and of a dialogue variable, and the
 * arguments of an async request.
 */

import { MAX_CARRIED_STATE } from './scriptLimits';
import { NAMED_TOGETHER } from './slowScripts';
import type {
  GameCameraMode, HudElement, SceneTransitionConfig, ScriptLogEntry,
} from '@/stores/slices/types';

type Fields = Record<string, unknown>;

export type WorkerMessage =
  | { type: 'commands'; commands: unknown[] }
  | { type: 'log'; entityId: string; level: ScriptLogEntry['level']; message: string }
  | { type: 'error'; entityId: string; line: number; message: string }
  | { type: 'script_timeout'; entityId: string; hookName: string; message: string }
  /** `others` are the next slowest, when the scripts are slow only together. */
  | { type: 'script_slow'; entityId: string; others: string[]; message: string }
  | { type: 'ui'; elements: HudElement[] }
  /** `count` numbers what scripts ask of the screens, so that they know what has been done. */
  | { type: 'ui_screen'; action: string; target: string; count: number }
  | { type: 'ui_widget'; action: string; screen: string; widget: string; text?: string; visible?: boolean; style?: Fields; count: number }
  /** Pairs of a name in `forge.state` and its value, and the last number that the scripts have taken. */
  | { type: 'ui_state'; changed: unknown[]; seen: number }
  | { type: 'camera_set_mode'; mode: GameCameraMode }
  | { type: 'camera_set_target'; entityId: string | null }
  | { type: 'camera_shake'; intensity: number; duration: number }
  | { type: 'camera_set_property'; property: string; value: number }
  | { type: 'scene_load'; sceneName: string; transition: Partial<SceneTransitionConfig>; /** `forge.state` as JSON, for the scripts of the next scene. */ state: string }
  | { type: 'dialogue_start'; treeId: string }
  | { type: 'dialogue_set_variable'; treeId: string; key: string; value: unknown; count: number }
  | { type: 'game_set_score'; score: number }
  | { type: 'async_request'; requestId: string; channel: string; method: string; args: Fields }
  | { type: 'scene_restart' }
  | { type: 'dialogue_end' }
  | { type: 'dialogue_advance' }
  | { type: 'dialogue_skip' }
  | { type: 'game_win' }
  | { type: 'init_done' }
  | { type: 'tick_done' };

const MAX_TEXT = 10_000;
const MAX_HUD_ELEMENTS = 1000;
const MAX_STATE_CHANGES = 1000;

const CAMERA_MODES: readonly GameCameraMode[] = [
  'thirdPersonFollow', 'firstPerson', 'sideScroller', 'topDown', 'fixed', 'orbital',
];
/** Fields of a camera that are not plain numbers, and have messages of their own or none. */
const CAMERA_NOT_NUMBERS: ReadonlySet<string> = new Set(['mode', 'targetEntity', 'engineParams']);

export const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isString = (value: unknown): value is string => typeof value === 'string';

/** Text to show. Scripts often pass a number; an object can throw when it is turned into text. */
const readText = (value: unknown): string =>
  (isString(value) ? value.slice(0, MAX_TEXT) : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '');
const readNumber = (value: unknown, fallback: number): number => {
  const number = isString(value) && value.trim() !== '' ? Number(value) : value;
  return isNumber(number) ? number : fallback;
};
/** '*' is every script's console, where the author sees it whichever object is selected. */
const readEntityId = (value: unknown): string => (isString(value) && value !== '' ? value : '*');
const oneOf = <T extends string>(value: unknown, values: readonly T[]): T | undefined => values.find((item) => item === value);

function readHudElement(value: unknown): HudElement | null {
  if (!isRecord(value) || !isString(value.id)) return null;
  return {
    id: value.id,
    text: readText(value.text),
    x: readNumber(value.x, 0),
    y: readNumber(value.y, 0),
    fontSize: readNumber(value.fontSize, 24),
    color: isString(value.color) ? value.color : 'white',
    visible: value.visible === true,
  };
}

/** The renderer writes each value into CSS, and takes the padding for a list of four. */
function readStyle(style: Fields): Fields {
  return Object.fromEntries(Object.entries(style).filter(([key, value]) => (key === 'padding'
    ? Array.isArray(value) && value.length === 4 && [0, 1, 2, 3].every((side) => isNumber(value[side]))
    : value === null || isString(value) || isNumber(value) || typeof value === 'boolean')));
}

function readTransition(value: unknown): Partial<SceneTransitionConfig> {
  if (!isRecord(value)) return {};
  const type = oneOf(value.type, ['fade', 'wipe', 'instant']);
  const direction = oneOf(value.direction, ['left', 'right', 'up', 'down']);
  const easing = oneOf(value.easing, ['linear', 'ease-in', 'ease-out', 'ease-in-out']);
  return {
    ...(type ? { type } : {}),
    ...(direction ? { direction } : {}),
    ...(easing ? { easing } : {}),
    ...(isString(value.color) ? { color: value.color } : {}),
    ...(isNumber(value.duration) && value.duration >= 0 ? { duration: value.duration } : {}),
  };
}

/**
 * @param data What arrived from the worker.
 * @returns The message, safe to use, or `null` when it is not one.
 */
export function readWorkerMessage(data: unknown): WorkerMessage | null {
  if (!isRecord(data)) return null;
  switch (data.type) {
    case 'commands':
      return Array.isArray(data.commands) ? { type: data.type, commands: data.commands } : null;
    case 'log':
      return {
        type: data.type, entityId: readEntityId(data.entityId),
        level: oneOf(data.level, ['info', 'warn', 'error']) ?? 'info', message: readText(data.message),
      };
    case 'error':
      return { type: data.type, entityId: readEntityId(data.entityId), line: readNumber(data.line, 0), message: readText(data.message) };
    case 'script_timeout':
      return { type: data.type, entityId: readEntityId(data.entityId), hookName: readText(data.hookName), message: readText(data.message) };
    case 'script_slow':
      return { type: data.type, entityId: readEntityId(data.entityId), others: Array.isArray(data.others) ? data.others.slice(0, NAMED_TOGETHER - 1).map(readEntityId) : [], message: readText(data.message) };
    case 'ui': {
      const elements = Array.isArray(data.elements) ? data.elements.slice(0, MAX_HUD_ELEMENTS) : [];
      return { type: data.type, elements: elements.map(readHudElement).filter((element) => element !== null) };
    }
    case 'ui_screen':
      // Hiding all screens names none.
      return isString(data.action) ? { type: data.type, action: data.action, target: isString(data.target) ? data.target : '', count: readNumber(data.count, 0) } : null;
    case 'ui_widget':
      if (!isString(data.action) || !isString(data.screen) || !isString(data.widget)) return null;
      return {
        type: data.type, action: data.action, screen: data.screen, widget: data.widget,
        ...(data.text !== undefined ? { text: readText(data.text) } : {}),
        ...(data.visible !== undefined ? { visible: Boolean(data.visible) } : {}),
        ...(isRecord(data.style) ? { style: readStyle(data.style) } : {}),
        count: readNumber(data.count, 0),
      };
    case 'ui_state':
      return Array.isArray(data.changed)
        ? { type: data.type, changed: data.changed.slice(0, MAX_STATE_CHANGES), seen: readNumber(data.seen, 0) } : null;
    case 'camera_set_mode': {
      const mode = oneOf(data.mode, CAMERA_MODES);
      return mode ? { type: data.type, mode } : null;
    }
    case 'camera_set_target':
      return { type: data.type, entityId: isString(data.entityId) ? data.entityId : null };
    case 'camera_shake':
      return isNumber(data.intensity) && isNumber(data.duration)
        ? { type: data.type, intensity: data.intensity, duration: data.duration } : null;
    case 'camera_set_property':
      return isString(data.property) && !CAMERA_NOT_NUMBERS.has(data.property) && isNumber(data.value)
        ? { type: data.type, property: data.property, value: data.value } : null;
    case 'scene_load':
      return isString(data.sceneName) ? {
        type: data.type, sceneName: data.sceneName.slice(0, MAX_TEXT), transition: readTransition(data.transition),
        state: isString(data.state) && data.state.length <= MAX_CARRIED_STATE ? data.state : '{}',
      } : null;
    case 'dialogue_start':
      return isString(data.treeId) ? { type: data.type, treeId: data.treeId } : null;
    case 'dialogue_set_variable':
      return isString(data.treeId) && isString(data.key)
        ? { type: data.type, treeId: data.treeId, key: data.key, value: data.value, count: readNumber(data.count, 0) } : null;
    case 'game_set_score':
      return { type: data.type, score: isNumber(data.score) ? data.score : 0 };
    case 'async_request':
      return isString(data.requestId) && isString(data.channel) && isString(data.method)
        ? { type: data.type, requestId: data.requestId, channel: data.channel, method: data.method, args: isRecord(data.args) ? data.args : {} }
        : null;
    case 'scene_restart':
    case 'dialogue_end':
    case 'dialogue_advance':
    case 'dialogue_skip':
    case 'game_win':
    case 'init_done':
    case 'tick_done':
      return { type: data.type };
    default:
      return null;
  }
}
