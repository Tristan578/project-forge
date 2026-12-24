/**
 * What the script worker knows about the game's screens: which are open, what they show,
 * and which values of `forge.state` they use.
 *
 * Scripts get an answer at once, so the worker keeps a copy. A script's own change counts
 * here immediately. Each one has a number, and until the page has seen it, what the page
 * reports for that screen is older.
 */
import { findScreen } from '@/lib/ui/screenScenes';
import { readStateValue, sameValue, sizeOfValue, type StateValue } from '@/lib/gameUi/values';
import { findWidget, widgetValue, type KnownScreen } from '@/lib/gameUi/widgetValues';
import { MAX_STATE_SIZE_PER_FRAME } from './scriptLimits';
import type { ScriptUi } from './scriptRunner';

interface WidgetRequest {
  action: string;
  screen: string;
  widget: string;
  text?: unknown;
  visible?: unknown;
  style?: unknown;
}

const NOTHING: ReturnType<ScriptUi['init']> = { keys: [], screens: [], sceneId: null, visible: {}, provided: {} };

/**
 * @param post Sends a message to the page.
 * @param getState The values of `forge.state`, which is replaced when a game starts.
 */
export function createScriptScreens(post: (message: object) => void, getState: () => Record<string, unknown>) {
  let ui = NOTHING;
  let visible = new Map<string, boolean>();
  /** The texts that scripts have set, by screen and widget. */
  const texts = new Map<string, string>();
  let asked = 0;
  /** What scripts asked for that the page has not seen, by screen. */
  let unseen = new Map<string, { value: boolean; count: number }>();
  /** The last value of each name that the page has. */
  const known = new Map<string, StateValue>();
  let taken = 0;
  let toldTaken = 0;
  let size = 0;
  const warned = new Set<string>();

  const warnOnce = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    post({ type: 'log', entityId: '*', level: 'warn', message });
  };
  const read = (key: string): StateValue | undefined => {
    const state = getState();
    if (!Object.hasOwn(state, key) || state[key] === undefined || state[key] === null) return undefined;
    let value: StateValue | undefined;
    try {
      value = readStateValue(state[key]);
    } catch {
      // A script can make an object that throws when it is read.
    }
    if (value === undefined) {
      warnOnce(`Menus and HUDs cannot show "${key}" of forge.state. They show text of up to 1,000 characters, numbers, true or false, and lists of up to 200 of those or of simple records.`);
    }
    return value;
  };
  /** What the visitor sees. The game has a score also when no script sets one. */
  const readShown = (key: string) => read(key) ?? (Object.hasOwn(ui.provided, key) ? ui.provided[key] : undefined);
  const setVisible = (id: string, value: boolean) => {
    visible.set(id, value);
    unseen.set(id, { value, count: asked });
  };

  return {
    warnOnce,
    reset: (next: ReturnType<ScriptUi['init']> = NOTHING) => {
      ui = next;
      visible = new Map(Object.entries(ui.visible));
      unseen = new Map();
      texts.clear();
      known.clear();
      warned.clear();
      asked = taken = toldTaken = size = 0;
    },
    act: (action: 'show' | 'hide' | 'toggle' | 'hide_all', target: string) => {
      asked += 1;
      if (action === 'hide_all') for (const id of visible.keys()) setVisible(id, false);
      else {
        const screen = findScreen(ui.screens, target, ui.sceneId);
        if (screen) setVisible(screen.id, action === 'show' || (action === 'toggle' && !visible.get(screen.id)));
      }
      post({ type: 'ui_screen', action, target, count: asked });
    },
    change: (request: WidgetRequest) => {
      asked += 1;
      const screen = findScreen(ui.screens, request.screen, ui.sceneId);
      const widget = screen && findWidget(screen.widgets, request.widget);
      if (screen && widget && (widget.type === 'text' || widget.type === 'button') && request.action === 'set_text') texts.set(JSON.stringify([screen.id, widget.id]), String(request.text));
      post({ type: 'ui_widget', ...request, count: asked });
    },
    isVisible: (target: string): boolean => {
      const screen: KnownScreen | undefined = findScreen(ui.screens, target, ui.sceneId);
      return screen !== undefined && (visible.get(screen.id) ?? false);
    },
    valueOf: (target: string, name: string): StateValue | null => {
      const screen = findScreen(ui.screens, target, ui.sceneId);
      const widget = screen && findWidget(screen.widgets, name);
      if (!widget) return null;
      return texts.get(JSON.stringify([screen.id, widget.id])) ?? widgetValue(widget, readShown);
    },
    /** The page reports which screens are open. `seen` is the last request that it had done by then. */
    takeVisible: (next: Record<string, boolean>, seen: number, provided: Record<string, StateValue> = {}) => {
      ui = { ...ui, provided };
      visible = new Map(Object.entries(next));
      for (const [id, { value, count }] of unseen) {
        if (count <= seen) unseen.delete(id);
        else visible.set(id, value);
      }
    },
    /** The scripts have taken what the visitor did, and with it perhaps a value, which the page has. */
    taken: (count: number, key?: string, value?: StateValue) => {
      taken = Math.max(taken, count);
      if (key !== undefined && value !== undefined) known.set(key, value);
    },
    nextFrame: () => { size = 0; },
    /** Send the values that are different from what the page has. What is too much waits for the next frame. */
    flush: () => {
      const changed: [string, StateValue | null][] = [];
      for (const key of ui.keys) {
        const value = read(key);
        if (sameValue(value, known.get(key))) continue;
        const cost = key.length + (value === undefined ? 1 : sizeOfValue(value));
        if (size + cost > MAX_STATE_SIZE_PER_FRAME) continue;
        size += cost;
        changed.push([key, value ?? null]);
        if (value === undefined) known.delete(key);
        else known.set(key, value);
      }
      if (changed.length === 0 && taken === toldTaken) return;
      toldTaken = taken;
      post({ type: 'ui_state', changed, seen: taken });
    },
  };
}
