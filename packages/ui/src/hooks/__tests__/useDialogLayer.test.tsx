import { useEffect } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Dialog } from '../../primitives/Dialog';
import { isAnyDialogOpen, openDialogLayer, useDialogLayer, useDialogPresence, useIsDialogOpen } from '../useDialogLayer';

const escape = () => fireEvent.keyDown(document, { key: 'Escape' });

/** A dialog with a listener of its own, as some have. */
function OwnListener({ onClose }: { onClose: () => void }) {
  const takesKey = useDialogLayer(true);
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      if (takesKey(event) && event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  });
  return null;
}

describe('open dialogs', () => {
  it('only the last one opened hears a key', () => {
    const [below, above] = [vi.fn(), vi.fn()];
    const both = (open: boolean) => (
      <>
        <Dialog open={open} onClose={above} title="Above"><button type="button">In it</button></Dialog>
        <Dialog open onClose={below} title="Below"><button type="button">Behind</button></Dialog>
      </>
    );
    const view = render(both(false));
    view.rerender(both(true));
    escape();
    expect([below.mock.calls.length, above.mock.calls.length]).toEqual([0, 1]);
    // The one behind does not pull the focus back either.
    screen.getByText('In it').focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByText('In it'));
    view.rerender(both(false));
    escape();
    expect(below).toHaveBeenCalledTimes(1);
  });

  it('one key closes one dialog, although its closing puts the one behind on top', () => {
    const behind = vi.fn();
    const view = render(<OwnListener onClose={behind} />);
    const question = openDialogLayer();
    const key = new KeyboardEvent('keydown', { key: 'Escape' });
    expect(question.takesKey(key)).toBe(true);
    question.close();
    document.dispatchEvent(key);
    expect(behind).not.toHaveBeenCalled();
    escape();
    expect(behind).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});

it('says whether any dialog is open, until the last one closes', () => {
  const Status = () => <p>{useIsDialogOpen() ? 'covered' : 'free'}</p>;
  const page = (first: boolean, second: boolean) => (
    <>
      <Status />
      <Dialog open={first} onClose={() => {}} title="First">1</Dialog>
      <Dialog open={second} onClose={() => {}} title="Second">2</Dialog>
    </>
  );
  const view = render(page(false, false));
  expect(screen.getByText('free')).toBeInTheDocument();
  view.rerender(page(true, true));
  expect(screen.getByText('covered')).toBeInTheDocument();
  view.rerender(page(false, true));
  expect(screen.getByText('covered')).toBeInTheDocument();
  view.rerender(page(false, false));
  expect(screen.getByText('free')).toBeInTheDocument();
});

it('forgets a dialog that goes while it is open', () => {
  const Status = () => <p>{useIsDialogOpen() ? 'covered' : 'free'}</p>;
  const page = (isThere: boolean) => <><Status />{isThere && <Dialog open onClose={() => {}} title="Open">1</Dialog>}</>;
  const view = render(page(true));
  expect(screen.getByText('covered')).toBeInTheDocument();
  view.rerender(page(false));
  expect(screen.getByText('free')).toBeInTheDocument();
});


it('tracks custom dialog presence without claiming keyboard ownership', () => {
  const onClose = vi.fn();
  const Status = () => <p>{useIsDialogOpen() ? 'covered' : 'free'}</p>;
  function Passive({ open }: { open: boolean }) {
    useDialogPresence(open);
    return null;
  }
  const page = (custom: boolean, keyed: boolean) => (
    <><Status />{keyed && <OwnListener onClose={onClose} />}<Passive open={custom} /></>
  );
  const view = render(page(true, false));
  expect(isAnyDialogOpen()).toBe(true);
  expect(screen.getByText('covered')).toBeInTheDocument();
  view.rerender(page(true, true));
  escape();
  expect(onClose).toHaveBeenCalledTimes(1);
  view.rerender(page(false, true));
  expect(isAnyDialogOpen()).toBe(true);
  view.rerender(page(false, false));
  expect(isAnyDialogOpen()).toBe(false);
  expect(screen.getByText('free')).toBeInTheDocument();
});
