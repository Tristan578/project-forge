// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameSession, type GameSession } from '@/lib/gameSession/gameSession';
import { setRunningSession } from '@/lib/gameSession/runningSession';
import { editorDialogue, useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { GameUi } from '../GameUi';
import { PlayControls } from '../PlayControls';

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
    send: () => ({ success: true }), ui: () => ({ ui: useUIBuilderStore.getState().serialize(), sceneId: null }), scripts: () => null, dialogue: editorDialogue,
    begin: vi.fn(), valueOfCollectible: () => 1, won: vi.fn(), frame: vi.fn(), report: vi.fn(), failed: vi.fn(), leave: vi.fn(),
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

  it('takes the focus from the Play button when the game starts, but not from someone who types', () => {
    useEditorStore.setState({ play: () => { useEditorStore.setState({ engineMode: 'play' }); return true; } });
    render(<><PlayControls /><input aria-label="Chat" /><canvas id="c" tabIndex={0} /><GameUi canvasId="c" /></>);
    const start = screen.getByTestId('play-controls-play');
    start.focus();
    fireEvent.click(start);
    act(() => setRunningSession(session));
    next();
    expect(document.activeElement).toBe(within(screen.getByTestId('game-ui')).getByRole('button', { name: 'Play' }));
    // Later no menu takes it from there.
    const stopButton = screen.getByRole('button', { name: 'Stop' });
    stopButton.focus();
    act(() => { session.press({ type: 'hide_screen', screenId: 'Main' }); });
    next();
    act(() => { session.press({ type: 'show_screen', screenId: 'Main' }); });
    next();
    expect(document.activeElement).toBe(stopButton);
    act(() => useEditorStore.setState({ engineMode: 'edit' }));

    act(() => setRunningSession(null));
    screen.getByLabelText('Chat').focus();
    act(() => setRunningSession(session));
    next();
    expect(document.activeElement).toBe(screen.getByLabelText('Chat'));
  });

  it('draws a conversation of the project above the menus, and Escape ends that first', () => {
    render(<><canvas id="c" tabIndex={0} /><GameUi canvasId="c" /></>);
    act(() => setRunningSession(session));
    next();
    act(() => useDialogueStore.getState().startDialogue(useDialogueStore.getState().addTree('Talk', 'Hello')));
    next();
    const box = screen.getByRole('dialog', { name: 'Conversation' });
    expect(box.textContent).toContain('Hello');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    next();
    expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull();
    expect(stop).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(stop).toHaveBeenCalledOnce();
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
