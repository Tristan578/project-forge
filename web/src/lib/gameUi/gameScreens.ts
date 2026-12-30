/**
 * The screens of one running game: which are open, and what scripts changed in them. The
 * author's screens are only read, so that nothing in a game counts as an edit.
 */
import { DEFAULT_WIDGET_STYLE } from './widgetDefaults';
import { findScreen, screensAtStart, showsInScene } from '@/lib/ui/screenScenes';
import type { UIScreen, UIWidget } from '@/stores/uiBuilderTypes';
import { findWidget } from './widgetValues';

export interface WidgetChange {
  action: string;
  screen: string;
  widget: string;
  text?: string;
  visible?: boolean;
  style?: Record<string, unknown>;
}

/** What a script changed in a widget. */
export interface WidgetOverride {
  /** Shown as it is, without `{{...}}`. */
  text?: string;
  visible?: boolean;
  style?: Record<string, unknown>;
}

/** The HUDs of a game as they are when it goes on to its next scene. */
export interface HudsToCarry {
  visible: ReadonlyMap<string, boolean>;
  overrides: ReadonlyMap<string, Map<string, WidgetOverride>>;
}

export interface GameScreens {
  /** `show`, `hide` or `toggle` a screen, or `hide_all`. Returns whether there is such a screen. */
  act: (action: string, target: string) => boolean;
  /** Returns whether there is such a widget. */
  change: (change: WidgetChange) => boolean;
  /** Which screens are open, by id. Also those of other scenes, which are never drawn. */
  visible: () => Record<string, boolean>;
  /** The open screens of this scene, the lowest first. */
  open: () => UIScreen[];
  override: (screenId: string, widget: Pick<UIWidget, 'id'>) => WidgetOverride | undefined;
  /** Grows with every change. */
  version: () => number;
  /**
   * What the next scene takes over: the HUDs that are there from the start, open or closed, with what scripts
   * wrote into them (#10601). Menus, and what is only shown for a moment, belong to the scene.
   */
  huds: () => HudsToCarry;
}

export function createGameScreens(screens: readonly UIScreen[], sceneId: string | null, changed: () => void, carried?: HudsToCarry): GameScreens {
  const visible = new Map([...screensAtStart([...screens]).map((screen) => [screen.id, screen.visible] as const), ...(carried?.visible ?? [])]);
  const overrides = new Map(carried?.overrides);
  let version = 0;
  const touch = () => {
    version += 1;
    changed();
  };
  const set = (id: string, value: boolean) => {
    if (visible.get(id) === value) return;
    visible.set(id, value);
    touch();
  };

  return {
    act: (action, target) => {
      // It names no screen, so it must not need one.
      if (action === 'hide_all') {
        // The HUD of another scene has to be open when the game gets there.
        for (const screen of screens) if (showsInScene(screen, sceneId)) set(screen.id, false);
        return true;
      }
      const screen = findScreen(screens, target, sceneId);
      if (!screen) return false;
      if (action === 'show') set(screen.id, true);
      if (action === 'hide') set(screen.id, false);
      if (action === 'toggle') set(screen.id, !visible.get(screen.id));
      return true;
    },
    change: ({ action, screen: target, widget: name, text, visible: shown, style }) => {
      const screen = findScreen(screens, target, sceneId);
      const widget = screen && findWidget(screen.widgets, name);
      if (!screen || !widget) return false;
      const ofScreen = overrides.get(screen.id) ?? new Map<string, WidgetOverride>();
      const before = ofScreen.get(widget.id) ?? {};
      let next = before;
      if (action === 'set_text' && text !== undefined && text !== before.text) next = { ...before, text };
      if (action === 'set_visible' && shown !== undefined && shown !== before.visible) next = { ...before, visible: shown };
      if (action === 'set_style' && style) {
        // Only what the renderer knows, so that a script cannot pile up others.
        const known = Object.entries(style).filter(([key]) => Object.hasOwn(DEFAULT_WIDGET_STYLE, key));
        if (known.some(([key, value]) => before.style?.[key] !== value)) next = { ...before, style: { ...before.style, ...Object.fromEntries(known) } };
      }
      if (next === before) return true;
      overrides.set(screen.id, ofScreen.set(widget.id, next));
      touch();
      return true;
    },
    visible: () => Object.fromEntries(visible),
    open: () => screens.filter((screen) => visible.get(screen.id) && showsInScene(screen, sceneId)).sort((a, b) => a.zIndex - b.zIndex),
    override: (screenId, widget) => overrides.get(screenId)?.get(widget.id),
    version: () => version,
    huds: () => {
      const ids = new Set(screens.filter((screen) => screen.showOnStart && !screen.blockInput).map(({ id }) => id));
      return {
        visible: new Map([...visible].filter(([id]) => ids.has(id))),
        overrides: new Map([...overrides].filter(([id]) => ids.has(id))),
      };
    },
  };
}
