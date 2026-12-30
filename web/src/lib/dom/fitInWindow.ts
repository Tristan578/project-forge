/** Between a menu and the lower edge of the window. */
const GAP_PX = 8;
/** Two or three entries. With less room, whatever the menu is in has to scroll. */
const MIN_HEIGHT_PX = 96;

/**
 * Use it as the `ref` of a menu that opens downwards. The menu ends inside the window and scrolls
 * there, instead of going on below its edge where nobody can reach it (#10790). The browser keeps
 * the entry that has the focus in view.
 */
export function fitInWindow(menu: HTMLElement | null): (() => void) | undefined {
  return limitHeight(menu, ({ top }) => window.innerHeight - top);
}

/** The same for a menu that opens upwards. */
export function fitInWindowAbove(menu: HTMLElement | null): (() => void) | undefined {
  return limitHeight(menu, ({ bottom }) => bottom);
}

function limitHeight(menu: HTMLElement | null, space: (box: DOMRect) => number): (() => void) | undefined {
  if (!menu) return undefined;
  const fit = () => {
    const room = space(menu.getBoundingClientRect()) - GAP_PX;
    menu.style.maxHeight = `${Math.max(MIN_HEIGHT_PX, Math.floor(room))}px`;
  };
  menu.style.overflowY = 'auto';
  menu.style.overscrollBehavior = 'contain';
  fit();
  window.addEventListener('resize', fit);
  return () => window.removeEventListener('resize', fit);
}
