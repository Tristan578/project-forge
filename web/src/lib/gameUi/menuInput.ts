/**
 * Who gets the keys and taps while a game shows menus: focus, Tab and arrow keys inside a
 * menu, and the moment after it opens in which it does not react yet.
 */

/** How long after everything was lifted a menu that has just opened starts to react. */
export const MENU_WAIT_MS = 300;
/** A new press counts after this time also when something else is still held, or seems to be. */
export const MENU_HELD_MS = 1000;

export interface MenuInputHost {
  root: HTMLElement;
  /** What the game is drawn on, and gets its keys from. */
  game: HTMLElement;
  /** The element of the highest open menu. */
  menu: () => HTMLElement | null;
  /** The controls of an element that can be used now, in their order. */
  controls: (inside: HTMLElement) => HTMLElement[];
  /** Escape was pressed on something of the game's screens. Returns whether that did something. */
  escape: () => boolean;
  /** Whether the first menu, or the game, may take the focus from this element around the game. */
  mayTakeFocusAtStart?: ((element: Element) => boolean) | undefined;
  /** Whether a menu may take the focus from this element, which is not in the root. */
  mayTakeFocusFrom?: (element: Element) => boolean;
  /** What gets the focus in the menu, in place of its first control or the one that had it before. */
  startAt?: () => HTMLElement;
  /** Something above all menus has the keys now. */
  isCovered?: () => boolean;
}

export interface MenuInput {
  /** Another menu is the highest one now, or none, or a game has started. */
  menuChanged: (isStart: boolean) => void;
  /** Whether a press counts now. */
  accepts: () => boolean;
  destroy: () => void;
}

export function createMenuInput({ root, game, menu, controls, escape, mayTakeFocusAtStart, mayTakeFocusFrom, startAt, isCovered }: MenuInputHost): MenuInput {
  const page = root.ownerDocument;
  const view = page.defaultView!;
  /** Keys by their code, and fingers by their number. */
  const held = new Set<string | number>();
  let openedAt = 0;
  let waiting = false;
  let quietSince = 0;
  /** Where the focus was in each menu that another one covers. */
  const focusIn = new WeakMap<HTMLElement, HTMLElement>();
  let current: HTMLElement | null = null;

  const accepts = () => {
    if (waiting && held.size === 0 && performance.now() - quietSince >= MENU_WAIT_MS) waiting = false;
    return !waiting;
  };
  const press = (id: string | number) => {
    // First, because this press may be the first one that counts. What was held since before
    // the menu is not a press, and may never be reported as lifted.
    if (waiting && performance.now() - openedAt >= MENU_HELD_MS) waiting = false;
    accepts();
    held.add(id);
  };
  const lift = (id: string | number) => {
    if (held.delete(id) && held.size === 0) quietSince = performance.now();
  };
  const liftAll = () => { for (const id of [...held]) lift(id); };
  /** On a Mac, nothing is reported for a key that is lifted while Cmd is down. */
  const isMeta = (code: string) => code.startsWith('Meta') || code.startsWith('OS');

  /** Never from a control of the page around the game. */
  const mayMoveFocus = (isStart: boolean) => {
    const focused = page.activeElement;
    return focused === null || focused === page.body || focused === game || root.contains(focused)
      || (isStart && mayTakeFocusAtStart?.(focused) === true) || mayTakeFocusFrom?.(focused) === true;
  };
  const focus = (element: HTMLElement) => element.focus({ preventScroll: true });

  /** The next control in the direction of an arrow key, by where they are on the screen. */
  const nearest = (from: HTMLElement, key: string, all: HTMLElement[]): HTMLElement | undefined => {
    const middle = (element: HTMLElement) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    };
    const start = middle(from);
    const sideways = key === 'ArrowLeft' || key === 'ArrowRight';
    const sign = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
    const ahead = all.filter((element) => element !== from).map((element) => {
      const { x, y } = middle(element);
      const [along, across] = sideways ? [x - start.x, y - start.y] : [y - start.y, x - start.x];
      return { element, along: along * sign, distance: along * sign + 2 * Math.abs(across) };
    }).filter(({ along }) => along > 1);
    return ahead.sort((a, b) => a.distance - b.distance)[0]?.element;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!root.contains(event.target as Node) || isCovered?.()) return;
    if (event.key === 'Escape') {
      if (!event.repeat && escape()) event.preventDefault();
      return;
    }
    const button = (event.target as HTMLElement).closest('button');
    // A key that is held would press a button again and again.
    if (button && (event.key === 'Enter' || event.key === ' ') && (event.repeat || !accepts())) event.preventDefault();
    const inside = menu();
    if (!inside || !inside.contains(event.target as Node)) return;
    const all = controls(inside);
    const at = all.indexOf(event.target as HTMLElement);
    if (event.key === 'Tab') {
      event.preventDefault();
      const next = all[(at + (event.shiftKey ? -1 : 1) + all.length) % all.length] ?? inside;
      focus(at < 0 ? all[event.shiftKey ? all.length - 1 : 0] ?? inside : next);
    } else if (event.key.startsWith('Arrow') && !(event.target instanceof view.HTMLInputElement)) {
      // What Tab stops at and is no button is a list or a scroll view, and the browser scrolls it.
      if (at >= 0 && !button) return;
      event.preventDefault();
      // A key that is held to walk does not go through the menu.
      if (!accepts()) return;
      const next = at < 0 ? all[0] : nearest(all[at], event.key, all);
      if (next) focus(next);
    }
  };

  const listeners: [EventTarget, string, (event: never) => void][] = [
    [page, 'keydown', (event: KeyboardEvent) => { if (!event.repeat && (!event.metaKey || isMeta(event.code))) press(event.code); }],
    [page, 'keyup', (event: KeyboardEvent) => {
      lift(event.code);
      if (isMeta(event.code)) for (const id of [...held]) if (typeof id === 'string') lift(id);
    }],
    [page, 'pointerdown', (event: PointerEvent) => press(event.pointerId)],
    [page, 'pointerup', (event: PointerEvent) => lift(event.pointerId)],
    [page, 'pointercancel', (event: PointerEvent) => lift(event.pointerId)],
    // Not the blur of an element, which passes here as well.
    [view, 'blur', (event: Event) => { if (event.target === view) liftAll(); }],
  ];
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener as EventListener, true);
  root.addEventListener('keydown', onKeyDown);

  return {
    accepts,
    menuChanged: (isStart) => {
      const next = menu();
      const move = !isCovered?.() && mayMoveFocus(isStart);
      const focused = page.activeElement;
      if (current && focused instanceof view.HTMLElement && current.contains(focused)) focusIn.set(current, focused);
      current = next;
      if (next) {
        waiting = true;
        openedAt = quietSince = performance.now();
        // The mouse belongs to the menu now.
        if (page.pointerLockElement === game) page.exitPointerLock();
        if (!move) return;
        const before = focusIn.get(next);
        focus(startAt?.() ?? (before?.isConnected ? before : controls(next)[0] ?? next));
      } else {
        waiting = false;
        if (move) focus(game);
      }
    },
    destroy: () => {
      for (const [target, type, listener] of listeners) target.removeEventListener(type, listener as EventListener, true);
      root.removeEventListener('keydown', onKeyDown);
      if (root.contains(page.activeElement)) focus(game);
    },
  };
}
