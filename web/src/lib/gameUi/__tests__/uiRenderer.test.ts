// @vitest-environment jsdom
/** The screens of a real session in a page without layout. Sizes and real input are in the browser tests. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameSession, type GameSession } from '@/lib/gameSession/gameSession';
import { createWidget } from '@/stores/uiBuilderPresets';
import type { UIScreen, UIWidget, WidgetType } from '@/stores/uiBuilderTypes';
import { MAX_DRAWN, MAX_WIDGETS_PER_FRAME } from '../limits';
import { setPlayerHealth } from '@/lib/gameSession/playerHealth';
import { MENU_HELD_MS, MENU_WAIT_MS } from '../menuInput';
import { createUiRenderer, type UiRenderer } from '../uiRenderer';

const read = (stateKey: string, direction = 'read_write') => ({ stateKey, direction, transform: null });
const widget = (id: string, type: WidgetType, config: object = {}, extra: object = {}): UIWidget =>
  ({ ...createWidget(type, { name: id, config: config as Record<string, unknown>, ...extra }), id });
const screen = (id: string, widgets: UIWidget[], extra: Partial<UIScreen> = {}): UIScreen => ({
  id, name: id, widgets, visible: true, showOnStart: true, showOnKey: null, transition: { type: 'none', durationMs: 0, easing: 'linear' },
  zIndex: 0, backgroundColor: 'transparent', blockInput: false, sceneIds: null, ...extra,
});
const button = (id: string, action: object, extra: object = {}) => widget(id, 'button', { label: id, action }, extra);

let root: HTMLElement;
let game: HTMLCanvasElement;
let session: GameSession;
let renderer: UiRenderer | undefined;
const send = vi.fn((_command: string, _payload: unknown) => ({ success: true }));
const report = vi.fn();
const escape = vi.fn(() => true);

/** One frame of the browser. */
const next = () => vi.advanceTimersByTime(20);
const settle = () => { for (let i = 0; i < 12; i += 1) next(); };
const byName = (name: string) => root.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
const text = () => root.textContent;
const wait = () => vi.advanceTimersByTime(MENU_WAIT_MS);

