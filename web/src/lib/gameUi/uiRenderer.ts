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
import { applyStyle, MIN_TEXT, safeColor, transformOf } from './safeStyle';
import { fitTexts } from './textFit';
import { configOf, fill, isControl, withCells, type Fields, type OpenScreen, type View } from './uiViews';
import {
  boundValue, canRead, canWrite, isBinding, MAX_DRAWN_TEXT, readNumber, untransformValue,
  type Entry, type Lookup, type StateValue,
} from './values';
import { createMakers } from './widgetMakers';
import { controlValue, isOn, showsHealth } from './widgetValues';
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
  /**
   * When the game starts, a menu, or the game when none is open, takes the focus. Whether it
   * may take it from this element around the game. Later it takes it from none.
   */
  mayTakeFocusAtStart?: (element: Element) => boolean;
  /** The page has more than the game, and screen readers must not leave that out while a menu is open. */
  hasPageAround?: boolean;
  /**
   * Show the screens to their author instead: at the size that they have in the game, with
   * nothing that works, and a press selects a widget.
   */
  design?: { select: (widgetId: string) => void; selected: () => string | null };
}

/** Something on a screen that is hard to use at this size. */
export interface TooSmall {
  widgetId: string;
  name: string;
  what: 'control' | 'text';
  /** In pixels: the smaller side of a control, or the size of the text. */
  size: number;
}

export interface UiRenderer {
  /** The parts of the game area that a notch or a rounded corner covers. */
  setInsets: (insets: Insets) => void;
  /** Tell the author what is too small to tap or to read, now and after each change. `null` ends it. */
  watchSizes: (listener: ((found: TooSmall[]) => void) | null) => void;
  destroy: () => void;
}

