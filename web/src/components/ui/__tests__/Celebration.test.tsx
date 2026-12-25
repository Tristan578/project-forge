// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
