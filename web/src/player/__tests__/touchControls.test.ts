/** The controls on a phone, with the fingers and the keys of the browser. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readTouchLayout, type TouchLayout } from '@/lib/play/touchLayout';
import { createTouchControls } from '../touchControls';

const key = (value: string) => ({ type: 'Key' as const, value });
const LAYOUT: TouchLayout = {
  stick: { up: [key('KeyW')], down: [key('KeyS')], left: [key('KeyA')], right: [key('KeyD')] },
  buttons: [{ label: 'Jump', key: key('Space') }, { label: 'Fire', key: { type: 'MouseButton', value: 'Right' } }, { label: 'Walk', key: key('KeyD') }],
};

let coarse = true;
let screens: { blockInput: boolean }[] | null = [];
let changed = () => {};
let end = () => {};
let heard: string[] = [];
const root = () => document.getElementById('touch')!;
const stick = () => document.querySelector<HTMLElement>('.stick')!;
const button = (label: string) => [...document.querySelectorAll<HTMLElement>('.button')].find(({ textContent }) => textContent === label)!;
const finger = (element: EventTarget, type: string, pointerId: number, x = 0, y = 0) =>
  element.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true }));
/** Middle at 64, 64. */
const push = (type: string, x: number, y: number, pointerId = 1) => finger(stick(), type, pointerId, 64 + x, 64 + y);
const hears = () => heard.splice(0);

function start(layout = LAYOUT) {
  end = createTouchControls({
    root: root(), game: document.querySelector('canvas')!, layout,
    session: {
      ui: () => screens && { screens: { open: () => screens } as never, state: { get: () => undefined } },
      onChange: (listener) => {
        changed = listener;
        return () => { changed = () => {}; };
      },
    },
  });
  vi.spyOn(document.querySelector('.stick') ?? root(), 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 128, height: 128 } as DOMRect);
}

beforeEach(() => {
  coarse = true;
  screens = [];
  heard = [];
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' && coarse }));
  Element.prototype.setPointerCapture = vi.fn();
  document.body.innerHTML = '<canvas></canvas><div id="touch" hidden></div>';
  const canvas = document.querySelector('canvas')!;
  for (const type of ['keydown', 'keyup'] as const) canvas.addEventListener(type, ({ code }) => heard.push(`${type} ${code}`));
  for (const type of ['pointerdown', 'pointerup'] as const) canvas.addEventListener(type, ({ button: which, pointerType }) => heard.push(`${type} ${pointerType} ${which}`));
});
afterEach(() => {
  end();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, 'setPointerCapture');
});

describe('the controls on the screen', () => {
  it('hold a key down for as long as a finger is on them', () => {
    start();
    expect(finger(button('Jump'), 'pointerdown', 1)).toBe(false);
    expect(hears()).toEqual(['keydown Space']);
    finger(button('Jump'), 'pointermove', 1);
    expect(hears()).toEqual([]);
    finger(button('Jump'), 'pointerup', 1);
    expect(hears()).toEqual(['keyup Space']);
    finger(button('Fire'), 'pointerdown', 1);
    finger(button('Fire'), 'pointercancel', 1);
    expect(hears()).toEqual(['pointerdown mouse 2', 'pointerup mouse 2']);
  });

  it('walk in eight directions, and stop in the middle', () => {
    start();
    push('pointerdown', 2, 2);
    expect(hears()).toEqual([]);
    push('pointermove', 60, 5);
    expect(hears()).toEqual(['keydown KeyD']);
    push('pointermove', 40, -40);
    expect(hears()).toEqual(['keydown KeyW']);
    push('pointermove', -300, 0);
    expect(hears()).toEqual(['keydown KeyA', 'keyup KeyD', 'keyup KeyW']);
    push('pointermove', 0, 1);
    expect(hears()).toEqual(['keyup KeyA']);
    push('pointermove', 0, 50);
    push('pointerup', 0, 50);
    expect(hears()).toEqual(['keydown KeyS', 'keyup KeyS']);
  });

  it('work with several fingers, each with its own control', () => {
    start();
    push('pointerdown', 60, 0, 1);
    finger(button('Jump'), 'pointerdown', 2);
    // A second finger on the stick, and one that slides over from a button, are not its own.
    push('pointerdown', -60, 0, 3);
    push('pointermove', -60, 0, 2);
    push('pointerup', -60, 0, 3);
    expect(hears()).toEqual(['keydown KeyD', 'keydown Space']);
    // Two controls with one key: it is up once both are.
    finger(button('Walk'), 'pointerdown', 4);
    push('pointerup', 60, 0, 1);
    expect(hears()).toEqual([]);
    finger(button('Walk'), 'pointerup', 4);
    finger(button('Jump'), 'pointerup', 2);
    expect(hears()).toEqual(['keyup KeyD', 'keyup Space']);
  });

  it('go away and let go of everything while a menu is open, and when the game ends', () => {
    start();
    expect(root().hidden).toBe(false);
    push('pointerdown', 0, -60);
    finger(button('Jump'), 'pointerdown', 2);
    hears();
    screens = [{ blockInput: false }];
    changed();
    expect(root().hidden).toBe(false);
    screens = [{ blockInput: false }, { blockInput: true }];
    changed();
    expect(root().hidden).toBe(true);
    expect(hears()).toEqual(['keyup KeyW', 'keyup Space']);
    // The finger that is still there does nothing until it presses again.
    screens = [];
    changed();
    push('pointermove', 60, 0);
    expect(hears()).toEqual([]);
    screens = null;
    changed();
    expect(root().hidden).toBe(true);
    end();
    expect(root().children).toHaveLength(0);
  });

  it('do not appear with a mouse or a keyboard alone, and do on a laptop once its screen is touched', () => {
    coarse = false;
    start();
    changed();
    window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
    expect(root().hidden).toBe(true);
    window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }));
    expect(root().hidden).toBe(false);
  });

  it('show the name of an action as text', () => {
    const name = '<img src=x>';
    start(readTouchLayout({
      inputBindings: { actions: { [name]: { actionType: { type: 'Digital' }, sources: [key('KeyE')] } } },
      entities: [{ entityId: 'a', scriptData: { enabled: true, source: `forge.input.isPressed("${name}")` } }],
    })!);
    expect(document.querySelector('.stick, img')).toBeNull();
    expect(document.querySelector('.button')!.textContent).toBe('Img src x');
  });
});