export function createUiRenderer({
  root, game, session, escape, mayTakeFocusAtStart, hasPageAround = false, design,
}: UiRendererHost): UiRenderer {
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
  let sizes: ((found: TooSmall[]) => void) | null = null;
  let lastSizes = '';

  const make = (tag: string, css: Partial<CSSStyleDeclaration> = {}): HTMLElement => {
    const element = page.createElement(tag);
    Object.assign(element.style, css);
    return element;
  };

  const topMenu = () => open.findLast(({ screen }) => screen.blockInput) ?? null;
  const isUsable = (item: View) => item.control !== null && !(item.control as HTMLButtonElement).disabled && item.outer.style.display !== 'none';
  const scrolls = (element: Element | null | undefined): element is HTMLElement =>
    element instanceof view.HTMLElement && (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth);
  /** What Tab stops at: the controls, and what can be scrolled. */
  const stopOf = (item: View): HTMLElement | null => {
    if (isUsable(item)) return item.control;
    const area = item.widget.type === 'scroll_view' ? item.face.firstElementChild : item.widget.type === 'grid' ? item.face : null;
    return scrolls(area) && item.outer.style.display !== 'none' ? area : null;
  };
  const input = design ? null : createMenuInput({
    root, game, mayTakeFocusAtStart,
    menu: () => topMenu()?.element ?? null,
    controls: (inside) => (open.find(({ element }) => element === inside)?.views ?? []).flatMap(withCells).map(stopOf).filter((stop) => stop !== null),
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
      if (!input?.accepts()) return;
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
    if (widget.type !== 'slider') control?.addEventListener('click', () => { if (input?.accepts()) act(item); });
  };

  // --- Making the elements ---------------------------------------------------

  const canUse = ({ widget }: View): boolean => {
    if (!widget.interactable) return false;
    const { valueBinding } = configOf(widget);
    return widget.type === 'button' || !isBinding(valueBinding) || canWrite(valueBinding);
  };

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

  /** Whether a widget has to be drawn, because this is not what it shows already. */
  const isNew = (item: View, shown: unknown): boolean => {
    if (item.shown === shown) return false;
    item.shown = shown;
    spentWidgets += 1;
    return true;
  };

  const sizeOfCell = (grid: View) => {
    const { cellWidth, cellHeight } = configOf(grid.widget);
    const size = (value: unknown) => Math.max(1, Math.min(2000, readNumber(value, 64))) * scale;
    return { width: size(cellWidth), height: size(cellHeight) };
  };

  /** What a script changed in a widget. It cannot name one in a cell. */
  const overrideOf = ({ home, widget, level }: View) => (level === 0 ? ui?.screens.override(home.screen.id, widget) : undefined);
  const textOverride = (item: View) => overrideOf(item)?.text?.slice(0, textLimit(item));
  const makers = createMakers({
    page, make, accepts: () => input?.accepts() ?? false, change, canUse, shownValue, setText, textLimit, textOverride, isNew,
    report: session.report, allowsImage: (src) => allowsImage(src), isDesign: design !== undefined,
  });
  const isFull = () => {
    if (drawn < MAX_DRAWN) return false;
    session.report(`Menus and HUDs show up to ${MAX_DRAWN.toLocaleString('en')} widgets and cells at once. The others are left out.`);
    return true;
  };

  /** One widget, or `null` when it cannot be drawn. */
  const createView = (home: OpenScreen, widget: UIWidget, lookup: Lookup, grid: View | null = null): View | null => {
    const level = grid ? grid.level + 1 : 0;
    const maker = makers[widget.type];
    if (!maker) {
      if (widget.type === 'minimap') session.report('Minimaps are not shown in Play or in published games yet.');
      return null;
    }
    if (isFull() || level > MAX_LEVELS) return null;
    drawn += 1;
    const isButton = widget.type === 'button' || widget.type === 'toggle';
    const outer = make(isButton ? 'button' : 'div', {
      position: 'absolute', margin: '0', padding: '0', border: '0', background: 'none', boxSizing: 'border-box', font: 'inherit',
      transformOrigin: 'top left', pointerEvents: 'none', touchAction: 'manipulation', userSelect: 'none', outline: 'none',
    });
    const item: View = {
      widget, home, grid, outer, face: make('div', { ...fill }), lookup, control: null, hit: null, reach: [0, 0], text: null, textLength: 0, fitted: 0, isSmallest: false,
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
      if (!design) watch(item, hit);
    }
    if (design && level === 0) {
      Object.assign(outer.style, { pointerEvents: 'auto', cursor: 'pointer' });
      // The author has to reach a button too that is turned off in the game.
      if (item.control) (item.control as HTMLButtonElement).disabled = false;
      if (item.hit) item.hit.style.pointerEvents = 'none';
      outer.addEventListener('click', () => design.select(widget.id));
    }
    item.update = maker(item, configOf(widget));
    return item;
  };

  /** The entry of a list, for the cell that shows it. Its own fields come before the state. */
  const inEntry = (entry: Entry, outside: Lookup): Lookup => (key) =>
    (typeof entry === 'object' && Object.hasOwn(entry, key) ? entry[key] : key === 'value' && typeof entry !== 'object' ? entry : outside(key));
  const entriesOf = (item: View): Entry[] | null => {
    const { itemBinding } = configOf(item.widget);
    if (!isBinding(itemBinding) || design) return null;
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
      drawn -= 1 + (item.cells?.drawn ?? 0);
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
    const cells = { count, views, drawn: 0 };
    grid.cells = cells;
    const bound = entriesOf(grid) !== null;
    const template = configOf(grid.widget).cellTemplate as UIWidget | null | undefined;
    const widget = template ?? (bound ? plainCell : null);
    for (let index = 0; index < count && !isFull(); index += 1) {
      // An empty one is an element as well.
      drawn += 1;
      cells.drawn += 1;
      const cell = make('div', { position: 'relative', backgroundColor: 'rgba(255, 255, 255, 0.08)', borderRadius: '4px', overflow: 'hidden' });
      // Read again each time, because the list can change while it is as long as before.
      const lookup: Lookup = (key) => {
        const entry = bound ? entriesOf(grid)?.[index] : undefined;
        return entry === undefined ? grid.lookup(key) : inEntry(entry, grid.lookup)(key);
      };
      const item = widget && createView(grid.home, widget, lookup, grid);
      grid.face.append(cell);
      if (!item) continue;
      cell.append(item.outer);
      views.push(item);
      if (item.widget.type === 'grid') updateCells(item);
    }
    return true;
  };

  const createScreen = (screen: UIScreen): OpenScreen => {
    const element = make('div', { ...fill, backgroundColor: safeColor(screen.backgroundColor), pointerEvents: screen.blockInput && !design ? 'auto' : 'none', outline: 'none' });
    element.setAttribute('role', screen.blockInput ? 'dialog' : 'group');
    if (screen.blockInput && !hasPageAround) element.setAttribute('aria-modal', 'true');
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
    if (!design && showsHealth(item.widget) && item.lookup('health') === undefined) return false;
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
      item.reach = [rect.width + grow.left + grow.right, rect.height + grow.top + grow.bottom];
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
        item.reach = [rect.width, rect.height];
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

  /** What a finger misses, or the eye. Half a pixel is a rounding, and no difference. */
  const findTooSmall = (): TooSmall[] => {
    const found = new Map<string, TooSmall>();
    for (const item of allViews) {
      if (item.outer.style.display === 'none') continue;
      const { id: widgetId, name } = item.widget;
      const add = (what: TooSmall['what'], size: number) => found.set(`${what} ${widgetId}`, { widgetId, name, what, size: Math.floor(size) });
      if (item.control && canUse(item) && Math.min(...item.reach) < TOUCH_SIZE - 0.5) add('control', Math.min(...item.reach));
      const size = parseFloat(item.face.style.fontSize);
      if (item.text && item.text.data.trim() !== '' && size < MIN_TEXT) add('text', size);
    }
    return [...found.values()];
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
      open.forEach(({ element }, index) => element.toggleAttribute('inert', !design && index < menuIndex));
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
    if (design) {
      for (const { outer, widget, level } of allViews) {
        if (level === 0) outer.style.outline = widget.id === design.selected() ? '2px solid #3b82f6' : '1px dotted rgba(255, 255, 255, 0.3)';
      }
    }
    const fitting = [...unfitted];
    unfitted.clear();
    fitTexts(fitting, scale, (item) => ({ ...item.widget.style, ...overrideOf(item)?.style }));
    for (const { widget, face } of allViews) {
      const area = widget.type === 'scroll_view' ? face.firstElementChild as HTMLElement : widget.type === 'grid' ? face : null;
      if (area && !design) area.tabIndex = scrolls(area) ? 0 : -1;
    }
    if (menuHasChanged) {
      menuHasChanged = false;
      input?.menuChanged();
    }
    if (left > 0) return request();
    if (!sizes) return;
    const found = findTooSmall();
    if (JSON.stringify(found) === lastSizes) return;
    lastSizes = JSON.stringify(found);
    sizes(found);
  }

  const onChange = () => {
    left = allViews.length;
    request();
  };
  // A click would take the keys from the game. Controls of a menu get the focus on their own.
  const keepFocus = (event: MouseEvent) => {
    // A scroll bar has to be left alone.
    if (!scrolls(event.target as Element)) event.preventDefault();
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
    watchSizes: (listener) => {
      sizes = listener;
      lastSizes = '';
      request();
    },
    destroy: () => {
      destroyed = true;
      view.cancelAnimationFrame(frame);
      stopListening();
      resized.disconnect();
      root.removeEventListener('mousedown', keepFocus);
      input?.destroy();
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
