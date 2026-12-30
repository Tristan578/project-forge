// @vitest-environment jsdom
/** The view of a phone, in the UI Builder and in Play, with the real canvas area, stores and renderer (#10657). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
