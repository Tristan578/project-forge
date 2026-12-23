/**
 * What the player draws over the game: the HUD of its scripts, the win message and the
 * reason why it stopped. The same look as in the editor (`CanvasArea.tsx`).
 *
 * Everything a creator wrote is set as text or as one style property, never as markup.
 */
import type { HudElement } from '@/stores/slices/types';

const byId = (id: string) => document.getElementById(id) as HTMLElement;

/** What is seen is in index.html, and hidden from screen readers. */
export const LOADING = 'Loading game...';
export const STARTED = 'The game has started.';

export interface Screen {
  hud: (elements: readonly HudElement[]) => void;
  won: (won: boolean) => void;
  /** Name the objects whose scripts were stopped while the game goes on. */
  scriptsStopped: (names: readonly string[]) => void;
  /** Cover the game while something loads. */
  loading: (loading: boolean) => void;
  /** Tell a screen reader what happens. Saying the same again is not heard. */
  say: (text: string) => void;
  /** Cover the game with a message and a button that starts it again, or uncover it with `null`. */
  stopped: (message: string | null) => void;
}

/** A visitor who is still pressing keys for the game must not answer the message with them. */
const IGNORE_KEYS_MS = 1000;

export function createScreen(onPlayAgain: () => void): Screen {
  const [hud, win, winAgain, notice, noticeText, noticeAgain, busy, status, stopped, reason, again] =
    ['hud', 'win', 'win-again', 'notice', 'notice-text', 'notice-again', 'busy', 'status', 'stopped', 'stopped-reason', 'again'].map(byId);
  let shownAt = -Infinity;
  winAgain.addEventListener('click', onPlayAgain);
  noticeAgain.addEventListener('click', onPlayAgain);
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
      win.textContent = won ? 'You Win!' : '';
      winAgain.hidden = !won;
    },
    scriptsStopped: (names) => {
      notice.hidden = names.length === 0;
      const which = names.length === 1
        ? `The script of "${names[0].slice(0, 60)}" was stopped, because it`
        : `The scripts of ${names.length} objects were stopped, because they`;
      noticeText.textContent = names.length === 0 ? '' : `${which} took too long. The game may not work as it should.`;
      if (names.length > 0) status.textContent = noticeText.textContent;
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
