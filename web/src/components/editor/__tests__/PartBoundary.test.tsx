// @vitest-environment jsdom
import { Suspense, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { captureException } from '@/lib/monitoring/sentry-client';
import { lazyPart, PartBoundary } from '../PartBoundary';

vi.mock('@/lib/monitoring/sentry-client', () => ({ captureException: vi.fn() }));

const tryAgain = () => fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('a part of the editor that fails (#10789)', () => {
  it('says so in its place, leaves the rest alone, and is reported', () => {
    const Broken = () => { throw new Error('broken'); };
    render(<><p>The scene</p><PartBoundary name="Audio Mixer"><Broken /></PartBoundary></>);
    expect(screen.getByText('The scene')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Audio Mixer could not be shown');
    expect(captureException).toHaveBeenCalledWith(expect.any(Error), { boundary: 'PartBoundary', part: 'Audio Mixer' });
  });

  it('is there again after "Try again", once it can be drawn', () => {
    let isBroken = true;
    const Part = () => { if (isBroken) throw new Error('broken'); return <p>The mixer</p>; };
    render(<PartBoundary name="Audio Mixer"><Part /></PartBoundary>);
    tryAgain();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    isBroken = false;
    tryAgain();
    expect(screen.getByText('The mixer')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('lazyPart', () => {
  const Mixer = ({ label }: { label: string }) => <p>{label}</p>;

  it('loads the code again when that had failed', async () => {
    const load = vi.fn(async () => ({ default: Mixer })).mockRejectedValueOnce(new Error('Failed to load chunk'));
    const Part = lazyPart('Audio Mixer', load);
    render(<Suspense fallback="Loading"><Part label="The mixer" /></Suspense>);
    await screen.findByRole('alert');
    expect(load).toHaveBeenCalledTimes(1);
    tryAgain();
    expect(await screen.findByText('The mixer')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps what was loaded when it is opened a second time', async () => {
    const load = vi.fn(async () => ({ default: Mixer }));
    const Part = lazyPart('Audio Mixer', load);
    const view = render(<Suspense fallback="Loading"><Part label="one" /></Suspense>);
    await screen.findByText('one');
    view.unmount();
    render(<Suspense fallback="Loading"><Part label="two" /></Suspense>);
    await screen.findByText('two');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('says nothing about a dialog until it is opened, and after "Close" it can be opened again', async () => {
    const Welcome = ({ open }: { open: boolean; onClose: () => void }) => (open ? <p>The dialog</p> : null);
    const load = vi.fn(async () => ({ default: Welcome })).mockRejectedValueOnce(new Error('offline'));
    const Dialog = lazyPart('Make me a game', load, 'dialog');
    function Page() {
      const [open, setOpen] = useState(false);
      return <><button type="button" onClick={() => setOpen(true)}>Open</button><Suspense fallback={null}><Dialog open={open} onClose={() => setOpen(false)} /></Suspense></>;
    }
    render(<Page />);
    await waitFor(() => expect(captureException).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByText('Open'));
    expect(screen.getByRole('alert')).toHaveTextContent('Make me a game could not be shown');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByText('Open'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    tryAgain();
    expect(await screen.findByText('The dialog')).toBeInTheDocument();
  });

  it('puts the note of a dialog away that nobody can close elsewhere', async () => {
    const Dialog = lazyPart('The welcome', (): Promise<{ default: () => null }> => Promise.reject(new Error('offline')), 'dialog');
    render(<Suspense fallback={null}><Dialog /></Suspense>);
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
