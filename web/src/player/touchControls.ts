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

/** Between the controls and the HUD, in pixels. */
const HUD_GAP = 8;
/** Scripts change the HUD at any time, and a phone is turned. */
const LOOK_AT_HUD_MS = 250;
/** The game's HUD, and what we show at the bottom: messages, and in an exported game the badge. */
const HUD = '#hud > div, #ui [role="group"] > div > *, #notice, #no-scripts, #forge-branding';

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

/** How far up `box` has to go to be clear of `others`, or 0 when there is no room below `ceiling`. */
export function liftOver(box: Box, others: readonly Box[], ceiling: number): number {
  let lift = 0;
  // From the lowest up, so that what it was lifted over stays below it.
  for (const { left, right, top, bottom } of [...others].sort((a, b) => b.top - a.top)) {
    if (left < box.right && right > box.left && top < box.bottom - lift && bottom > box.top - lift) lift = box.bottom - top + HUD_GAP;
  }
  return box.top - lift < ceiling ? 0 : lift;
}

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
  let looking: ReturnType<typeof setInterval> | undefined;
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

  root.style.setProperty('--size', `${layout.look.size}px`);
  root.style.opacity = String(layout.look.opacity);
  root.classList.toggle('mirrored', layout.look.stick === 'right');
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

  const groups = ([...root.children] as HTMLElement[]).map((element) => ({ element, lift: 0 }));
  /** Move the controls up to where the HUD leaves room. What is drawn all over the game is no reason. */
  const keepClear = () => {
    // Not from under a finger.
    if (root.querySelector('.held')) return;
    const area = root.getBoundingClientRect();
    const hud = [...document.querySelectorAll(HUD)].map((element) => element.getBoundingClientRect())
      .filter(({ width, height }) => width > 0 && height > 0 && (width < area.width / 2 || height < area.height / 2));
    for (const group of groups) {
      const { left, right, top, bottom } = group.element.getBoundingClientRect();
      group.lift = liftOver({ left, right, top: top + group.lift, bottom: bottom + group.lift }, hud, area.top);
      group.element.style.transform = `translateY(${-group.lift}px)`;
    }
  };

  const update = () => {
    const ui = session.ui();
    // A menu has the keys and taps while it is open.
    root.hidden = !isTouch || ui === null || ui.screens.open().some(({ blockInput }) => blockInput);
    if (!root.hidden) {
      looking ??= setInterval(keepClear, LOOK_AT_HUD_MS);
      return;
    }
    clearInterval(looking);
    looking = undefined;
    for (const release of releases) release();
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
    clearInterval(looking);
    for (const release of releases) release();
    root.replaceChildren();
    root.hidden = true;
  };
}
