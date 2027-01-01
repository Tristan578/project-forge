// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useDialogPresence } from '@spawnforge/ui';
import { useCelebrations } from '@/hooks/useCelebrations';
import { resetMilestones } from '@/lib/celebrations/milestones';
import { useEditorStore } from '@/stores/editorStore';
import { Celebration } from '../Celebration';

describe('Celebration', () => {
  const onDismiss = vi.fn();
  const note = (celebration: { id: string; title: string; message: string } | null) => <Celebration celebration={celebration} onDismiss={onDismiss} />;
  const fifty = { id: 'a', title: '50 objects!', message: 'Keep building.' };
  const show = () => render(note(fifty));

  beforeEach(() => { vi.useFakeTimers(); onDismiss.mockClear(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('says what was reached in a status element that was there before, without its button', () => {
    const { rerender } = render(note(null));
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    rerender(note(fifty));
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent('50 objects!Keep building.');
    expect(status).not.toContainElement(screen.getByRole('button', { name: 'Close' }));
  });

  it('uses the readable primary text token and a 44px keyboard-visible Close target', () => {
    show();
    expect(screen.getByText(fifty.message)).toHaveClass('text-[var(--sf-text)]');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(
      'min-h-[44px]', 'min-w-[44px]', 'text-[var(--sf-text)]', 'focus-visible:outline-2',
    );
  });

  it('leaves each its own five seconds', () => {
    const { rerender } = show();
    vi.advanceTimersByTime(4000);
    rerender(note({ id: 'b', title: '100 objects!', message: 'A real game.' }));
    vi.advanceTimersByTime(4000);
    expect(onDismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('goes after five seconds, or when it is closed', () => {
    show();
    vi.advanceTimersByTime(4999);
    expect(onDismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(onDismiss).toHaveBeenNthCalledWith(1, fifty.id);
    expect(onDismiss).toHaveBeenNthCalledWith(2, fifty.id);
  });

  it('does not wait any more when it is gone', () => {
    show().unmount();
    vi.advanceTimersByTime(5000);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('leaves Escape to the dialog or the game (#10811)', () => {
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    show();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    window.removeEventListener('keydown', heard);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

function QueuedCelebrations({ dialogOpen }: { dialogOpen: boolean }) {
  useDialogPresence(dialogOpen);
  const { activeCelebration, dismissCelebration } = useCelebrations();
  return <Celebration celebration={activeCelebration} onDismiss={dismissCelebration} />;
}

describe('celebration queue and actual component lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMilestones();
    useEditorStore.setState({ nodeCount: 0, engineMode: 'edit' });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    resetMilestones();
    useEditorStore.setState({ nodeCount: 0, engineMode: 'edit' });
  });

  it('preserves both queued milestones and restarts the full interval after a dialog and Play/Pause', () => {
    const { rerender } = render(<QueuedCelebrations dialogOpen={false} />);
    const status = screen.getByRole('status');
    act(() => { useEditorStore.setState({ nodeCount: 100 }); });
    expect(status).toHaveTextContent('50 objects!');
    act(() => { vi.advanceTimersByTime(4000); });

    rerender(<QueuedCelebrations dialogOpen />);
    expect(status).toBeEmptyDOMElement();
    act(() => { vi.advanceTimersByTime(6000); });
    expect(status).toBeEmptyDOMElement();
    rerender(<QueuedCelebrations dialogOpen={false} />);
    expect(status).toHaveTextContent('50 objects!');
    act(() => { vi.advanceTimersByTime(4999); });
    expect(status).toHaveTextContent('50 objects!');

    act(() => { useEditorStore.setState({ engineMode: 'play' }); });
    expect(status).toBeEmptyDOMElement();
    act(() => { vi.advanceTimersByTime(6000); });
    act(() => { useEditorStore.setState({ engineMode: 'paused' }); });
    expect(status).toBeEmptyDOMElement();
    act(() => { vi.advanceTimersByTime(6000); });
    act(() => { useEditorStore.setState({ engineMode: 'edit' }); });
    expect(status).toHaveTextContent('50 objects!');
    act(() => { vi.advanceTimersByTime(4999); });
    expect(status).toHaveTextContent('50 objects!');
    act(() => { vi.advanceTimersByTime(1); });
    expect(status).toHaveTextContent('100 objects!');
    act(() => { vi.advanceTimersByTime(4999); });
    expect(status).toHaveTextContent('100 objects!');
    act(() => { vi.advanceTimersByTime(1); });
    expect(status).toBeEmptyDOMElement();
  });
});
