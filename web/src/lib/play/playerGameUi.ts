/**
 * The menus and HUDs of a published game, as a stranger may see them.
 *
 * Built field by field from the lists below. The reader keeps fields that it does not know,
 * which is right for the editor and wrong here. So a field that is added to a type stays out,
 * and the type check fails, until someone decides about it in its list.
 */
import { createImageCheck } from '@/lib/gameUi/images';
import { withinLimits } from '@/lib/gameUi/limits';
import { readGameUi } from '@/lib/gameUi/readGameUi';
import { isBinding, readStateValue } from '@/lib/gameUi/values';
import { DIALOGUE_SCENE_KEY, GAME_UI_SCENE_KEY, readSceneId } from '@/lib/scenes/sceneSetKeys';
import { showsInScene } from '@/lib/ui/screenScenes';
import type {
  BindingTransform, ButtonAction, ButtonWidgetConfig, DataBinding, GridWidgetConfig, ImageWidgetConfig, MinimapWidgetConfig, PanelWidgetConfig,
  ProgressBarWidgetConfig, ScrollViewWidgetConfig, SliderWidgetConfig, TextWidgetConfig, ToggleWidgetConfig, UIScreen, UIWidget,
  WidgetConstraints, WidgetStyle, WidgetType,
} from '@/stores/uiBuilderTypes';

type Fields = Record<string, unknown>;
/** Returns what to send of a value, or `undefined` for nothing. */
type Rule = (value: unknown) => unknown;
/** Every field of `T` with what is sent of it. `null` is a field that stays here. */
type Rules<T> = Record<keyof T, Rule | null>;
type KeysOfUnion<T> = T extends unknown ? keyof T : never;

const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Text, a number, yes or no, or nothing. A binding can stand in the place of any of them. */
const plain: Rule = (value) => (isBinding(value) ? binding(value)
  : value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined);
const numbers: Rule = (value) => (Array.isArray(value) && value.every((item) => typeof item === 'number') ? value : undefined);
const fields = (rules: Record<string, Rule | null>): Rule => (value) => (isRecord(value)
  ? Object.fromEntries(Object.entries(rules).flatMap(([name, rule]) => {
    const sent = rule && Object.hasOwn(value, name) ? rule(value[name]) : undefined;
    return sent === undefined ? [] : [[name, sent]];
  })) : null);
const list = (rule: Rule): Rule => (value) => (Array.isArray(value) ? value.map(rule).filter((item) => item !== undefined && item !== null) : undefined);

const transform = fields({
  type: plain, template: plain, min: plain, max: plain, factor: plain, decimals: plain,
  entries: list(fields({ from: plain, to: plain })),
} satisfies Record<KeysOfUnion<BindingTransform>, Rule>);
const BINDING: Rules<DataBinding> = { stateKey: (value) => value, direction: (value) => (typeof value === 'string' ? value : undefined), transform };
function binding(value: unknown): unknown {
  return fields(BINDING)(value);
}
const action = fields({
  type: plain, screenId: plain, key: plain, functionName: plain, value: (value) => readStateValue(value),
} satisfies Record<KeysOfUnion<ButtonAction>, Rule>);
const style = fields({
  backgroundColor: plain, borderWidth: plain, borderColor: plain, borderRadius: plain, padding: numbers, opacity: plain, overflow: plain,
  fontFamily: plain, fontSize: plain, fontWeight: plain, color: plain, textAlign: plain, lineHeight: plain, textShadow: plain,
  rotation: plain, scaleX: plain, scaleY: plain,
} satisfies Rules<WidgetStyle>);
const constraints = fields({
  offsetX: plain, offsetY: plain, minWidth: plain, maxWidth: plain, minHeight: plain, maxHeight: plain,
} satisfies Rules<WidgetConstraints>);

