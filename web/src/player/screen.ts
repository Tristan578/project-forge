/**
 * What the player draws over the game: the HUD of its scripts, the win message and the
 * reason why it stopped. The same look as in the editor (`CanvasArea.tsx`).
 *
 * Everything a creator wrote is set as text or as one style property, never as markup.
 */
import { MENU_WAIT_MS } from '@/lib/gameUi/menuInput';
import { DEFAULT_TRANSITION, MAX_TRANSITION_MS } from '@/lib/scenes/sceneTransition';
import type { HudElement, SceneTransitionConfig } from '@/stores/slices/types';

const byId = (id: string) => document.getElementById(id) as HTMLElement;

/** What is seen is in index.html, and hidden from screen readers. */
export const LOADING = 'Loading game...';
export const STARTED = 'The game has started.';

export interface Screen {
  hud: (elements: readonly HudElement[]) => void;
  won: (won: boolean) => void;
  /** Name the objects whose scripts were stopped while the game goes on. */
  scriptsStopped: (names: readonly string[]) => void;
  /** Tell the visitor about a problem while the game goes on. */
  notice: (text: string) => void;
  /** Cover the game for the change to another scene. Resolves when it is covered. */
  cover: (transition: Partial<SceneTransitionConfig>) => Promise<void>;
  /** Show the game again, the way it was covered or at once. */
  uncover: (atOnce?: boolean) => void;
  /** Cover the game while something loads. */
  loading: (loading: boolean) => void;
  /** Tell a screen reader what happens. Saying the same again is not heard. */
  say: (text: string) => void;
  /** Cover the game with a message and a button that starts it again, or uncover it with `null`. */
  stopped: (message: string | null) => void;
}

/** A visitor who is still pressing keys for the game must not answer the message with them. */
const IGNORE_KEYS_MS = 1000;

/** Where a wipe begins, and where it leaves the game. */
const WIPES = {
  left: ['inset(0 100% 0 0)', 'inset(0 0 0 100%)'],
  right: ['inset(0 0 0 100%)', 'inset(0 100% 0 0)'],
  up: ['inset(100% 0 0 0)', 'inset(0 0 100% 0)'],
  down: ['inset(0 0 100% 0)', 'inset(100% 0 0 0)'],
};

export function createScreen(onPlayAgain: () => void): Screen {
  const [hud, win, winAgain, notice, noticeText, noticeAgain, noticeClose, busy, status, stopped, reason, again] =
    ['hud', 'win', 'win-again', 'notice', 'notice-text', 'notice-again', 'notice-close', 'busy', 'status', 'stopped', 'stopped-reason', 'again'].map(byId);
  let shownAt = -Infinity;
  let wonAt = -Infinity;
  /** Games in which a part was stopped. */
  let slowGames = 0;
  const showNotice = (text: string) => {
    noticeText.textContent = text;
    notice.hidden = false;
    status.textContent = text;
  };
  const cover = byId('cover');
  /** What the cover looks like before and after, and how it moves between. */
  let hiddenStyle: Partial<CSSStyleDeclaration> = {};
  let half = 0;
  let coverTimer: ReturnType<typeof setTimeout> | undefined;
  noticeAgain.addEventListener('click', onPlayAgain);
  // Until another part stops.
  noticeClose.addEventListener('click', () => { notice.hidden = true; });
  // Not for a press that was meant for the game.
  winAgain.addEventListener('click', () => { if (performance.now() - wonAt >= MENU_WAIT_MS) onPlayAgain(); });
  again.addEventListener('click', (event) => {
    // A click that no pointer made comes from a key, and has no count.
    if (event.detail === 0 && performance.now() - shownAt < IGNORE_KEYS_MS) return;
    onPlayAgain();
  });
  // A key that is held down since the game repeats for longer than that.
  again.addEventListener('keydown', (event) => { if (event.repeat) event.preventDefault(); });
  return {
    hud: (elements) => {
      hud.replaceChildren(...elements.filter(({ visible }) => visible).map(({ text, x, y, fontSize, color }) => {
        const element = document.createElement('div');
        element.textContent = text;
        element.style.left = `${x}%`;
        element.style.top = `${y}%`;
        element.style.fontSize = `${fontSize && fontSize > 0 ? fontSize : 24}px`;
        // One that is not a colour leaves the white of the stylesheet.
        if (color !== undefined) element.style.color = color;
        return element;
      }));
    },
    won: (won) => {
      // A screen reader would say the same text again.
      if (winAgain.hidden === !won) return;
      win.textContent = won ? 'You Win!' : '';
      winAgain.hidden = !won;
      if (won) wonAt = performance.now();
    },
    scriptsStopped: (names) => {
      if (names.length === 0) {
        notice.hidden = true;
        noticeText.textContent = '';
        return;
      }
      if (names.length === 1) slowGames += 1;
      const what = names.length === 1 ? `A part of this game ("${names[0]}") was too slow and has stopped.` : `${names.length} parts of this game were too slow and have stopped.`;
      showNotice(`${what} The game may not work as it should.${slowGames > 1 ? ' It may run better on another device.' : ''}`);
    },
    notice: showNotice,
    cover: async (transition) => {
      const { type, duration, color, easing, direction = 'left' } = { ...DEFAULT_TRANSITION, ...transition };
      half = type === 'instant' ? 0 : Math.min(duration, MAX_TRANSITION_MS) / 2;
      const isWipe = type === 'wipe' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
      hiddenStyle = isWipe ? { clipPath: WIPES[direction][1] } : { opacity: '0' };
      clearTimeout(coverTimer);
      // One that is not a colour leaves the black of the stylesheet.
      Object.assign(cover.style, { backgroundColor: '', transition: 'none', opacity: '1', clipPath: 'inset(0)', ...(isWipe ? { clipPath: WIPES[direction][0] } : hiddenStyle) });
      cover.style.backgroundColor = color;
      cover.hidden = false;
      // Without a layout in between, the browser sees only the end.
      cover.getBoundingClientRect();
      Object.assign(cover.style, { transition: `opacity ${half}ms ${easing}, clip-path ${half}ms ${easing}`, opacity: '1', clipPath: 'inset(0)' });
      if (half > 0) await new Promise((resolve) => { setTimeout(resolve, half); });
    },
    uncover: (atOnce = false) => {
      if (cover.hidden) return;
      Object.assign(cover.style, hiddenStyle);
      clearTimeout(coverTimer);
      if (atOnce || half === 0) cover.hidden = true;
      else coverTimer = setTimeout(() => { cover.hidden = true; }, half);
    },
    loading: (loading) => { busy.hidden = !loading; },
    say: (text) => { status.textContent = text; },
    stopped: (message) => {
      stopped.hidden = message === null;
      reason.textContent = message ?? '';
      if (message === null) return;
      shownAt = performance.now();
      again.focus();
    },
  };
}
