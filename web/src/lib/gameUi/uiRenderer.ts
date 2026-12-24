/**
 * Draws the open screens of a running game over it, in the editor's Play and in published
 * games. Plain DOM calls.
 *
 * The screens come from a stranger, and scripts change them in every frame. Text is only
 * ever set as text, styles one by one (`safeStyle.ts`), and images after a look at their
 * data (`images.ts`). What a frame draws is limited (`limits.ts`).
 */
import type { GameSession, SessionUi } from '@/lib/gameSession/gameSession';
import type { UIScreen, UIWidget } from '@/stores/uiBuilderTypes';
import { createImageCheck } from './images';
import { MAX_ALL_TEXT, MAX_DRAWN, MAX_LEVELS, MAX_TEXT_PER_FRAME, MAX_WIDGETS_PER_FRAME } from './limits';
import { createMenuInput } from './menuInput';
import { applyStyle, minimumSize, safeColor, scaledSize, transformOf } from './safeStyle';
import {
  barLabel, between, boundValue, canRead, canWrite, isBinding, MAX_DRAWN_TEXT, readNumber, textOf, untransformValue,
  type Entry, type Lookup, type StateValue,
} from './values';
import { controlValue, isOn, widgetText } from './widgetValues';
import { normalizeConstraints, resolveWidgetRect, type ResolvedRect } from './widgetRenderer';

/** The size of the game area that screens are made for, and how far they are scaled from there. */
const MADE_FOR = { width: 960, height: 540 };
const MIN_SCALE = 0.6;
const MAX_SCALE = 2;
/** A control reacts in at least this much around its middle. */
const TOUCH_SIZE = 44;

export interface Insets { top: number; right: number; bottom: number; left: number }

export interface UiRendererHost {
  /** An empty element that covers the game. */
  root: HTMLElement;
  /** What the game is drawn on. It has the keys while no menu is open. */
  game: HTMLElement;
  session: Pick<GameSession, 'ui' | 'onChange' | 'write' | 'press' | 'report'>;
  /** Escape was pressed on a screen, and `inMenu` says on which kind. Returns whether that did something. */
  escape: (inMenu: boolean) => boolean;
  /** Whether a menu, and the game when none is open, may take the focus from this element around the game. By default from none. */
  mayTakeFocus?: (element: Element) => boolean;
}

export interface UiRenderer {
  /** The parts of the game area that a notch or a rounded corner covers. */
  setInsets: (insets: Insets) => void;
  destroy: () => void;
}

type Fields = Record<string, unknown>;

/** A widget on the screen. */
interface View {
  widget: UIWidget;
  home: OpenScreen;
  /** The grid that it is a cell of. */
  grid: View | null;
  outer: HTMLElement;
  /** Carries the style. The outer element of a control can be larger, to be tapped. */
  face: HTMLElement;
  lookup: Lookup;
  /** What the visitor uses: a button, or the input of a slider. */
  control: HTMLElement | null;
  hit: HTMLElement | null;
  text: Text | null;
  textLength: number;
  /** The longest text since the last layout, to which the size was fitted. */
  fitted: number;
  /** It does not fit at the smallest size either, so there is nothing more to try. */
  isSmallest: boolean;
  /** What its style was made of. */
  styled: unknown[];
  hover: boolean;
  down: boolean;
  /** The value of a slider or switch that is bound to nothing. */
  own: StateValue | undefined;
  /** What it last drew, to leave out what is the same. */
  shown: unknown;
  level: number;
  /** The cells of a grid. */
  cells: { count: number; views: View[] } | null;
  update: (() => void) | null;
}

interface OpenScreen {
  screen: UIScreen;
  element: HTMLElement;
  safe: HTMLElement;
  /** All but the cells of grids. */
  views: View[];
  byId: Map<string, UIWidget>;
  /** The elements that scroll, by the id of their widget. */
  scrolls: Map<string, HTMLElement>;
}

const configOf = (widget: UIWidget): Fields => widget.config as unknown as Fields;
/** A widget and its cells, in the order in which they are on the screen. */
const withCells = (item: View): View[] => [item, ...(item.cells?.views.flatMap(withCells) ?? [])];
const isControl = ({ type }: UIWidget) => type === 'button' || type === 'slider' || type === 'toggle';

