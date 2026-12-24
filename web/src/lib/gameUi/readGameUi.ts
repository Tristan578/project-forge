/**
 * Reads the game UI of a scene, which can come from anyone. The renderers assume that every
 * field has its declared type.
 *
 * A plain module, for the editor, the server and the player of published games. What it
 * leaves out, it reports to its caller.
 */
import { DEFAULT_WIDGET_STYLE, getWidgetDefaults } from './widgetDefaults';
import { normalizeConstraints } from './widgetRenderer';
import { nestsDeeperThan } from '@/lib/utils/nesting';
import type {
  GameUIData, UIScreen, UITheme, UIWidget, UIWidgetBase, WidgetType,
} from '@/stores/uiBuilderTypes';

export type ReportUnreadable = (message: string, detail: unknown) => void;

/**
 * How deeply the saved UI may nest. Real UIs stay under 20. Without a limit, a
 * stranger's scene could load and then overflow the stack on every later save.
 */
const MAX_DEPTH = 100;
/** Own keys that make an object throw when it is turned into text or merged. */
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'toString', 'valueOf']);

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown) => typeof value === 'string' || Number.isFinite(value);
const stringOrNull = (value: unknown) => (typeof value === 'string' ? value : null);
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

const SCREEN_DEFAULTS = {
  name: 'Screen',
  visible: false,
  showOnStart: false,
  transition: { type: 'none', durationMs: 300, easing: 'ease_out' },
  zIndex: 0,
  backgroundColor: 'transparent',
  blockInput: false,
} satisfies Omit<UIScreen, 'id' | 'widgets' | 'showOnKey' | 'sceneIds'>;

const THEME_DEFAULTS: UITheme = {
  primaryColor: '#3b82f6',
  secondaryColor: '#1f2937',
  backgroundColor: '#111827',
  textColor: '#ffffff',
  fontFamily: 'system-ui',
  fontSize: 16,
  borderRadius: 4,
};

/**
 * `value` with each field that has a default repaired: a missing field, or one of
 * another type, takes the default. Fields this file does not know are kept, so a
 * field added to the UI model later is not lost on load.
 */
function readFields<T extends object>(value: unknown, defaults: T): T {
  const raw = isObject(value) ? value : {};
  const read = Object.entries(defaults).map(([key, fallback]) => {
    const field = raw[key];
    if (isObject(fallback)) return [key, readFields(field, fallback)];
    const usable = typeof fallback === 'number' ? Number.isFinite(field) : typeof field === typeof fallback;
    return [key, usable ? field : fallback];
  });
  return { ...raw, ...Object.fromEntries(read) } as T;
}

/** CSS takes numbers and text alike, and the AI tools write both. */
function readStyle(value: unknown, defaults: Fields): Fields {
  const style = { ...defaults };
  for (const [key, field] of Object.entries(isObject(value) ? value : {})) {
    const usable = !Object.hasOwn(defaults, key) || (Array.isArray(defaults[key])
      ? Array.isArray(field) && field.length === 4 && field.every(Number.isFinite)
      : field === null || typeof field === 'boolean' || isText(field));
    if (usable) style[key] = field;
  }
  return style;
}

/** A transform the editor has only just added has a type and nothing else yet. */
function readBinding(value: Fields): Fields {
  const { direction, transform } = value;
  return {
    ...value,
    direction: typeof direction === 'string' ? direction : 'read',
    transform: isObject(transform) && typeof transform.type === 'string' ? transform : null,
  };
}

/**
 * The widget's settings as authored. A field that is missing stays missing, because
 * adding its default could change the game: a progress bar would start to follow
 * `health`. Any property can hold a binding instead of a value.
 */
function readConfig(value: unknown, defaults: Fields): Fields {
  if (!isObject(value)) return defaults;
  const config: Fields = {};
  for (const [key, field] of Object.entries(value)) {
    const fallback = Object.hasOwn(defaults, key) ? defaults[key] : undefined;
    if (isObject(field) && typeof field.stateKey === 'string') config[key] = readBinding(field);
    else if (key === 'cellTemplate') config[key] = readWidget(field);
    else if (key === 'action') config[key] = isObject(field) && typeof field.type === 'string' ? field : fallback;
    else if (fallback === undefined) config[key] = field;
    else if (key === 'trackedEntityIds' || key === 'trackedEntityTags') config[key] = strings(field);
    else if (Array.isArray(fallback)) config[key] = Array.isArray(field) ? field : fallback;
    else if (key === 'binding' || key === 'itemBinding') config[key] = null;
    // A binding that was removed is saved as null, so null must not become the default.
    else if (isObject(fallback)) config[key] = field === null || (isObject(field) && !('stateKey' in fallback)) ? field : fallback;
    else if (typeof fallback === 'boolean') config[key] = typeof field === 'boolean' ? field : fallback;
    else config[key] = isText(field) || (fallback === null && field === null) ? field : fallback;
  }
  return config;
}

