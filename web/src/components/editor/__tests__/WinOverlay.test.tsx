// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GameSession } from '@/lib/gameSession/gameSession';
import { setRunningSession } from '@/lib/gameSession/runningSession';
import { MENU_WAIT_MS } from '@/lib/gameUi/menuInput';
import { useEditorStore } from '@/stores/editorStore';
import { WinOverlay } from '../WinOverlay';

const stop = vi.fn();
const restart = vi.fn();
let shows = false;
const listeners = new Set<() => void>();
const show = (value: boolean) => act(() => {
  shows = value;
  listeners.forEach((listener) => listener());
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  shows = false;
  useEditorStore.setState({ stop });
  setRunningSession({
    restart, showsWin: () => shows,
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as GameSession);
});
afterEach(() => {
  cleanup();
  setRunningSession(null);
  vi.useRealTimers();
});

it('announces a win, and offers to play again or stop, by mouse and finger too', () => {
  render(<WinOverlay />);
  const box = screen.getByRole('status');
  expect(box.textContent).toBe('');
  // The game around the card stays usable.
  expect(box.className).toContain('pointer-events-none');
  show(true);
  expect(box.textContent).toContain('You Win!');
  // A press that was meant for the game, just as the message came.
  for (const button of screen.getAllByRole('button')) fireEvent.click(button);
  vi.advanceTimersByTime(MENU_WAIT_MS);
  for (const [name, action] of [['Play again', restart], ['Stop', stop]] as const) {
    const button = screen.getByRole('button', { name });
    expect(button.className).toContain('pointer-events-auto');
    expect(action).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(action).toHaveBeenCalledOnce();
  }
  // The player may still be using the keys.
  expect(document.activeElement).toBe(document.body);
  show(false);
  expect(box.textContent).toBe('');
});

it('shows nothing when no game runs', () => {
  shows = true;
  setRunningSession(null);
  render(<WinOverlay />);
  expect(screen.getByRole('status').textContent).toBe('');
});