export function createUiRenderer({ root, game, session, escape, mayTakeFocus }: UiRendererHost): UiRenderer {
  const page = root.ownerDocument;
  const view = page.defaultView!;
  let ui: SessionUi | null = null;
  let open: OpenScreen[] = [];
  let allViews: View[] = [];
  let insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let scale = 1;
  let allowsImage = createImageCheck();
  let allText = 0;
  let drawn = 0;
  /** Where the last frame stopped, and how many widgets have to be looked at again. */
  let cursor = 0;
  let left = 0;
  let layoutNeeded = false;
  let frame = 0;
  let destroyed = false;

  const make = (tag: string, css: Partial<CSSStyleDeclaration> = {}): HTMLElement => {
    const element = page.createElement(tag);
    Object.assign(element.style, css);
    return element;
  };
  const fill: Partial<CSSStyleDeclaration> = { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', boxSizing: 'border-box' };

  const topMenu = () => open.findLast(({ screen }) => screen.blockInput) ?? null;
  const isUsable = (item: View) => item.control !== null && !(item.control as HTMLButtonElement).disabled && item.outer.style.display !== 'none';
  const input = createMenuInput({
    root, game, mayTakeFocus,
    menu: () => topMenu()?.element ?? null,
    controls: (inside) => (open.find(({ element }) => element === inside)?.views ?? []).flatMap(withCells).filter(isUsable).map(({ control }) => control!),
    escape: () => escape(topMenu() !== null),
  });

  const request = () => {
    if (frame === 0 && !destroyed) frame = view.requestAnimationFrame(draw);
  };

  // --- What the visitor does -------------------------------------------------

  const act = (item: View) => {
    if (item.widget.type === 'button') session.press(configOf(item.widget).action);
    else if (item.widget.type === 'toggle') change(item, !isOn(shownValue(item)));
  };
  const shownValue = (item: View): StateValue | undefined =>
    (isBinding(configOf(item.widget).valueBinding) ? controlValue(item.widget.config, item.lookup) : item.own);
  const change = (item: View, value: StateValue) => {
    const { valueBinding: binding } = configOf(item.widget);
    if (!isBinding(binding)) item.own = value;
    else if (canWrite(binding)) session.write(binding.stateKey, canRead(binding) ? untransformValue(value, binding.transform) : value);
    item.update?.();
  };

  const watch = (item: View, hit: HTMLElement) => {
    const { control, widget } = item;
    const state = (change: Partial<Pick<View, 'hover' | 'down'>>) => {
      Object.assign(item, change);
      style(item);
    };
    hit.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') state({ hover: true }); });
    hit.addEventListener('pointerleave', () => state({ hover: false, down: false }));
    hit.addEventListener('pointerdown', () => {
      if (!input.accepts()) return;
      state({ down: true });
      // In a menu the arrow keys go on from here. A HUD leaves the keys to the game.
      if (item.home.screen.blockInput) control?.focus({ preventScroll: true });
    });
    for (const type of ['pointerup', 'pointercancel']) hit.addEventListener(type, () => state({ down: false }));
    control?.addEventListener('focus', () => {
      item.face.style.outline = control.matches(':focus-visible') ? '2px solid #a78bfa' : 'none';
      item.face.style.outlineOffset = '2px';
    });
    control?.addEventListener('blur', () => { item.face.style.outline = 'none'; });
    if (widget.type !== 'slider') control?.addEventListener('click', () => { if (input.accepts()) act(item); });
  };

  // --- Making the elements ---------------------------------------------------

  const canUse = ({ widget }: View): boolean => {
    if (!widget.interactable) return false;
    const { valueBinding } = configOf(widget);
    return widget.type === 'button' || !isBinding(valueBinding) || canWrite(valueBinding);
  };
  const nameOf = (item: View, label = '') => (label.trim() === '' ? item.widget.name : label);

  /** Set a text within what a frame and all texts together may have. */
  const setText = (item: View, text: string) => {
    if (!item.text || item.text.data === text) return;
    allText += text.length - item.textLength;
    item.textLength = text.length;
    item.text.data = text;
    spentText += text.length;
    spentWidgets += 1;
    // One that is as long can still be wider.
    if (text.length >= item.fitted) unfitted.add(item);
  };
  const textLimit = (item: View) => Math.max(0, Math.min(MAX_DRAWN_TEXT, MAX_ALL_TEXT - allText + item.textLength));
  let spentText = 0;
  let spentWidgets = 0;
  const unfitted = new Set<View>();

  const addText = (item: View, parent: HTMLElement) => {
    item.text = page.createTextNode('');
    parent.append(item.text);
  };

  /** Whether a widget has to be drawn, because this is not what it shows already. */
  const isNew = (item: View, shown: unknown): boolean => {
    if (item.shown === shown) return false;
    item.shown = shown;
    spentWidgets += 1;
    return true;
  };

  /** Makes the content of a face, and returns what draws its value. */
  type Maker = (item: View, config: Fields) => (() => void) | null;
  const makers: Partial<Record<UIWidget['type'], Maker>> = {
    text: (item, config) => {
      addText(item, item.face);
      return () => setText(item, textOverride(item) ?? widgetText(config, item.lookup, textLimit(item)));
    },
    panel: () => null,
    image: (item, config) => {
      const image = make('img', { width: '100%', height: '100%', display: 'block', objectFit: ['contain', 'cover', 'fill', 'none'].includes(config.fit as string) ? config.fit as string : 'contain' }) as HTMLImageElement;
      image.alt = typeof config.alt === 'string' ? config.alt.slice(0, 1000) : '';
      image.draggable = false;
      const src = typeof config.src === 'string' ? config.src : '';
      if (src !== '') {
        if (allowsImage(src)) image.src = src;
        else session.report(`The image "${item.widget.name.slice(0, 60)}" is not shown. Games can show still PNG, JPEG, WebP and GIF images that are part of the project, up to 2 MB and 2,048 by 2,048 pixels, and 50 of them.`);
      }
      item.face.append(image);
      return null;
    },
    button: (item, config) => {
      const label = make('span', { maxWidth: '100%', maxHeight: '100%', overflow: 'hidden' });
      Object.assign(item.face.style, { display: 'flex', alignItems: 'center', justifyContent: 'center' });
      item.face.append(label);
      addText(item, label);
      return () => {
        setText(item, textOverride(item) ?? textOf(config.label, item.lookup, textLimit(item)));
        item.control!.setAttribute('aria-label', nameOf(item, item.text!.data));
      };
    },
    progress_bar: (item, config) => {
      const radial = config.direction === 'radial';
      const vertical = config.direction === 'vertical';
      const color = safeColor(config.fillColor, '#22c55e');
      const track = safeColor(config.trackColor, '#374151');
      const back = make('div', { ...fill, backgroundColor: track, borderRadius: radial ? '50%' : 'inherit', overflow: 'hidden' });
      const bar = make('div', { position: 'absolute', left: '0', bottom: '0', width: '100%', height: '100%', backgroundColor: radial ? '' : color });
      back.append(bar);
      item.face.append(back);
      if (config.showLabel === true) {
        const label = make('div', { ...fill, display: 'flex', alignItems: 'center', justifyContent: 'center' });
        addText(item, label);
        item.face.append(label);
      }
      item.outer.setAttribute('role', 'progressbar');
      item.outer.setAttribute('aria-label', item.widget.name);
      return () => {
        const min = readNumber(config.min, 0);
        const max = Math.max(min, readNumber(config.max, 100));
        const value = between(controlValue(config, item.lookup), min, max);
        setText(item, barLabel(config.labelFormat, value, min, max, item.lookup).slice(0, textLimit(item)));
        if (!isNew(item, value)) return;
        const share = max > min ? (value - min) / (max - min) : 0;
        if (radial) bar.style.background = `conic-gradient(${color} ${share * 360}deg, transparent 0deg)`;
        else bar.style[vertical ? 'height' : 'width'] = `${share * 100}%`;
        for (const [name, content] of [['valuemin', min], ['valuemax', max], ['valuenow', value]] as const) item.outer.setAttribute(`aria-${name}`, String(content));
      };
    },
    slider: (item, config) => {
      const vertical = config.orientation === 'vertical';
      const min = readNumber(config.min, 0);
      const max = Math.max(min, readNumber(config.max, 100));
      const step = Math.max(0, readNumber(config.step, 1));
      const slider = item.control as HTMLInputElement;
      const track = make('div', { position: 'absolute', borderRadius: '9999px', backgroundColor: safeColor(config.trackColor, '#374151') });
      const bar = make('div', { position: 'absolute', borderRadius: '9999px', backgroundColor: safeColor(config.fillColor, '#3b82f6') });
      const thumb = make('div', { position: 'absolute', borderRadius: '50%', width: '16px', height: '16px', backgroundColor: safeColor(config.thumbColor, '#3b82f6') });
      Object.assign(track.style, vertical ? { left: 'calc(50% - 2px)', width: '4px', height: '100%' } : { top: 'calc(50% - 2px)', height: '4px', width: '100%' });
      Object.assign(bar.style, vertical ? { left: 'calc(50% - 2px)', width: '4px', bottom: '0' } : { top: 'calc(50% - 2px)', height: '4px', left: '0' });
      Object.assign(thumb.style, vertical ? { left: 'calc(50% - 8px)' } : { top: 'calc(50% - 8px)' });
      item.face.append(track, bar, thumb);
      Object.assign(slider, { type: 'range', min: String(min), max: String(max), step: step > 0 ? String(step) : 'any' });
      slider.setAttribute('aria-label', item.widget.name);
      if (vertical) slider.setAttribute('aria-orientation', 'vertical');
      // For keys and screen readers. A finger or mouse is read below, so that a HUD can leave the keys to the game.
      slider.addEventListener('input', () => {
        if (input.accepts()) change(item, Number(slider.value));
        else slider.value = String(item.shown);
      });
      const hit = item.hit!;
      let dragging: number | null = null;
      const follow = ({ clientX, clientY }: PointerEvent) => {
        const { left: x, bottom, width, height } = item.face.getBoundingClientRect();
        const share = vertical ? (bottom - clientY) / height : (clientX - x) / width;
        const exact = min + Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0)) * (max - min);
        const stepped = step > 0 ? min + Math.round((exact - min) / step) * step : exact;
        change(item, Number(Math.min(max, stepped).toFixed(10)));
      };
      hit.addEventListener('pointerdown', (event) => {
        if (!canUse(item) || event.button !== 0 || dragging !== null || !input.accepts()) return;
        dragging = event.pointerId;
        hit.setPointerCapture?.(event.pointerId);
        follow(event);
      });
      hit.addEventListener('pointermove', (event) => { if (event.pointerId === dragging) follow(event); });
      for (const type of ['pointerup', 'pointercancel']) hit.addEventListener(type, () => { dragging = null; });
      return () => {
        const value = between(shownValue(item), min, max);
        if (Number(slider.value) !== value) slider.value = String(value);
        if (!isNew(item, value)) return;
        const share = max > min ? (value - min) / (max - min) : 0;
        bar.style[vertical ? 'height' : 'width'] = `${share * 100}%`;
        thumb.style[vertical ? 'bottom' : 'left'] = `calc(${share * 100}% - ${share * 16}px)`;
      };
    },
    toggle: (item, config) => {
      Object.assign(item.face.style, { display: 'flex', alignItems: 'center', gap: '8px' });
      const track = make('div', { position: 'relative', flex: 'none', width: '48px', height: '24px', borderRadius: '9999px' });
      const thumb = make('div', { position: 'absolute', top: '2px', width: '20px', height: '20px', borderRadius: '50%', backgroundColor: safeColor(config.thumbColor, '#ffffff') });
      track.append(thumb);
      const label = make('span');
      item.face.append(track, label);
      addText(item, label);
      item.control!.setAttribute('role', 'switch');
      item.control!.setAttribute('aria-label', item.widget.name);
      return () => {
        const on = isOn(shownValue(item));
        setText(item, textOf(on ? config.onLabel : config.offLabel, item.lookup, textLimit(item)));
        if (!isNew(item, on)) return;
        track.style.backgroundColor = safeColor(on ? config.trackColorOn : config.trackColorOff, on ? '#22c55e' : '#6b7280');
        thumb.style.left = on ? '26px' : '2px';
        item.control!.setAttribute('aria-checked', String(on));
      };
    },
    scroll_view: (item, config) => {
      const show = (direction: string) => (config.direction === 'both' || (config.direction ?? 'vertical') === direction ? 'auto' : 'hidden');
      const content = make('div', { ...fill, overflowX: show('horizontal'), overflowY: show('vertical'), pointerEvents: 'auto', overscrollBehavior: 'contain' });
      const thumb = safeColor(config.scrollbarColor, '#666666');
      content.style.setProperty('scrollbar-color', `${thumb} transparent`);
      if (config.showScrollbar === false) content.style.setProperty('scrollbar-width', 'none');
      content.tabIndex = 0;
      content.setAttribute('role', 'group');
      content.setAttribute('aria-label', item.widget.name);
      item.face.append(content);
      return null;
    },
    grid: (item) => {
      Object.assign(item.face.style, { display: 'grid', alignContent: 'start' });
      return null;
    },
  };
  const sizeOfCell = (grid: View) => {
    const { cellWidth, cellHeight } = configOf(grid.widget);
    const size = (value: unknown) => Math.max(1, Math.min(2000, readNumber(value, 64))) * scale;
    return { width: size(cellWidth), height: size(cellHeight) };
  };

  /** What a script changed in a widget. It cannot name one in a cell. */
  const overrideOf = ({ home, widget, level }: View) => (level === 0 ? ui?.screens.override(home.screen.id, widget) : undefined);
  const textOverride = (item: View) => overrideOf(item)?.text?.slice(0, MAX_DRAWN_TEXT);

  /** One widget, or `null` when it cannot be drawn. */
  const createView = (home: OpenScreen, widget: UIWidget, lookup: Lookup, grid: View | null = null): View | null => {
    const level = grid ? grid.level + 1 : 0;
    const maker = makers[widget.type];
    if (!maker) {
      if (widget.type === 'minimap') session.report('Minimaps are not shown in Play or in published games yet.');
      return null;
    }
    if (drawn >= MAX_DRAWN || level > MAX_LEVELS) {
      session.report(`Menus and HUDs show up to ${MAX_DRAWN} widgets at once. The others are left out.`);
      return null;
    }
    drawn += 1;
    const isButton = widget.type === 'button' || widget.type === 'toggle';
    const outer = make(isButton ? 'button' : 'div', {
      position: 'absolute', margin: '0', padding: '0', border: '0', background: 'none', boxSizing: 'border-box', font: 'inherit',
      transformOrigin: 'top left', pointerEvents: 'none', touchAction: 'manipulation', userSelect: 'none', outline: 'none',
    });
    const item: View = {
      widget, home, grid, outer, face: make('div', { ...fill }), lookup, control: null, hit: null, text: null, textLength: 0, fitted: 0, isSmallest: false,
      styled: [], hover: false, down: false, own: undefined, shown: undefined, level, cells: null, update: null,
    };
    outer.append(item.face);
    if (isControl(widget)) {
      const usable = canUse(item);
      const hit = make('span', { position: 'absolute', pointerEvents: usable ? 'auto' : 'none', cursor: usable ? 'pointer' : 'default' });
      item.hit = hit;
      if (isButton) {
        item.control = outer;
        (outer as HTMLButtonElement).type = 'button';
      } else {
        hit.style.touchAction = 'none';
        item.control = make('input', { ...fill, margin: '0', opacity: '0', pointerEvents: 'none' });
        outer.append(item.control);
      }
      (item.control as HTMLButtonElement).disabled = !usable;
      outer.append(hit);
      watch(item, hit);
    }
    item.update = maker(item, configOf(widget));
    return item;
  };

  /** The entry of a list, for the cell that shows it. Its own fields come before the state. */
  const inEntry = (entry: Entry, outside: Lookup): Lookup => (key) =>
    (typeof entry === 'object' && Object.hasOwn(entry, key) ? entry[key] : key === 'value' && typeof entry !== 'object' ? entry : outside(key));
  const entriesOf = (item: View): Entry[] | null => {
    const { itemBinding } = configOf(item.widget);
    if (!isBinding(itemBinding)) return null;
    const list = boundValue({ ...itemBinding, transform: null }, item.lookup);
    return Array.isArray(list) ? list : [];
  };
  const countCells = (item: View): number => {
    const { columns, rows } = configOf(item.widget);
    const whole = (value: unknown) => Math.max(1, Math.min(100, Math.trunc(readNumber(value, 4))));
    return entriesOf(item)?.length ?? whole(columns) * whole(rows);
  };
  const forget = (views: View[]) => {
    for (const item of views.flatMap(withCells)) {
      drawn -= 1;
      allText -= item.textLength;
      unfitted.delete(item);
    }
  };
  /** Make the cells of a grid, when it has none or another number of them. Returns whether it did. */
  const updateCells = (grid: View): boolean => {
    const count = countCells(grid);
    if (grid.cells?.count === count) return false;
    forget(grid.cells?.views ?? []);
    grid.face.replaceChildren();
    const views: View[] = [];
    grid.cells = { count, views };
    const bound = entriesOf(grid) !== null;
    const template = configOf(grid.widget).cellTemplate as UIWidget | null | undefined;
    const widget = template ?? (bound ? plainCell : null);
    for (let index = 0; index < count && index < MAX_DRAWN; index += 1) {
      const cell = make('div', { position: 'relative', backgroundColor: 'rgba(255, 255, 255, 0.08)', borderRadius: '4px', overflow: 'hidden' });
      // Read again each time, because the list can change while it is as long as before.
      const lookup: Lookup = (key) => {
        const entry = bound ? entriesOf(grid)?.[index] : undefined;
        return entry === undefined ? grid.lookup(key) : inEntry(entry, grid.lookup)(key);
      };
      const item = widget && createView(grid.home, widget, lookup, grid);
      if (widget && !item) break;
      grid.face.append(cell);
      if (!item) continue;
      cell.append(item.outer);
      views.push(item);
      if (item.widget.type === 'grid') updateCells(item);
    }
    return true;
  };

  const createScreen = (screen: UIScreen): OpenScreen => {
    const element = make('div', { ...fill, backgroundColor: safeColor(screen.backgroundColor), pointerEvents: screen.blockInput ? 'auto' : 'none', outline: 'none' });
    element.setAttribute('role', screen.blockInput ? 'dialog' : 'group');
    if (screen.blockInput) element.setAttribute('aria-modal', 'true');
    element.setAttribute('aria-label', screen.name);
    element.tabIndex = -1;
    const safe = make('div', { position: 'absolute' });
    element.append(safe);
    const byId = new Map(screen.widgets.map((widget) => [widget.id, widget]));
    const target: OpenScreen = { screen, element, safe, views: [], byId, scrolls: new Map() };
    const scrollAround = (widget: UIWidget): string | null => {
      let parent = widget.parentWidgetId;
      for (let level = 0; parent !== null && level < MAX_LEVELS; level += 1) {
        const above = byId.get(parent);
        if (above?.type === 'scroll_view') return above.id;
        parent = above?.parentWidgetId ?? null;
      }
      return null;
    };
    const lookup: Lookup = (key) => ui?.state.get(key);
    const made = screen.widgets.map((widget) => createView(target, widget, lookup));
    for (const item of made) if (item?.widget.type === 'scroll_view') target.scrolls.set(item.widget.id, item.face.firstElementChild as HTMLElement);
    for (const item of made) {
      if (!item) continue;
      const around = scrollAround(item.widget);
      const parent = around === null ? undefined : target.scrolls.get(around);
      (parent && !parent.contains(item.outer) && !item.outer.contains(parent) ? parent : safe).append(item.outer);
      target.views.push(item);
    }
    return target;
  };

  // --- Style, place and size -------------------------------------------------

  function style(item: View): void {
    const { widget } = item;
    const config = configOf(widget);
    const override = overrideOf(item)?.style;
    const made = [override, item.hover, item.down, scale];
    if (made.every((part, index) => part === item.styled[index]) && item.styled.length > 0) return;
    item.styled = made;
    const extra = (when: boolean, name: string) => (when && typeof config[name] === 'object' ? config[name] as Fields : {});
    const whole: Fields = { ...widget.style, ...override, ...extra(item.hover, 'hoverStyle'), ...extra(item.down, 'activeStyle') };
    applyStyle(item.face, whole, scale);
    item.outer.style.transform = transformOf(whole);
    // The content of these is cut off by the element that scrolls.
    if (widget.type === 'scroll_view') item.face.style.overflow = 'hidden';
    if (widget.type === 'grid') {
      const { width, height } = sizeOfCell(item);
      Object.assign(item.face.style, {
        overflow: 'auto', pointerEvents: 'auto', gap: `${Math.max(0, Math.min(1000, readNumber(config.gap, 0))) * scale}px`, gridAutoRows: `${height}px`,
        gridTemplateColumns: `repeat(${Math.max(1, Math.min(100, Math.trunc(readNumber(config.columns, 4))))}, ${width}px)`,
      });
    }
    if (widget.type === 'button' || widget.type === 'toggle') item.face.style.overflow = 'visible';
    unfitted.add(item);
    item.fitted = 0;
  }

  /** Whether the author, a script, or something around it has hidden a widget. */
  const isShown = (item: View): boolean => {
    if (item.level > 0) return item.widget.visible;
    const { byId, screen } = item.home;
    let widget: UIWidget | undefined = item.widget;
    for (let level = 0; widget && level <= MAX_LEVELS; level += 1) {
      if (!(ui?.screens.override(screen.id, widget)?.visible ?? widget.visible)) return false;
      widget = widget.parentWidgetId === null ? undefined : byId.get(widget.parentWidgetId);
    }
    return true;
  };

  /** Make a control at least 44 pixels to the touch. Where two would overlap they share the gap. */
  const placeHits = (placed: { item: View; rect: ResolvedRect }[]) => {
    const shown = placed.filter(({ item }) => item.hit && item.outer.style.display !== 'none');
    for (const { item, rect } of shown) {
      const across = Math.max(0, (TOUCH_SIZE - rect.width) / 2);
      const along = Math.max(0, (TOUCH_SIZE - rect.height) / 2);
      const grow = { left: across, right: across, top: along, bottom: along };
      for (const { item: other, rect: next } of shown) {
        if (other === item || (across === 0 && along === 0)) continue;
        const gapX = next.left >= rect.left + rect.width ? next.left - rect.left - rect.width : rect.left - next.left - next.width;
        const gapY = next.top >= rect.top + rect.height ? next.top - rect.top - rect.height : rect.top - next.top - next.height;
        if (gapX >= TOUCH_SIZE || gapY >= TOUCH_SIZE) continue;
        if (gapX >= 0 && gapX >= gapY) {
          const side = next.left > rect.left ? 'right' : 'left';
          grow[side] = Math.min(grow[side], gapX / 2);
        } else if (gapY >= 0) {
          const side = next.top > rect.top ? 'bottom' : 'top';
          grow[side] = Math.min(grow[side], gapY / 2);
        }
      }
      for (const side of ['left', 'right', 'top', 'bottom'] as const) item.hit!.style[side] = `${-grow[side]}px`;
    }
  };

  const layout = () => {
    const { clientWidth, clientHeight } = root;
    const area = {
      width: Math.max(0, clientWidth - insets.left - insets.right), height: Math.max(0, clientHeight - insets.top - insets.bottom),
    };
    scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.min(clientWidth / MADE_FOR.width, clientHeight / MADE_FOR.height)));
    for (const { safe, views, scrolls } of open) {
      Object.assign(safe.style, { left: `${insets.left}px`, top: `${insets.top}px`, width: `${area.width}px`, height: `${area.height}px` });
      const placed: { item: View; rect: ResolvedRect }[] = [];
      const places = new Map<HTMLElement, ResolvedRect>();
      for (const item of views.flatMap(withCells)) {
        const { widget, outer, grid } = item;
        const around = grid ? sizeOfCell(grid) : area;
        const constraints = normalizeConstraints(widget.constraints);
        const rect = resolveWidgetRect({
          ...widget,
          constraints: constraints && { ...constraints, offsetX: constraints.offsetX * scale, offsetY: constraints.offsetY * scale },
        }, around.width, around.height);
        if (isControl(widget) && outer.parentElement === safe) {
          rect.width = Math.min(rect.width, area.width);
          rect.height = Math.min(rect.height, area.height);
          rect.left = Math.max(0, Math.min(rect.left, area.width - rect.width));
          rect.top = Math.max(0, Math.min(rect.top, area.height - rect.height));
        }
        if (widget.type === 'scroll_view') places.set(scrolls.get(widget.id)!, rect);
        placed.push({ item, rect });
      }
      for (const { item, rect } of placed) {
        // On the screen a widget is where its author put it, also inside something that scrolls.
        const origin = places.get(item.outer.parentElement!);
        Object.assign(item.outer.style, {
          left: `${rect.left - (origin?.left ?? 0)}px`, top: `${rect.top - (origin?.top ?? 0)}px`, width: `${rect.width}px`, height: `${rect.height}px`,
        });
        style(item);
        item.fitted = 0;
        unfitted.add(item);
      }
      placeHits(placed.filter(({ item }) => item.level === 0));
    }
  };

  /** Find the size of each text that is new or longer, so that it fits its box. */
  const fit = () => {
    const isTooLarge = (item: View, size: number): boolean => {
      const box = item.widget.type === 'button' ? item.text!.parentElement!.parentElement! : item.face;
      const oneLine = size * readNumber(item.face.style.lineHeight, 1.2) * 1.5;
      const inner = item.text!.parentElement!;
      const height = item.widget.type === 'button' ? inner.scrollHeight : box.scrollHeight;
      return inner.scrollWidth > inner.clientWidth + 1 || box.scrollWidth > box.clientWidth + 1 || (height > box.clientHeight + 1 && height > oneLine);
    };
    const styleOf = (item: View): Fields => ({ ...item.widget.style, ...overrideOf(item)?.style });
    const waiting = [...unfitted].filter((item) => item.text !== null && !(item.isSmallest && item.fitted > 0));
    unfitted.clear();
    for (const item of waiting) {
      if (item.fitted === 0) {
        if (item.isSmallest) {
          applyStyle(item.face, styleOf(item), scale);
          Object.assign(item.face.style, { pointerEvents: '', overflowWrap: '' });
          if (item.widget.type === 'button') Object.assign(item.text!.parentElement!.style, { whiteSpace: '', textOverflow: '' });
        }
        item.isSmallest = false;
        item.face.style.fontSize = `${scaledSize(styleOf(item), scale)}px`;
      }
      item.fitted = Math.max(1, item.textLength);
    }
    // All are written before one is read, or the browser would lay out the page for each.
    let tooLarge = waiting.filter((item) => (item.widget.type === 'text' || item.widget.type === 'button')
      && isTooLarge(item, parseFloat(item.face.style.fontSize)))
      .map((item) => ({ item, low: minimumSize(styleOf(item)), high: parseFloat(item.face.style.fontSize), size: 0 }));
    for (let searching = tooLarge; searching.length > 0;) {
      for (const one of searching) {
        one.size = (one.low + one.high) / 2;
        one.item.face.style.fontSize = `${one.size}px`;
      }
      for (const [one, large] of searching.map((each) => [each, isTooLarge(each.item, each.size)] as const)) one[large ? 'high' : 'low'] = one.size;
      searching = searching.filter(({ low, high }) => high - low > 0.5);
    }
    for (const { item, low } of tooLarge) item.face.style.fontSize = `${low}px`;
    tooLarge = tooLarge.filter(({ item, low }) => isTooLarge(item, low));
    for (const { item } of tooLarge) {
      item.isSmallest = true;
      if (item.widget.type === 'text') Object.assign(item.face.style, { overflow: 'auto', pointerEvents: 'auto', overflowWrap: 'break-word' });
      // Cut, but one can see that it is. Its whole name is still read out.
      else Object.assign(item.text!.parentElement!.style, { whiteSpace: 'nowrap', textOverflow: 'ellipsis' });
    }
  };

  // --- Drawing ---------------------------------------------------------------

  const clear = () => {
    root.replaceChildren();
    open = [];
    allViews = [];
    allText = drawn = cursor = left = 0;
    unfitted.clear();
  };

  /** Make and remove what has opened and closed, and cells. Returns whether anything did. */
  const updateScreens = (): boolean => {
    const wanted = ui?.screens.open() ?? [];
    const kept = open.filter(({ screen }) => wanted.includes(screen));
    const isSame = kept.length === open.length && kept.length === wanted.length;
    if (!isSame) {
      const before = topMenu()?.element;
      forget(open.filter((item) => !kept.includes(item)).flatMap(({ views }) => views));
      open = wanted.map((screen) => kept.find((item) => item.screen === screen) ?? createScreen(screen));
      // In place, because an element that is moved loses the focus.
      for (const element of [...root.children]) if (!open.some((item) => item.element === element)) element.remove();
      open.forEach(({ element }, index) => { if (root.children[index] !== element) root.insertBefore(element, root.children[index] ?? null); });
      const menu = topMenu();
      const menuIndex = menu ? open.indexOf(menu) : 0;
      open.forEach(({ element }, index) => element.toggleAttribute('inert', index < menuIndex));
      menuHasChanged ||= menu?.element !== before;
    }
    let cellsChanged = false;
    for (const item of open.flatMap(({ views }) => views).flatMap(withCells)) {
      if (item.widget.type === 'grid' && updateCells(item)) cellsChanged = true;
    }
    if (isSame && !cellsChanged) return false;
    allViews = open.flatMap(({ views }) => views).flatMap(withCells);
    cursor = 0;
    return true;
  };
  let menuHasChanged = false;

  function draw(): void {
    frame = 0;
    const current = session.ui();
    if (current !== ui) {
      ui = current;
      clear();
      allowsImage = createImageCheck();
      menuHasChanged = true;
    }
    if (updateScreens()) layoutNeeded = true;
    if (layoutNeeded) {
      layoutNeeded = false;
      layout();
      left = allViews.length;
    }
    spentText = spentWidgets = 0;
    while (left > 0 && spentWidgets < MAX_WIDGETS_PER_FRAME && spentText < MAX_TEXT_PER_FRAME) {
      const item = allViews[cursor % allViews.length];
      cursor = (cursor + 1) % allViews.length;
      left -= 1;
      const display = isShown(item) ? 'block' : 'none';
      if (item.outer.style.display !== display) {
        item.outer.style.display = display;
        spentWidgets += 1;
      }
      if (display === 'none') continue;
      style(item);
      item.update?.();
    }
    fit();
    if (menuHasChanged) {
      menuHasChanged = false;
      input.menuChanged();
    }
    if (left > 0) request();
  }

  const onChange = () => {
    left = allViews.length;
    request();
  };
  // A click would take the keys from the game. Controls of a menu get the focus on their own.
  const keepFocus = (event: MouseEvent) => {
    const { scrollHeight, clientHeight, scrollWidth, clientWidth } = event.target as HTMLElement;
    // A scroll bar has to be left alone.
    if (scrollHeight <= clientHeight && scrollWidth <= clientWidth) event.preventDefault();
  };
  root.addEventListener('mousedown', keepFocus);
  const stopListening = session.onChange(onChange);
  const resized = new view.ResizeObserver(() => {
    layoutNeeded = true;
    request();
  });
  resized.observe(root);
  request();

  return {
    setInsets: (next) => {
      insets = next;
      layoutNeeded = true;
      request();
    },
    destroy: () => {
      destroyed = true;
      view.cancelAnimationFrame(frame);
      stopListening();
      resized.disconnect();
      root.removeEventListener('mousedown', keepFocus);
      input.destroy();
      clear();
    },
  };
}

/** What a grid without a template shows in a cell: the entry, or the name of a record. */
const plainCell = {
  id: 'cell', name: 'Cell', type: 'text', x: 0, y: 0, width: 100, height: 100, anchor: 'top_left', visible: true, interactable: false,
  parentWidgetId: null, children: [], config: { content: '{{value}}{{name}}', binding: null },
  style: { backgroundColor: null, padding: [4, 4, 4, 4], fontSize: 14, color: '#ffffff', textAlign: 'center', opacity: 1, lineHeight: 1.2 },
} as unknown as UIWidget;
