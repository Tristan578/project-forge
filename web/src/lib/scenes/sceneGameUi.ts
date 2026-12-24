/**
 * Saving the game UI: the screens and theme made in the UI builder (#10557). They belong to
 * the project, and every scene file carries all of them (#10571, `projectSet.ts`).
 *
 * The UI lives in `uiBuilderStore`, not in the engine. The scene file reserves
 * `gameUi` for it (`SceneFile::game_ui` in `engine/src/core/scene_file.rs`), as a
 * JSON STRING: the engine refuses a scene that puts an object there. The engine
 * reads the key, drops it, and always exports `null`, so the editor adds the UI to
 * every export and takes it back out on every load.
 *
 * `null`, or no key, is a scene without game UI, which is also what every scene
 * saved before this says.
 *
 * Reads treat the scene as untrusted: a `.forge` file or a remixed project can come
 * from anyone, and the renderers assume that every field has its declared type.
 */

import { DEFAULT_WIDGET_STYLE, getWidgetDefaults } from '@/lib/gameUi/widgetDefaults';
import { normalizeConstraints } from '@/lib/gameUi/widgetRenderer';
import { nestsDeeperThan } from '@/lib/utils/nesting';
import type {
  GameUIData, UIScreen, UITheme, UIWidget, UIWidgetBase, WidgetType,
} from '@/stores/uiBuilderTypes';
import { GAME_UI_SCENE_KEY } from './sceneSetKeys';
import { showSceneMessage, withdrawSceneMessage } from './sceneMessages';

export { GAME_UI_SCENE_KEY };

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

function readScreen(value: unknown): UIScreen | null {
  if (!isObject(value) || typeof value.id !== 'string') return null;
  return {
    ...readFields(value, SCREEN_DEFAULTS as Omit<UIScreen, 'id' | 'widgets' | 'showOnKey' | 'sceneIds'>),
    id: value.id,
    // Without the key, and before there was one, a screen shows in every scene.
    sceneIds: Array.isArray(value.sceneIds) ? strings(value.sceneIds) : null,
    showOnKey: stringOrNull(value.showOnKey),
    ...('pausesGame' in value ? { pausesGame: value.pausesGame === true } : {}),
    ...('standsFor' in value ? { standsFor: readStandsFor(value.standsFor) } : {}),
    widgets: readList(Array.isArray(value.widgets) ? value.widgets : [], readWidget),
  };
}

function reportUnreadable(message: string, detail: unknown): void {
  console.warn('[Scenes]', message, detail);
  showSceneMessage('game-ui-unreadable', message);
}

/** Read each item, leaving out and reporting the ones that cannot be used. */
function readList<T>(items: unknown[], read: (item: unknown) => T | null): T[] {
  const kept = items.map(read).filter((item) => item !== null);
  if (kept.length < items.length) {
    reportUnreadable(
      'Some menus or HUDs in this file could not be read and were left out. Saving removes them for good.',
      { leftOut: items.length - kept.length },
    );
  }
  return kept;
}

/** Everything finds a screen by its id, so a second one with the same id could never be used. */
function oneForEachId(screens: UIScreen[]): UIScreen[] {
  const byId = new Map([...screens].reverse().map((screen) => [screen.id, screen]));
  if (byId.size === screens.length) return screens;
  reportUnreadable(
    'Some menus or HUDs in this file have the same id. The first of each was kept. Saving removes the others for good.',
    { leftOut: screens.length - byId.size },
  );
  return screens.filter((screen) => byId.get(screen.id) === screen);
}

/**
 * Read the game UI from parsed, untrusted scene data. Never throws.
 * @param sceneData A parsed scene file or a project's `sceneData`.
 * @returns The UI, safe to draw and to save again, or `null` when the scene has none.
 */
export function readGameUiFromSceneData(sceneData: unknown): GameUIData | null {
  // A message about the scene that was open before no longer applies.
  withdrawSceneMessage('game-ui-unreadable');
  const raw = isObject(sceneData) ? sceneData[GAME_UI_SCENE_KEY] : null;
  if (typeof raw !== 'string') return null;
  try {
    if (nestsDeeperThan(JSON.parse(raw), MAX_DEPTH)) throw new Error('It is nested too deeply.');
    const data: unknown = JSON.parse(raw, (key, value: unknown) => (UNSAFE_KEYS.has(key) ? undefined : value));
    if (!isObject(data) || !Array.isArray(data.screens)) throw new Error('It has no list of screens.');
    return {
      version: 1,
      screens: oneForEachId(readList(data.screens, readScreen)),
      globalTheme: isObject(data.globalTheme) ? readFields(data.globalTheme, THEME_DEFAULTS) : null,
    };
  } catch (error) {
    reportUnreadable(
      'The menus and HUDs in this file could not be read and were left out. Saving removes them for good.',
      error,
    );
    return null;
  }
}

/**
 * Copy of a scene with its game UI set. Without any, the scene comes back as it is.
 * @param scene Scene file data as the engine exported it, so without a UI; not mutated.
 * @param ui What `uiBuilderStore.serialize()` returns.
 */
export function withGameUi<T extends object>(scene: T, ui: GameUIData): T & { gameUi?: string | null } {
  if (ui.screens.length === 0 && ui.globalTheme === null) return scene;
  return { ...scene, [GAME_UI_SCENE_KEY]: JSON.stringify(ui) };
}

/**
 * Add the live game UI to a scene the engine exported. A scene without game UI
 * comes back unchanged. So does JSON that cannot be parsed: a save must not be
 * blocked here, but one that goes ahead without the UI is reported.
 */
export function foldGameUiIntoSceneJson(json: string, ui: GameUIData): string {
  if (ui.screens.length === 0 && ui.globalTheme === null) return json;
  try {
    const scene: unknown = JSON.parse(json);
    if (!isObject(scene)) throw new Error('The scene is not an object.');
    const folded = JSON.stringify(withGameUi(scene, ui));
    withdrawSceneMessage('game-ui-not-saved');
    return folded;
  } catch (error) {
    console.error('[Scenes] The game UI could not be added to the saved scene:', error);
    showSceneMessage(
      'game-ui-not-saved',
      'Your menus and HUDs could not be saved. Keep this tab open, and remove your latest UI changes before you save again.',
    );
    return json;
  }
}