function play(...screens: UIScreen[]) {
  session = createGameSession({
    send, ui: () => ({ ui: { screens }, sceneId: 'main' }), scripts: () => null,
    begin: vi.fn(), valueOfCollectible: () => 1, won: vi.fn(), frame: vi.fn(), report, failed: vi.fn(), leave: vi.fn(),
  });
  session.engineMode('play');
  renderer = createUiRenderer({ root, game, session, escape });
  next();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('CSS', { supports: (_property: string, value: string) => !value.includes('nonsense') });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  document.body.innerHTML = '<button id="editor"></button><canvas tabindex="0"></canvas><div id="root"></div>';
  root = document.getElementById('root')!;
  game = document.querySelector('canvas')!;
  Object.defineProperties(root, { clientWidth: { value: 960 }, clientHeight: { value: 540 } });
});
afterEach(() => {
  renderer?.destroy();
  renderer = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('what is drawn', () => {
  it('follows the values of the game', () => {
    play(screen('HUD', [
      widget('score', 'text', { content: 'Score: {{score}}' }),
      widget('bar', 'progress_bar', { valueBinding: read('health'), showLabel: true, labelFormat: '{value}/{max}' }),
      widget('volume', 'slider', { valueBinding: read('health') }),
      widget('sound', 'toggle', { valueBinding: read('on') }),
    ]));
    expect(text()).toBe('Score: 0OFF');
    session.write('score', 7);
    session.write('health', 25);
    session.write('on', true);
    next();
    expect(text()).toBe('Score: 725/100ON');
    expect(byName('bar').getAttribute('aria-valuenow')).toBe('25');
    expect((byName('volume') as HTMLInputElement).value).toBe('25');
    expect(byName('sound').getAttribute('aria-checked')).toBe('true');
  });

  it('shows a cell for each entry of a list, with its own fields before the values of the game', () => {
    const cell = widget('cell', 'text', { content: '{{name}} x{{count}} {{unit}}|' });
    play(screen('Bag', [widget('grid', 'grid', { itemBinding: read('items'), cellTemplate: cell }), widget('plain', 'grid', { itemBinding: read('items') })]));
    session.write('unit', 'pcs');
    const items = [{ name: 'Sword', count: 1 }, { name: 'Potion', count: 3 }];
    session.write('items', items);
    next();
    expect(text()).toBe('Sword x1 pcs|Potion x3 pcs|SwordPotion');
    session.write('items', [...items, { name: 'Key', count: 2 }]);
    next();
    expect(text()).toContain('Key x2 pcs|');
    session.write('items', [{ name: 'Axe', count: 9 }]);
    next();
    expect(text()).toBe('Axe x9 pcs|Axe');
    expect(root.querySelectorAll('div').length).toBeLessThan(20);
  });

  it('shows empty cells for a grid that is bound to nothing', () => {
    play(screen('Bag', [widget('grid', 'grid', { columns: 3, rows: 2 })]));
    expect(root.querySelector<HTMLElement>('[style*="grid"]')!.children).toHaveLength(6);
  });

  it('hides what is inside a hidden panel, and puts what is in a scroll view where its author saw it', () => {
    play(screen('S', [
      widget('list', 'scroll_view', {}, { x: 10, y: 10, width: 50, height: 50 }),
      widget('line', 'text', { content: 'Line' }, { x: 20, y: 90, parentWidgetId: 'list' }),
      widget('panel', 'panel', {}, { visible: false }),
      widget('in it', 'text', { content: 'Hidden' }, { parentWidgetId: 'panel' }),
    ]));
    const line = [...root.querySelectorAll('div')].filter((element) => element.textContent === 'Line').at(-2)!;
    expect(byName('list').contains(line)).toBe(true);
    expect([line.style.left, line.style.top]).toEqual(['96px', '432px']);
    const hidden = [...root.querySelectorAll('div')].filter((element) => element.style.display === 'none');
    expect(hidden).toHaveLength(2);
  });

  it('fills a bar by its value, in each direction', () => {
    const bar = (id: string, direction: string) => widget(id, 'progress_bar', { valueBinding: read('n'), min: 0, max: 200, direction });
    play(screen('S', [bar('across', 'horizontal'), bar('up', 'vertical')]));
    session.write('n', 50);
    next();
    const fill = (name: string) => (byName(name).firstElementChild!.firstElementChild!.firstElementChild as HTMLElement).style;
    expect([fill('across').width, fill('across').height]).toEqual(['25%', '100%']);
    expect([fill('up').width, fill('up').height]).toEqual(['100%', '25%']);
  });

  it('hides the bar of a player who has no health, which would look like death', () => {
    play(screen('S', [widget('bar', 'progress_bar', { valueBinding: read('health') })]));
    expect(byName('bar').style.display).toBe('none');
    setPlayerHealth({ current: 0, max: 4 });
    next();
    expect(byName('bar').style.display).toBe('block');
    setPlayerHealth({});
  });

  it('fills the bar of the player at the highest health that they can have', () => {
    setPlayerHealth({ current: 1, max: 4 });
    play(screen('S', [widget('bar', 'progress_bar', { valueBinding: read('health'), min: 0, max: 100, showLabel: true, labelFormat: '{value}/{max}' })]));
    const seen = () => [text(), (byName('bar').firstElementChild!.firstElementChild!.firstElementChild as HTMLElement).style.width];
    expect(seen()).toEqual(['1/4', '25%']);
    setPlayerHealth({ current: 4, max: 4 });
    next();
    expect(seen()).toEqual(['4/4', '100%']);
    session.write('health', 50);
    next();
    expect(seen()).toEqual(['50/100', '50%']);
    setPlayerHealth({});
  });

  it('uses the anchors, and never lets a control leave the area, whatever its author wrote', () => {
    const at = { x: 95, y: 100, width: 10, height: 10 };
    play(screen('S', [
      button('wide', { type: 'none' }, { ...at }),
      widget('back', 'panel', {}, at),
    ]));
    const style = byName('wide').style;
    expect([style.left, style.top, style.width]).toEqual(['864px', '486px', '96px']);
    expect(byName('wide').nextElementSibling).toHaveProperty('style.left', '912px');
    renderer!.setInsets({ top: 0, right: 50, bottom: 0, left: 50 });
    next();
    expect(byName('wide').style.left).toBe(`${860 - 86}px`);
  });

  it('is what the author made again after a restart', async () => {
    play(screen('HUD', [widget('score', 'text', { content: '{{score}}' }), button('open', { type: 'show_screen', screenId: 'Menu' })]), screen('Menu', [], { visible: false, showOnStart: false }));
    session.write('score', 7);
    byName('open').click();
    next();
    expect([text(), byName('Menu')?.getAttribute('role')]).toEqual(['7open', 'group']);
    session.press({ type: 'scene_reset' });
    session.engineMode('edit');
    await vi.advanceTimersByTimeAsync(0);
    session.engineMode('play');
    next();
    expect([text(), byName('Menu')]).toEqual(['0open', null]);
  });
});

describe('controls', () => {
  it.each<[string, object, () => unknown, unknown]>([
    ['show', { type: 'show_screen', screenId: 'Other' }, () => session.ui()!.screens.visible().Other, true],
    ['hide', { type: 'hide_screen', screenId: 'HUD' }, () => session.ui()!.screens.visible().HUD, false],
    ['toggle', { type: 'toggle_screen', screenId: 'Other' }, () => session.ui()!.screens.visible().Other, true],
    ['set', { type: 'set_state', key: 'level', value: 3 }, () => session.ui()!.state.get('level'), 3],
    ['restart', { type: 'scene_reset' }, () => send.mock.calls, [['stop', {}]]],
    ['call', { type: 'call_function', functionName: 'buy' }, () => report.mock.calls.length, 1],
  ])('%s', (_name, action, look, expected) => {
    play(screen('HUD', [button('go', action)]), screen('Other', [], { visible: false, showOnStart: false }));
    byName('go').click();
    expect(look()).toEqual(expected);
  });

  it('move with the finger, by their steps, and leave the keys to the game', () => {
    play(screen('HUD', [widget('volume', 'slider', { valueBinding: read('volume'), min: 0, max: 10, step: 0.5 })]));
    game.focus();
    const slider = byName('volume');
    const hit = slider.nextElementSibling!;
    vi.spyOn(slider.previousElementSibling!, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 200, bottom: 0, height: 10 } as DOMRect);
    const at = (type: string, clientX: number) => hit.dispatchEvent(new PointerEvent(type, { clientX, pointerId: 1, bubbles: true, cancelable: true }));
    const volume = () => session.ui()!.state.get('volume');
    at('pointermove', 150);
    expect(volume()).toBeUndefined();
    at('pointerdown', 154);
    expect(volume()).toBe(2.5);
    at('pointermove', 900);
    expect(volume()).toBe(10);
    at('pointerup', 900);
    at('pointermove', 100);
    expect(volume()).toBe(10);
    expect(hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))).toBe(false);
    expect(document.activeElement).toBe(game);
  });

  it('that only read, or that the author has turned off, cannot be used', () => {
    play(screen('HUD', [
      widget('shows', 'slider', { valueBinding: read('a', 'read') }), widget('sound', 'toggle', {}, { interactable: false }), button('off', { type: 'none' }, { interactable: false }),
    ]));
    for (const name of ['shows', 'sound', 'off']) expect((byName(name) as HTMLButtonElement).disabled).toBe(true);
  });

  it('that are bound to nothing keep a value of their own', () => {
    play(screen('HUD', [widget('sound', 'toggle', { valueBinding: null })]));
    byName('sound').click();
    expect(byName('sound').getAttribute('aria-checked')).toBe('true');
  });
});