function readWidget(value: unknown): UIWidget | null {
  if (!isObject(value) || typeof value.id !== 'string' || typeof value.type !== 'string') return null;
  const defaults = getWidgetDefaults(value.type as WidgetType);
  const base = readFields(value, {
    name: value.type,
    x: 50,
    y: 50,
    width: defaults.width,
    height: defaults.height,
    anchor: 'top_left',
    visible: true,
    interactable: true,
  } satisfies Omit<UIWidgetBase, 'id' | 'type' | 'style' | 'parentWidgetId' | 'children' | 'constraints'>);
  return {
    ...base,
    id: value.id,
    type: value.type,
    parentWidgetId: stringOrNull(value.parentWidgetId),
    children: strings(value.children),
    style: readStyle(value.style, { ...DEFAULT_WIDGET_STYLE, ...defaults.style }),
    config: readConfig(value.config, defaults.config),
    ...('constraints' in value ? { constraints: normalizeConstraints(value.constraints) } : {}),
  } as unknown as UIWidget;
}

const readStandsFor = (value: unknown) => (Array.isArray(value) ? value : []).filter(isObject)
  .filter(({ id, name }) => typeof id === 'string' && typeof name === 'string')
  .map(({ sceneId, id, name }) => ({ sceneId: stringOrNull(sceneId), id: id as string, name: name as string }));

function readScreen(value: unknown, report: ReportUnreadable): UIScreen | null {
  if (!isObject(value) || typeof value.id !== 'string') return null;
  return {
    ...readFields(value, SCREEN_DEFAULTS as Omit<UIScreen, 'id' | 'widgets' | 'showOnKey' | 'sceneIds'>),
    id: value.id,
    // Without the key, and before there was one, a screen shows in every scene.
    sceneIds: Array.isArray(value.sceneIds) ? strings(value.sceneIds) : null,
    showOnKey: stringOrNull(value.showOnKey),
    ...Object.fromEntries((['pausesGame', 'showOnWin', 'showOnNoHealth'] as const).filter((flag) => flag in value).map((flag) => [flag, value[flag] === true])),
    ...('standsFor' in value ? { standsFor: readStandsFor(value.standsFor) } : {}),
    widgets: readList(Array.isArray(value.widgets) ? value.widgets : [], readWidget, report),
  };
}

/** Read each item, leaving out and reporting the ones that cannot be used. */
function readList<T>(items: unknown[], read: (item: unknown) => T | null, report: ReportUnreadable): T[] {
  const kept = items.map(read).filter((item) => item !== null);
  if (kept.length < items.length) {
    report(
      'Some menus or HUDs in this file could not be read and were left out. Saving removes them for good.',
      { leftOut: items.length - kept.length },
    );
  }
  return kept;
}

/** Everything finds a screen by its id, so a second one with the same id could never be used. */
function oneForEachId(screens: UIScreen[], report: ReportUnreadable): UIScreen[] {
  const byId = new Map([...screens].reverse().map((screen) => [screen.id, screen]));
  if (byId.size === screens.length) return screens;
  report(
    'Some menus or HUDs in this file have the same id. The first of each was kept. Saving removes the others for good.',
    { leftOut: screens.length - byId.size },
  );
  return screens.filter((screen) => byId.get(screen.id) === screen);
}

/**
 * @param raw What the scene has under `gameUi`: JSON text, or anything else for none.
 * @param select Which screens to read at all, as they are in the text. By default all.
 * @returns The UI, safe to draw and to save again, or `null` when there is none. Never throws.
 */
export function readGameUi(raw: unknown, report: ReportUnreadable, select?: (screens: unknown[]) => unknown[]): GameUIData | null {
  if (typeof raw !== 'string') return null;
  try {
    const unread: unknown = JSON.parse(raw);
    if (nestsDeeperThan(unread, MAX_DEPTH)) throw new Error('It is nested too deeply.');
    const text = select && isObject(unread) && Array.isArray(unread.screens) ? JSON.stringify({ screens: select(unread.screens) }) : raw;
    const data: unknown = JSON.parse(text, (key, value: unknown) => (UNSAFE_KEYS.has(key) ? undefined : value));
    if (!isObject(data) || !Array.isArray(data.screens)) throw new Error('It has no list of screens.');
    return {
      version: 1,
      screens: oneForEachId(readList(data.screens, (screen) => readScreen(screen, report), report), report),
      globalTheme: isObject(data.globalTheme) ? readFields(data.globalTheme, THEME_DEFAULTS) : null,
    };
  } catch (error) {
    report('The menus and HUDs in this file could not be read and were left out. Saving removes them for good.', error);
    return null;
  }
}
