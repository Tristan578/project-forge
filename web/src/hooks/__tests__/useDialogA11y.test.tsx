/**
 * @vitest-environment jsdom
 */
import { useState, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NewProjectDialog } from '@/components/dashboard/NewProjectDialog';
import { useDialogA11y } from '../useDialogA11y';

afterEach(cleanup);

function Modal({ onClose, name, autoFocusLast = false }: { onClose: () => void; name: string; autoFocusLast?: boolean }) {
  // A new function on every render, as many callers pass.
  const dialogRef = useDialogA11y(() => onClose());
  const [text, setText] = useState('');
  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={name}>
      <button type="button">{name} first</button>
      <input aria-label={`${name} text`} value={text} onChange={(e) => setText(e.target.value)} autoFocus={autoFocusLast} />
      <button type="button" hidden>{name} hidden</button>
    </div>
  );
}

function Page({ autoFocusLast }: { autoFocusLast?: boolean }) {
  const [open, setOpen] = useState<string[]>([]);
  return (
    <>
      <button type="button" onClick={() => setOpen(['A'])}>Open</button>
      {open.map((name) => (
        <Modal key={name} name={name} autoFocusLast={autoFocusLast ?? false} onClose={() => setOpen(open.slice(0, -1))} />
      ))}
      <button type="button">Behind</button>
      <button type="button" onClick={() => setOpen(['A', 'B'])}>Open two</button>
    </>
  );
}

const focused = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent;

describe('useDialogA11y', () => {
  it('counts a radio group as one control at the end of the dialog', () => {
    function Choice() {
      const dialogRef = useDialogA11y();
      return (
        <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true">
          <button type="button">Start</button>
          {['one', 'two', 'three'].map((name) => (
            <input key={name} type="radio" name="size" aria-label={name} defaultChecked={name === 'two'} />
          ))}
        </div>
      );
    }
    render(<Choice />);
    const checked = screen.getByLabelText('two');
    checked.focus();
    // The browser would leave the group here, and with it the dialog.
    expect(fireEvent.keyDown(checked, { key: 'Tab' })).toBe(false);
    expect(focused()).toBe('Start');
    fireEvent.keyDown(screen.getByText('Start'), { key: 'Tab', shiftKey: true });
    expect(focused()).toBe('two');
  });

  it('can focus the dialog itself, so that a held Enter presses nothing', () => {
    function Notice() {
      return <div ref={useDialogA11y(undefined, { initialFocus: 'dialog' })} tabIndex={-1} role="dialog" aria-label="Notice"><button type="button">Pay</button></div>;
    }
    render(<Notice />);
    expect(focused()).toBe('Notice');
  });

  it('keeps Tab inside, in both directions, and past hidden controls', async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByText('Open'));
    expect(focused()).toBe('A first');
    await user.tab({ shift: true });
    expect(focused()).toBe('A text');
    await user.tab();
    expect(focused()).toBe('A first');
  });

  it.each([false, true])('returns the focus to the element that opened it (autoFocus: %s)', async (autoFocusLast) => {
    const user = userEvent.setup();
    render(<Page autoFocusLast={autoFocusLast} />);
    await user.click(screen.getByText('Open'));
    expect(focused()).toBe(autoFocusLast ? 'A text' : 'A first');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(focused()).toBe('Open');
  });

  it('leaves the focus alone while someone types', async () => {
    const user = userEvent.setup();
    render(<Page autoFocusLast />);
    await user.click(screen.getByText('Open'));
    await user.keyboard('hello');
    expect(screen.getByLabelText('A text')).toHaveValue('hello');
  });

  it('brings Tab back when the focus is outside, or on the dialog itself', async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByText('Open'));
    screen.getByText('Behind').focus();
    await user.tab();
    expect(focused()).toBe('A first');
    screen.getByRole('dialog').focus();
    await user.tab({ shift: true });
    expect(focused()).toBe('A text');
  });

  it('closes and traps only the dialog on top', async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByText('Open two'));
    screen.getByLabelText('B text').focus();
    await user.tab();
    expect(focused()).toBe('B first');
    await user.keyboard('{Escape}');
    expect(screen.getAllByRole('dialog').map((d) => d.getAttribute('aria-label'))).toEqual(['A']);
    await user.tab();
    expect(document.activeElement?.closest('[role="dialog"]')).toBe(screen.getByRole('dialog'));
  });
});

describe('NewProjectDialog', () => {
  function Dashboard({ onCreate }: { onCreate: ComponentProps<typeof NewProjectDialog>['onCreate'] }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>New project</button>
        <NewProjectDialog isOpen={open} initialKind="empty" onClose={() => setOpen(false)} onCreate={onCreate} />
        <button type="button">Behind</button>
      </>
    );
  }

  it('keeps Tab inside and gives the focus back', async () => {
    const user = userEvent.setup();
    render(<Dashboard onCreate={vi.fn()} />);
    await user.click(screen.getByText('New project'));
    expect(screen.getByRole('dialog', { name: 'New Project' })).toBeInTheDocument();
    // It opens on the choice of how to start, and Create is the last control.
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Empty project' })).toHaveFocus());
    await user.tab();
    expect(screen.getByRole('radio', { name: 'With depth (3D)' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveFocus();
    screen.getByRole('button', { name: 'Create' }).focus();
    await user.tab();
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    await user.tab({ shift: true });
    expect(focused()).toBe('Create');
    await user.keyboard('{Escape}');
    expect(focused()).toBe('New project');
  });

  it('creates with Enter in the name, and Enter on Cancel only cancels', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn().mockResolvedValue(null);
    render(<Dashboard onCreate={onCreate} />);
    await user.click(screen.getByText('New project'));
    screen.getByText('Cancel').focus();
    await user.keyboard('{Enter}');
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByText('New project'));
    screen.getByRole('textbox', { name: 'Project name' }).focus();
    await user.keyboard('{Enter}');
    expect(onCreate).toHaveBeenCalledExactlyOnceWith('My Game', { kind: 'empty', projectType: '3d' });
  });
});
