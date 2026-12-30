/**
 * A stick and buttons for a game that is played on a phone (#10632).
 *
 * They hold down the keys that the author bound to the actions of the game, on the element
 * that the engine listens to. So every part of the game gets them like keys, and each
 * control follows a finger of its own.
 */
import type { GameSession } from '@/lib/gameSession/gameSession';
import type { StickDirection, TouchKey, TouchLayout } from '@/lib/play/touchLayout';

/** How far from its middle the stick reacts, as a part of its size. */
const DEAD_ZONE = 0.12;
/** A direction counts within 67.5 degrees of it, so that there are eight. */
const DIAGONAL = Math.sin(Math.PI / 8);

export interface TouchControlsHost {
  root: HTMLElement;
  /** What the engine draws on, and gets its keys from. */
  game: HTMLElement;
  layout: TouchLayout;
  session: Pick<GameSession, 'ui' | 'onChange'>;
}

/** @returns Ends the controls, and lifts what they hold. */
export function createTouchControls({ root, game, layout, session }: TouchControlsHost): () => void {
  /** How many controls hold each key. Two can share one. */
  const holders = new Map<string, number>();
  /** Lets go of each control. */
  const releases: (() => void)[] = [];
  let isTouch = window.matchMedia('(pointer: coarse)').matches;

  const send = ({ type, value }: TouchKey, isDown: boolean) => {
    const common = { bubbles: true, cancelable: true };
    if (type === 'Key') {
      game.dispatchEvent(new KeyboardEvent(isDown ? 'keydown' : 'keyup', { ...common, code: value, key: value }));
      return;
    }
    const { left, top, width, height } = game.getBoundingClientRect();
    const button = { Left: 0, Middle: 1, Right: 2 }[value] ?? 0;
    game.dispatchEvent(new PointerEvent(isDown ? 'pointerdown' : 'pointerup', {
      ...common, pointerType: 'mouse', button, clientX: left + width / 2, clientY: top + height / 2,
    }));
  };
  const hold = (key: TouchKey, isDown: boolean) => {
    const before = holders.get(key.value) ?? 0;
    const now = before + (isDown ? 1 : -1);
    holders.set(key.value, now);
    if ((before === 0) !== (now === 0)) send(key, isDown);
  };

  /** Give an element to the first finger on it. `follow` is told where that is, and `null` once it has gone. */
  const watch = (element: HTMLElement, follow: (at: PointerEvent | null) => void) => {
    let finger: number | null = null;
    const release = () => {
      if (finger === null) return;
      finger = null;
      element.classList.remove('held');
      follow(null);
    };
    releases.push(release);
    element.addEventListener('pointerdown', (event) => {
      // Not the focus, which stays on the game.
      event.preventDefault();
      if (finger !== null) return;
      finger = event.pointerId;
      element.classList.add('held');
      element.setPointerCapture(finger);
      follow(event);
    });
    element.addEventListener('pointermove', (event) => { if (event.pointerId === finger) follow(event); });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      element.addEventListener(type, (event) => { if (event.pointerId === finger) release(); });
    }
    element.addEventListener('contextmenu', (event) => event.preventDefault());
  };

  const make = (className: string, parent: HTMLElement, label = '') => {
    const element = document.createElement('div');
    element.className = className;
    element.textContent = label;
    parent.append(element);
    return element;
  };

  if (layout.stick) {
    const keys = layout.stick;
    const stick = make('stick', root);
    const knob = make('knob', stick);
    let held: TouchKey[] = [];
    watch(stick, (at) => {
      const { left, top, width } = stick.getBoundingClientRect();
      const [x, y] = at ? [at.clientX - left - width / 2, at.clientY - top - width / 2] : [0, 0];
      const length = Math.hypot(x, y);
      const directions: StickDirection[] = [];
      if (length > width * DEAD_ZONE) {
        if (Math.abs(x) > length * DIAGONAL) directions.push(x > 0 ? 'right' : 'left');
        if (Math.abs(y) > length * DIAGONAL) directions.push(y > 0 ? 'down' : 'up');
      }
      const next = directions.flatMap((direction) => keys[direction]);
      for (const key of next) if (!held.includes(key)) hold(key, true);
      for (const key of held) if (!next.includes(key)) hold(key, false);
      held = next;
      const reach = Math.min(1, width / 2 / (length || 1));
      knob.style.transform = `translate(${x * reach}px, ${y * reach}px)`;
    });
  }
  if (layout.buttons.length > 0) {
    const group = make('buttons', root);
    for (const { label, key } of layout.buttons) {
      let isHeld = false;
      watch(make('button', group, label), (at) => {
        if (isHeld === (at !== null)) return;
        isHeld = !isHeld;
        hold(key, isHeld);
      });
    }
  }

  const update = () => {
    const ui = session.ui();
    // A menu has the keys and taps while it is open.
    root.hidden = !isTouch || ui === null || ui.screens.open().some(({ blockInput }) => blockInput);
    if (root.hidden) for (const release of releases) release();
  };
  /** A laptop with a touch screen shows them once it is touched. */
  const onTouch = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || isTouch) return;
    isTouch = true;
    update();
  };
  window.addEventListener('pointerdown', onTouch, true);
  const stopFollowing = session.onChange(update);
  update();

  return () => {
    window.removeEventListener('pointerdown', onTouch, true);
    stopFollowing();
    for (const release of releases) release();
    root.replaceChildren();
    root.hidden = true;
  };
}
