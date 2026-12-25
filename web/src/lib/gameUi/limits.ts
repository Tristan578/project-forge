/**
 * How much the screens of a game may hold. A stranger made them, and what is over a limit
 * is left out and reported, while the game goes on.
 */
import type { UIScreen, UIWidget } from '@/stores/uiBuilderTypes';

export const MAX_SCREENS = 200;
export const MAX_WIDGETS = 2_000;
/** Widgets that are drawn at once, the cells of grids included. */
export const MAX_DRAWN = 1_000;
/** Grids in the cells of grids. */
export const MAX_LEVELS = 20;
/** All texts that are drawn. */
export const MAX_ALL_TEXT = 200_000;
/** Drawn in one frame. The rest follows in the next ones. */
export const MAX_WIDGETS_PER_FRAME = 200;
export const MAX_TEXT_PER_FRAME = 20_000;

export const MAX_IMAGES = 50;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 2_048;
export const MAX_ALL_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_ALL_IMAGE_PIXELS = 16_000_000;
const side = MAX_IMAGE_SIDE.toLocaleString('en');
/** What an image may be, for a message to the author. */
export const IMAGE_LIMITS_IN_WORDS = `up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB and ${side} by ${side} pixels, and ${MAX_IMAGES} of them`;

/** The screens that may be drawn, and whether that is all of them. */
export function withinLimits(screens: readonly UIScreen[]): { screens: UIScreen[]; whole: boolean } {
  let left = MAX_WIDGETS;
  let whole = screens.length <= MAX_SCREENS;
  const kept = screens.slice(0, MAX_SCREENS).map((screen) => {
    const widgets: UIWidget[] = screen.widgets.slice(0, left);
    left -= widgets.length;
    if (widgets.length === screen.widgets.length) return screen;
    whole = false;
    return { ...screen, widgets };
  });
  return { screens: kept, whole };
}

const fieldsOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? value as Record<string, unknown> : {});

/**
 * The same limits for screens that nobody has read yet, so that no time is spent on the rest.
 * Here the templates of grids count as widgets too, because each of them is read.
 */
export function cutUnread(screens: readonly unknown[]): { screens: unknown[]; whole: boolean } {
  let left = MAX_WIDGETS;
  let whole = screens.length <= MAX_SCREENS;
  const kept = screens.slice(0, MAX_SCREENS).map((screen) => {
    const { widgets } = fieldsOf(screen);
    if (!Array.isArray(widgets)) return screen;
    let count = 0;
    for (; count < widgets.length && left > 0; count += 1) {
      let needed = 0;
      for (let widget: unknown = widgets[count]; widget && needed <= left; widget = fieldsOf(fieldsOf(widget).config).cellTemplate) needed += 1;
      if (needed > left) break;
      left -= Math.max(1, needed);
    }
    if (count === widgets.length) return screen;
    whole = false;
    left = 0;
    return { ...fieldsOf(screen), widgets: widgets.slice(0, count) };
  });
  return { screens: kept, whole };
}