/** @param allowsImage Whether an image is one that the player will show. */
function screenRules(allowsImage: (src: string) => boolean, sceneId: string | null) {
  const configs = {
    text: { content: plain, binding: plain } satisfies Rules<TextWidgetConfig>,
    // The id of an asset leads to the creator's files.
    image: { assetId: null, src: (value) => (typeof value === 'string' && allowsImage(value) ? value : null), fit: plain, alt: plain } satisfies Rules<ImageWidgetConfig>,
    button: { label: plain, hoverStyle: style, activeStyle: style, action } satisfies Rules<ButtonWidgetConfig>,
    progress_bar: {
      valueBinding: plain, min: plain, max: plain, direction: plain, fillColor: plain, trackColor: plain, showLabel: plain, labelFormat: plain,
    } satisfies Rules<ProgressBarWidgetConfig>,
    panel: { layout: plain, gap: plain, alignItems: plain } satisfies Rules<PanelWidgetConfig>,
    grid: {
      columns: plain, rows: plain, cellWidth: plain, cellHeight: plain, gap: plain, itemBinding: plain, cellTemplate: (value) => widget(value),
    } satisfies Rules<GridWidgetConfig>,
    scroll_view: { direction: plain, showScrollbar: plain, scrollbarColor: plain } satisfies Rules<ScrollViewWidgetConfig>,
    slider: {
      valueBinding: plain, min: plain, max: plain, step: plain, orientation: plain, trackColor: plain, thumbColor: plain, fillColor: plain,
    } satisfies Rules<SliderWidgetConfig>,
    toggle: { valueBinding: plain, onLabel: plain, offLabel: plain, trackColorOn: plain, trackColorOff: plain, thumbColor: plain } satisfies Rules<ToggleWidgetConfig>,
    // It is not drawn, and it names objects.
    minimap: {
      zoom: null, trackedEntityIds: null, trackedEntityTags: null, dotColor: null, dotSize: null, playerDotColor: null, backgroundColor: null, showBorder: null,
    } satisfies Rules<MinimapWidgetConfig>,
  } satisfies Record<WidgetType, Record<string, Rule | null>>;

  const WIDGET: Omit<Rules<UIWidget>, 'config'> = {
    id: plain, name: plain, type: plain, x: plain, y: plain, width: plain, height: plain, anchor: plain, constraints, style,
    visible: plain, interactable: plain, parentWidgetId: plain, children: list(plain),
  };
  function widget(value: unknown): unknown {
    if (!isRecord(value) || typeof value.type !== 'string' || !Object.hasOwn(configs, value.type)) return null;
    return fields({ ...WIDGET, config: fields(configs[value.type as WidgetType]) })(value);
  }
  return fields({
    id: plain, name: plain, widgets: list(widget), visible: plain, showOnStart: plain, zIndex: plain, backgroundColor: plain, blockInput: plain, pausesGame: plain,
    showOnKey: null, transition: null,
    // All that are sent show in the one scene of the game. The other scenes are the creator's business.
    sceneIds: () => null,
    standsFor: (value) => list(fields({ sceneId: plain, id: plain, name: plain }))(
      Array.isArray(value) ? value.filter((first) => isRecord(first) && first.sceneId === sceneId) : []),
  } satisfies Rules<UIScreen>);
}

export interface PlayerGameUi {
  /** `gameUi` and `sceneId` for the scene, or nothing when there are no screens that can be sent. */
  keys: { gameUi?: string; sceneId?: string };
  /** The game has menus, HUDs or conversations that the visitor does not get. */
  isMissing: boolean;
}

/**
 * @param sceneData The published scene, from before anything was taken out of it.
 * @param isOn Whether published games show them at all.
 */
export function toPlayerGameUi(sceneData: Record<string, unknown>, isOn: boolean): PlayerGameUi {
  // They come with their own player code (section 7 of specs/2026-12-23-published-game-ui.md).
  const hasDialogue = hasConversations(sceneData[DIALOGUE_SCENE_KEY]);
  const raw = sceneData[GAME_UI_SCENE_KEY];
  let isMissing = hasDialogue;
  const ui = readGameUi(raw, () => { isMissing = true; });
  const sceneId = readSceneId(sceneData);
  const { screens, whole } = withinLimits((ui?.screens ?? []).filter((screen) => showsInScene(screen, sceneId)));
  if (screens.length === 0) return { keys: {}, isMissing };
  if (!isOn) return { keys: {}, isMissing: true };
  const allowsImage = createImageCheck();
  const rules = screenRules((src) => {
    const allowed = src === '' || allowsImage(src);
    if (!allowed) isMissing = true;
    return allowed;
  }, sceneId);
  const sent = screens.map(rules);
  return {
    keys: { gameUi: JSON.stringify({ version: 1, screens: sent, globalTheme: null }), ...(sceneId === null ? {} : { sceneId }) },
    // Nothing opens the first kind in a published game, and the second is not drawn.
    isMissing: isMissing || !whole || screens.some(({ showOnKey, widgets }) => (showOnKey ?? '') !== '' || widgets.some(({ type }) => type === 'minimap')),
  };
}

function hasConversations(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  try {
    const { trees } = JSON.parse(raw) as { trees?: unknown };
    return isRecord(trees) && Object.keys(trees).length > 0;
  } catch {
    // There is something, and nobody can read it.
    return true;
  }
}
