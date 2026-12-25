/**
 * For a 28 px button in the 32 px top bar: 44 px for a finger, from the edge of the screen to a
 * little below the bar. On wide screens only where people touch, so that a mouse meets what it sees.
 */
export const TOUCH_AREA =
  'relative z-10 h-7 min-h-0 shrink-0 after:absolute after:inset-x-0 after:-top-0.5 after:-bottom-4 sm:after:hidden sm:pointer-coarse:after:block';
