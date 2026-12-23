// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameSession, type GameSession } from '@/lib/gameSession/gameSession';
import { setRunningSession } from '@/lib/gameSession/runningSession';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { GameUi } from '../GameUi';

const stop = vi.fn();
let session: GameSession;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { supports: () => true });
  useEditorStore.setState({ stop });
  const ui = useUIBuilderStore.getState();
  ui.loadScreens(null);
  ui.addWidget(ui.createScreen('Main', 'main_menu'), 'slider');
  session = createGameSession({
    send: () => ({ success: true }), ui: () => ({ ui: useUIBuilderStore.getState().serialize(), sceneId: null }), scripts: () => null,
    begin: vi.fn(), won: vi.fn(), frame: vi.fn(), report: vi.fn(), failed: vi.fn(), leave: vi.fn(),
  });
  session.engineMode('play');
});
afterEach(() => {
  cleanup();
  setRunningSession(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const next = () => act(() => { vi.advanceTimersByTime(20); });

describe('GameUi', () => {
  it('draws the game that runs, also when it starts later, and nothing after it', () => {
    render(<><canvas id="c" tabIndex={0} /><GameUi canvasId="c" /></>);
    next();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => setRunningSession(session));
    next();
    expect(screen.getByRole('dialog', { name: 'Main' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Play' })).toBeDefined();
    act(() => setRunningSession(null));
    expect(screen.getByTestId('game-ui').childElementCount).toBe(0);
  });

  it('stops Play with Escape, and with the shortcut also from a slider, which the sidebar leaves out', () => {
    render(<><canvas id="c" tabIndex={0} /><GameUi canvasId="c" /></>);
    act(() => setRunningSession(session));
    next();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Play' }), { key: 'Escape' });
    expect(stop).toHaveBeenCalledTimes(1);
    const slider = screen.getByRole('slider');
    expect(fireEvent.keyDown(slider, { key: 'p', ctrlKey: true })).toBe(false);
    expect(stop).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(slider, { key: 'p' });
    // From a button the sidebar's own shortcut does it.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Play' }), { key: 'p', ctrlKey: true });
    expect(stop).toHaveBeenCalledTimes(2);
  });
});
