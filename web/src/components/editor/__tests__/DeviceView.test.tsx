// @vitest-environment jsdom
/** The view of a phone, in the UI Builder and in Play, with the real canvas area, stores and renderer (#10657). */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameSession } from '@/lib/gameSession/gameSession';
import { setRunningSession } from '@/lib/gameSession/runningSession';
import { useViewport } from '@/hooks/useViewport';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { CanvasArea } from '../CanvasArea';

vi.mock('@/hooks/useViewport', () => ({ useViewport: vi.fn(() => ({ dimensions: { width: 1280, height: 720 }, isReady: true })) }));
vi.mock('@/hooks/useEngineEvents', () => ({ useEngineEvents: vi.fn() }));
vi.mock('@/lib/scripting/useScriptRunner', () => ({ useScriptRunner: vi.fn() }));
vi.mock('@/hooks/useEngine', () => ({ getWasmModule: () => null, getActiveEngineBackend: () => 'webgl2', setPreferredBackend: vi.fn() }));
vi.mock('../InitOverlay', () => ({ InitOverlay: () => null }));

const ui = () => useUIBuilderStore.getState();
const next = () => act(() => { vi.advanceTimersByTime(20); });
const frame = () => screen.getByTestId('device-frame');
const show = (name: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Show as' }), { target: { value: screen.getByRole<HTMLOptionElement>('option', { name }).value } });
/** jsdom has no layout: everything in the frame is as large as the frame, and the area around it 400 by 500. */
const sizeOf = (side: 'width' | 'height') => function size(this: HTMLElement) {
  const device = this.closest<HTMLElement>('[data-device]');
  return device ? parseFloat(device.style[side]) : side === 'width' ? 400 : 500;
};
let fits: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  fits = [];
  vi.stubGlobal('ResizeObserver', class { constructor(private readonly fit: () => void) {} observe() { fits.push(this.fit); this.fit(); } disconnect() {} });
  vi.stubGlobal('CSS', { supports: () => true });
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: sizeOf('width') }, clientHeight: { configurable: true, get: sizeOf('height') },
  });
  ui().loadScreens(null);
  ui().createScreen('Main', 'main_menu');
  ui().markSaved();
  useEditorStore.setState({ engineMode: 'edit', sceneModified: false, hudElements: [] });
  useUIBuilderStore.setState({ isPanelShown: true });
});
afterEach(() => {
  cleanup();
  setRunningSession(null);
  Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useEditorStore.setState({ engineMode: 'edit' });
});

it('shows the screen that is being made at the size of a phone, with its safe area, and changes nothing that is saved', () => {
  render(<CanvasArea />);
  const canvas = document.querySelector('canvas');
  const before = JSON.stringify(ui().serialize());
  show('Phone, upright');
  next();
  expect(vi.mocked(useViewport)).toHaveBeenLastCalledWith('game-canvas', expect.objectContaining({ width: 360, height: 640 }));
  expect([frame().style.width, frame().style.height]).toEqual(['360px', '640px']);
  // Smaller to fit into 500 pixels, without being laid out anew.
  expect(frame().style.transform).toBe(`translate(-50%, -50%) scale(${476 / 640})`);
  // Boxes are measured from the safe part, as in a published game.
  const safe = screen.getByTestId('ui-design').querySelector<HTMLElement>('[role="group"] > div, [role="dialog"] > div')!;
  expect([safe.style.top, safe.style.width, safe.style.height]).toEqual(['47px', '360px', '559px']);
  expect(screen.getByTestId('safe-area').style.top).toBe('47px');
  // Text is scaled as there: 0.6 times, but not below 12 pixels.
  const label = screen.getByRole('button', { name: 'Play' }).querySelector<HTMLElement>('[style*="font-size"]')!;
  expect(parseFloat(label.style.fontSize)).toBeGreaterThanOrEqual(12);

  show('Phone, sideways');
  next();
  expect([safe.style.left, safe.style.width, safe.style.height]).toEqual(['47px', '546px', '339px']);
  show('This window');
  next();
  expect(frame().style.width).toBe('');
  expect(safe.style.top).toBe('0px');
  // The engine draws on the same canvas all the time.
  expect(document.querySelector('canvas')).toBe(canvas);
  expect(JSON.stringify(ui().serialize())).toBe(before);
  expect(useEditorStore.getState().sceneModified).toBe(false);
});