describe('a menu', () => {
  const menu = (id: string, ...widgets: UIWidget[]) => screen(id, widgets, { blockInput: true, zIndex: 5 });
  const key = (target: Element, name: string, more: KeyboardEventInit = {}) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, code: name, bubbles: true, cancelable: true, ...more }));
  const lift = (name: string) => document.body.dispatchEvent(new KeyboardEvent('keyup', { key: name, code: name, bubbles: true }));

  it('takes the focus from the game, keeps Tab inside, and gives the focus back', () => {
    const hud = screen('HUD', [button('menu', { type: 'show_screen', screenId: 'Pause' }), button('later', { type: 'none' })]);
    play(hud, { ...menu('Pause', button('first', { type: 'hide_screen', screenId: 'Pause' }), button('last', { type: 'none' })), visible: false, showOnStart: false });
    game.focus();
    byName('menu').click();
    next();
    const focused = () => document.activeElement?.getAttribute('aria-label');
    expect([byName('Pause').getAttribute('role'), focused()]).toEqual(['dialog', 'first']);
    expect(byName('HUD').hasAttribute('inert')).toBe(true);
    expect(key(document.activeElement!, 'Tab')).toBe(false);
    expect(focused()).toBe('last');
    key(document.activeElement!, 'Tab');
    expect(focused()).toBe('first');
    key(document.activeElement!, 'Tab', { shiftKey: true });
    expect(focused()).toBe('last');
    lift('Tab');
    wait();
    byName('first').click();
    next();
    expect(byName('Pause')).toBeNull();
    expect(byName('HUD').hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(game);
  });

  it('gives the focus back to the menu below, where it was', () => {
    play(menu('A', button('a1', { type: 'none' }), button('a2', { type: 'show_screen', screenId: 'B' })),
      { ...menu('B', button('b1', { type: 'hide_screen', screenId: 'B' })), zIndex: 9, visible: false, showOnStart: false });
    wait();
    byName('a2').focus();
    byName('a2').click();
    next();
    expect(document.activeElement).toBe(byName('b1'));
    wait();
    byName('b1').click();
    next();
    expect(document.activeElement).toBe(byName('a2'));
  });

  it('never takes the focus from a control of the editor', () => {
    document.getElementById('editor')!.focus();
    play(menu('Main', button('go', { type: 'none' })));
    expect(document.activeElement?.id).toBe('editor');
  });

  it.each([
    ['key', () => key(document.body, 'Space'), () => lift('Space')],
    ['finger', () => document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 4, bubbles: true })), () => document.body.dispatchEvent(new PointerEvent('pointerup', { pointerId: 4, bubbles: true }))],
  ])('presses nothing for a %s that was held when it opened, until it was lifted and a moment has passed', (_name, hold, release) => {
    play(screen('HUD', []), { ...menu('Main', button('go', { type: 'set_state', key: 'pressed', value: 1 })), visible: false, showOnStart: false });
    hold();
    session.press({ type: 'show_screen', screenId: 'Main' });
    next();
    const pressed = () => { byName('go').click(); return session.ui()!.state.get('pressed'); };
    vi.advanceTimersByTime(5000);
    expect(pressed()).toBeUndefined();
    release();
    expect(pressed()).toBeUndefined();
    vi.advanceTimersByTime(MENU_WAIT_MS - 1);
    expect(pressed()).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(pressed()).toBe(1);
  });

  it('is not blocked by a key that nobody reports as lifted', () => {
    const over = { ...menu('Over', button('go', { type: 'set_state', key: 'pressed', value: 1 })), visible: false, showOnStart: false };
    // On a Mac there is no keyup for S after Cmd+S.
    play(over);
    key(document.body, 'MetaLeft', { metaKey: true });
    key(document.body, 'KeyS', { metaKey: true });
    lift('MetaLeft');
    session.press({ type: 'show_screen', screenId: 'Over' });
    next();
    wait();
    byName('go').click();
    expect(session.ui()!.state.get('pressed')).toBe(1);
  });

  it('counts a new press after a second, also when something seems to be held', () => {
    play({ ...menu('Over', button('go', { type: 'set_state', key: 'pressed', value: 1 })), visible: false, showOnStart: false });
    key(document.body, 'KeyS');
    session.press({ type: 'show_screen', screenId: 'Over' });
    next();
    vi.advanceTimersByTime(MENU_HELD_MS);
    // The repeats of the key that is held are not a new press.
    key(byName('go'), 'KeyS', { repeat: true });
    byName('go').click();
    expect(session.ui()!.state.get('pressed')).toBeUndefined();
    byName('go').lastElementChild!.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, bubbles: true }));
    byName('go').click();
    expect(session.ui()!.state.get('pressed')).toBe(1);
  });

  it('takes the mouse back from the game', () => {
    const exitPointerLock = vi.fn();
    Object.assign(document, { exitPointerLock });
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => game });
    play(menu('Main'));
    expect(exitPointerLock).toHaveBeenCalledOnce();
    Reflect.deleteProperty(document, 'pointerLockElement');
  });

  it('takes a held Enter for one press, and leaves Escape to its host', () => {
    play(menu('Main', button('go', { type: 'none' })));
    wait();
    expect(key(byName('go'), 'Enter')).toBe(true);
    expect(key(byName('go'), 'Enter', { repeat: true })).toBe(false);
    key(byName('go'), 'Escape');
    key(byName('go'), 'Escape', { repeat: true });
    expect(escape).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('goes through its controls with the arrow keys', () => {
    play(menu('Main', button('top', { type: 'none' }), button('right', { type: 'none' }), button('below', { type: 'none' })));
    wait();
    const at = (name: string, left: number, top: number) => vi.spyOn(byName(name), 'getBoundingClientRect').mockReturnValue({ left, top, width: 10, height: 10 } as DOMRect);
    at('top', 0, 0);
    at('right', 100, 5);
    at('below', 0, 50);
    const go = (name: string) => { key(document.activeElement!, name); lift(name); return document.activeElement?.getAttribute('aria-label'); };
    expect([go('ArrowDown'), go('ArrowDown'), go('ArrowUp'), go('ArrowRight'), go('ArrowLeft')]).toEqual(['below', 'below', 'top', 'right', 'top']);
  });
});

