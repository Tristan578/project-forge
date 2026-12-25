// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Celebration } from '../Celebration';

describe('Celebration', () => {
  const onDismiss = vi.fn();
  const show = () => render(<Celebration title="50 objects!" message="Keep building." onDismiss={onDismiss} />);

  beforeEach(() => { vi.useFakeTimers(); onDismiss.mockClear(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('says what was reached', () => {
    show();
    expect(screen.getByRole('status')).toHaveTextContent('50 objects!Keep building.');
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
