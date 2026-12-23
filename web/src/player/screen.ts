/**
 * What the player draws over the game: the HUD of its scripts, the win message and the
 * reason why it stopped. The same look as in the editor (`CanvasArea.tsx`).
 *
 * Everything a creator wrote is set as text or as one style property, never as markup.
 */
import type { HudElement } from '@/stores/slices/types';

const byId = (id: string) => document.getElementById(id) as HTMLElement;

export interface Screen {
  hud: (elements: readonly HudElement[]) => void;
  won: (won: boolean) => void;
  /** Cover the game with a message and a button that starts it again, or uncover it with `null`. */
  stopped: (message: string | null) => void;
}

export function createScreen(onPlayAgain: () => void): Screen {
  const [hud, win, stopped, reason, again] = ['hud', 'win', 'stopped', 'stopped-reason', 'again'].map(byId);
  again.addEventListener('click', onPlayAgain);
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
    won: (won) => { win.textContent = won ? 'You Win!' : ''; },
    stopped: (message) => {
      stopped.hidden = message === null;
      reason.textContent = message ?? '';
      if (message !== null) again.focus();
    },
  };
}