describe('what a stranger writes', () => {
  it('stays text, and cannot load anything', () => {
    play(screen('S', [
      widget('t', 'text', { content: '<img src=x onerror=alert(1)>' }, {
        style: { color: 'url(https://a)', backgroundColor: 'var(--x)', textShadow: '0 0 image-set("a")', fontFamily: 'x;}url(a)', borderColor: 'nonsense', fontSize: 'huge' },
      }),
      widget('remote', 'image', { src: 'https://example.com/a.png' }),
      widget('script', 'image', { src: 'data:image/svg+xml;base64,AAAA' }),
    ]));
    expect(text()).toBe('<img src=x onerror=alert(1)>');
    expect(root.querySelectorAll('img')).toHaveLength(2);
    for (const image of root.querySelectorAll('img')) expect(image.getAttribute('src')).toBeNull();
    expect(root.innerHTML).not.toMatch(/url\(|var\(|image-set/);
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('is drawn up to a limit, and the rest is reported once', () => {
    const cell = widget('c', 'text', { content: 'x' });
    play(screen('S', [widget('a', 'grid', { columns: 100, rows: 100, cellTemplate: cell }), widget('b', 'grid', { columns: 100, rows: 100, cellTemplate: cell })]));
    settle();
    // The two grids, and for each cell the cell and its widget.
    expect(text()!.length).toBe((MAX_DRAWN - 2) / 2);
    expect(report).toHaveBeenCalledOnce();
  });

  it('cannot be a page full of empty cells, which are counted as well', () => {
    play(screen('S', Array.from({ length: 400 }, (_, index) => widget(`g${index}`, 'grid', { columns: 100, rows: 100 }))));
    settle();
    expect(root.querySelectorAll('*').length).toBeLessThan(3 * MAX_DRAWN);
    session.press({ type: 'hide_screen', screenId: 'S' });
    next();
    session.press({ type: 'show_screen', screenId: 'S' });
    next();
    expect(root.querySelectorAll('*').length).toBeGreaterThan(MAX_DRAWN);
  });

  it('is spread over frames, and each part gets its newest value', () => {
    play(screen('S', Array.from({ length: 500 }, (_, index) => widget(`w${index}`, 'text', { content: '{{n}}' }))));
    settle();
    session.write('n', 1);
    next();
    expect(text()!.length).toBe(MAX_WIDGETS_PER_FRAME);
    session.write('n', 2);
    settle();
    expect(text()).toBe('2'.repeat(500));
  });

  it('cannot fill the page with text', () => {
    play(screen('S', Array.from({ length: 100 }, (_, index) => widget(`w${index}`, 'text', { content: '{{long}}'.repeat(50) }))));
    session.write('long', 'x'.repeat(1000));
    for (let i = 0; i < 40; i += 1) next();
    expect(text()!.length).toBe(200_000);
    session.write('long', 'y');
    for (let i = 0; i < 40; i += 1) next();
    expect(text()!.length).toBe(5000);
  });
});