it('shows the running game at that size, and keeps its state when the phone is turned', () => {
  const session = createGameSession({
    send: () => ({ success: true }), ui: () => ({ ui: ui().serialize(), sceneId: null }), scripts: () => null,
    begin: vi.fn(), valueOfCollectible: () => 1, won: vi.fn(), frame: vi.fn(), report: vi.fn(), failed: vi.fn(), leave: vi.fn(),
  });
  session.engineMode('play');
  useEditorStore.setState({ engineMode: 'play' });
  render(<CanvasArea />);
  act(() => setRunningSession(session));
  show('Phone, upright');
  next();
  const menu = screen.getByRole('dialog', { name: 'Main' });
  const safe = menu.firstElementChild as HTMLElement;
  expect(safe.style.height).toBe('559px');
  show('Phone, sideways');
  next();
  expect(screen.getByRole('dialog', { name: 'Main' })).toBe(menu);
  expect(safe.style.width).toBe('546px');
  act(() => session.stop());
});

it('uses the whole window for building the scene, and remembers the phone', () => {
  render(<CanvasArea />);
  show('Phone, upright');
  act(() => useUIBuilderStore.setState({ isPanelShown: false }));
  expect(frame().dataset.device).toBeUndefined();
  expect(screen.queryByRole('combobox', { name: 'Show as' })).toBeNull();
  act(() => useEditorStore.setState({ engineMode: 'play' }));
  expect(frame().dataset.device).toBe('phone');
});

describe('what is too small', () => {
  const button = (name: string, x: number, change: object = {}) => {
    const { id } = ui().screens[0];
    ui().addWidget(id, 'button', { x, y: 40 });
    const widget = ui().screens[0].widgets.at(-1)!;
    ui().updateWidget(id, widget.id, { name, x, y: 40, width: 5, height: 3, anchor: 'top_left', constraints: undefined, ...change } as never);
    return widget.id;
  };
  const hints = () => screen.queryByRole('region', { name: 'Too small on this device' });
  const lines = () => within(hints()!).queryAllByRole('listitem').map(({ textContent }) => textContent);

  beforeEach(() => {
    ui().loadScreens(null);
    ui().createScreen('HUD', 'blank');
  });

  it('is pointed out in the UI Builder: controls that share too little room, and small text', () => {
    // 18 pixels wide on the phone, and 7 apart: each gets half of the gap.
    const first = button('left', 10);
    button('right', 17);
    button('alone', 60);
    ui().addWidget(ui().screens[0].id, 'text');
    const text = ui().screens[0].widgets.at(-1)!;
    ui().updateWidget(ui().screens[0].id, text.id, { name: 'tiny', style: { ...text.style, fontSize: 10 } } as never);
    render(<CanvasArea />);
    next();
    expect(hints()).toBeNull();
    show('Phone, upright');
    next();
    expect(lines()).toEqual([
      'left: 34 px, and a finger needs 44', 'right: 34 px, and a finger needs 44', 'tiny: text of 10 px, and below 12 is hard to read',
    ]);
    fireEvent.click(within(hints()!).getByRole('button', { name: 'left' }));
    expect(ui().selectedWidgetId).toBe(first);
    // Moved apart, they are large enough.
    act(() => ui().updateWidget(ui().screens[0].id, first, { x: 35 } as never));
    next();
    expect(lines()).toEqual(['tiny: text of 10 px, and below 12 is hard to read']);
    show('This window');
    next();
    expect(hints()).toBeNull();
  });

  it('is pointed out in Play, with what a script writes, and forgotten with the game', () => {
    button('left', 10);
    button('right', 17);
    useEditorStore.setState({ engineMode: 'play', hudElements: [
      { id: 'a', text: 'Lives: 3', x: 5, y: 5, fontSize: 9, visible: true }, { id: 'b', text: 'Score', x: 5, y: 9, fontSize: 24, visible: true },
      { id: 'c', text: 'Hidden', x: 5, y: 9, fontSize: 9, visible: false },
    ] });
    const session = createGameSession({
      send: () => ({ success: true }), ui: () => ({ ui: { screens: ui().screens.map((each) => ({ ...each, showOnStart: true })) }, sceneId: null }), scripts: () => null,
      begin: vi.fn(), valueOfCollectible: () => 1, won: vi.fn(), frame: vi.fn(), report: vi.fn(), failed: vi.fn(), leave: vi.fn(),
    });
    session.engineMode('play');
    render(<CanvasArea />);
    act(() => setRunningSession(session));
    show('Phone, upright');
    next();
    expect(lines()).toEqual(['left: 34 px, and a finger needs 44', 'right: 34 px, and a finger needs 44', 'Lives: 3: text of 9 px, and below 12 is hard to read']);
    // The game has the clicks, so there is nothing to select.
    expect(within(hints()!).queryByRole('button')).toBeNull();
    act(() => {
      session.stop();
      setRunningSession(null);
      useEditorStore.setState({ hudElements: [] });
    });
    next();
    expect(hints()).toBeNull();
  });
});
