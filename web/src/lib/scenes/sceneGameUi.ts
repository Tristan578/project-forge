/**
 * Saving a scene's game UI: the screens and theme made in the UI builder (#10557).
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

import { DEFAULT_WIDGET_STYLE, getWidgetDefaults } from '@/components/editor/ui-builder/widgetDefaults';
import { normalizeConstraints } from '@/components/editor/ui-builder/widgetRenderer';
import type { GameUIData, UIScreen, UITheme, UIWidget, WidgetType } from '@/stores/uiBuilderTypes';

/** The top-level scene-file key the UI is stored under. */
export const GAME_UI_SCENE_KEY = 'gameUi';

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const stringOrNull = (value: unknown) => (typeof value === 'string' ? value : null);
const strings = (value: unknown) =>
  (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);

const WIDGET_TYPES: ReadonlySet<unknown> = new Set<WidgetType>([
  'text', 'image', 'button', 'progress_bar', 'panel', 'grid', 'scroll_view', 'slider', 'toggle', 'minimap',
]);

const SCREEN_DEFAULTS = {
  name: 'Screen',
  visible: false,
  showOnStart: false,
  transition: { type: 'none', durationMs: 300, easing: 'ease_out' },
  zIndex: 0,
  backgroundColor: 'transparent',
  blockInput: false,
};

const THEME_DEFAULTS: UITheme = {
  primaryColor: '#3b82f6',
  secondaryColor: '#1f2937',
  backgroundColor: '#111827',
  textColor: '#ffffff',
  fontFamily: 'system-ui',
  fontSize: 16,
  borderRadius: 4,
};

/** A binding that was removed is saved as `null`, so `null` must not become the default. */
const readBinding = (value: unknown, fallback: unknown) =>
  (value === null || (isObject(value) && typeof value.stateKey === 'string') ? value : fallback);
const readObject = (value: unknown, fallback: unknown) => (isObject(value) ? value : fallback);

/** Fields whose type cannot be told from their default value. */
const FIELD_READERS: Record<string, (value: unknown, fallback: unknown) => unknown> = {
  backgroundColor: (value, fallback) => (fallback === null ? stringOrNull(value) : sameType(value, fallback)),
  textShadow: stringOrNull,
  assetId: stringOrNull,
  src: stringOrNull,
  binding: readBinding,
  valueBinding: readBinding,
  itemBinding: readBinding,
  cellTemplate: (value) => readWidget(value),
  hoverStyle: readObject,
  activeStyle: readObject,
  action: (value, fallback) => (isObject(value) && typeof value.type === 'string' ? value : fallback),
  trackedEntityIds: strings,
  trackedEntityTags: strings,
};

/** `value` if it has the same type as `fallback`, otherwise `fallback`. */
function sameType(value: unknown, fallback: unknown): unknown {
  if (Array.isArray(fallback)) {
    return Array.isArray(value) && value.length === fallback.length
      ? fallback.map((item, index) => sameType(value[index], item))
      : fallback;
  }
  if (isObject(fallback)) return readFields(value, fallback);
  // JSON has no NaN or Infinity, but it does have 1e999.
  if (typeof fallback === 'number') return Number.isFinite(value) ? value : fallback;
  return typeof value === typeof fallback ? value : fallback;
}

/** Every field of `defaults`, taken from `value` where it is usable. */
function readFields<T extends object>(value: unknown, defaults: T): T {
  const raw = isObject(value) ? value : {};
  const read = Object.entries(defaults).map(([key, fallback]) => [
    key,
    key in raw ? (Object.hasOwn(FIELD_READERS, key) ? FIELD_READERS[key] : sameType)(raw[key], fallback) : fallback,
  ]);
  return Object.fromEntries(read) as T;
}

function readWidget(value: unknown): UIWidget | null {
  if (!isObject(value) || typeof value.id !== 'string' || !WIDGET_TYPES.has(value.type)) return null;
  const type = value.type as WidgetType;
  const defaults = getWidgetDefaults(type);
  const widget = {
    id: value.id,
    type,
    ...readFields(value, {
      name: type,
      x: 50,
      y: 50,
      width: defaults.width,
      height: defaults.height,
      anchor: 'top_left',
      visible: true,
      interactable: true,
    }),
    parentWidgetId: stringOrNull(value.parentWidgetId),
    children: strings(value.children),
    style: readFields(value.style, { ...DEFAULT_WIDGET_STYLE, ...defaults.style }),
    // A binding can be set on any property, so fields without a default are kept.
    config: { ...(isObject(value.config) ? value.config : {}), ...readFields(value.config, defaults.config) },
    ...('constraints' in value ? { constraints: normalizeConstraints(value.constraints) } : {}),
  };
  return widget as unknown as UIWidget;
}

function readScreen(value: unknown): UIScreen | null {
  if (!isObject(value) || typeof value.id !== 'string') return null;
  const widgets = Array.isArray(value.widgets) ? value.widgets : [];
  const screen = {
    id: value.id,
    ...readFields(value, SCREEN_DEFAULTS),
    showOnKey: stringOrNull(value.showOnKey),
    widgets: readList(widgets, readWidget, 'widgets'),
  };
  return screen as unknown as UIScreen;
}

/** Read each item, leaving out and reporting the ones that cannot be used. */
function readList<T>(items: unknown[], read: (item: unknown) => T | null, what: string): T[] {
  const kept = items.map(read).filter((item) => item !== null);
  if (kept.length < items.length) {
    console.warn(`[Scenes] Left out ${items.length - kept.length} unreadable game UI ${what}.`);
  }
  return kept;
}

/**
 * Read the game UI from parsed, untrusted scene data. Never throws.
 * @param sceneData A parsed scene file or a project's `sceneData`.
 * @returns The UI with every field usable, or `null` when the scene has none.
 */
export function readGameUiFromSceneData(sceneData: unknown): GameUIData | null {
  const raw = isObject(sceneData) ? sceneData[GAME_UI_SCENE_KEY] : null;
  if (typeof raw !== 'string') return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (!isObject(data) || !Array.isArray(data.screens)) throw new Error('It has no list of screens.');
    return {
      version: 1,
      screens: readList(data.screens, readScreen, 'screens'),
      globalTheme: isObject(data.globalTheme) ? readFields(data.globalTheme, THEME_DEFAULTS) : null,
    };
  } catch (error) {
    console.warn('[Scenes] The game UI of this scene could not be read, so it opens without one:', error);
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
 * comes back unchanged, and so does JSON that cannot be parsed: a save must not be
 * blocked here.
 */
export function foldGameUiIntoSceneJson(json: string, ui: GameUIData): string {
  if (ui.screens.length === 0 && ui.globalTheme === null) return json;
  try {
    const scene: unknown = JSON.parse(json);
    return isObject(scene) ? JSON.stringify(withGameUi(scene, ui)) : json;
  } catch {
    return json;
  }
}
