/**
 * @vitest-environment jsdom
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { NumberInput } from '@/components/editor/NumberInput';
import { commitPendingEdits, COMMIT_EDITS_EVENT } from '../commitPendingEdits';

describe('commitPendingEdits', () => {
  let frames: FrameRequestCallback[];
  const nextFrame = () => frames.splice(0).forEach((callback) => callback(0));

  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('runs at once when nothing is being edited', () => {
    const action = vi.fn();
    commitPendingEdits(action);
    expect(action).toHaveBeenCalledOnce();
  });

  it('applies the typed value, keeps the focus, and gives the engine a frame before the action', () => {
    const calls: string[] = [];
    render(<NumberInput value={16} precision={0} ariaLabel="Width" onChange={(v) => calls.push(`value ${v}`)} />);
    const field = screen.getByLabelText<HTMLInputElement>('Width');
    field.focus();
    fireEvent.change(field, { target: { value: '32' } });
    field.setSelectionRange(1, 1);
    expect(calls).toEqual([]);

    commitPendingEdits(() => calls.push('save'));
    expect(calls).toEqual(['value 32']);
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 1]);
    nextFrame();
    expect(calls).toEqual(['value 32']);
    nextFrame();
    expect(calls).toEqual(['value 32', 'save']);
  });

  it('treats an invalid value as leaving the field does, and still runs the action', () => {
    const onChange = vi.fn();
    const action = vi.fn();
    render(<NumberInput value={16} precision={0} ariaLabel="Width" onChange={onChange} />);
    const field = screen.getByLabelText('Width');
    field.focus();
    fireEvent.change(field, { target: { value: 'abc' } });
    act(() => commitPendingEdits(action));
    nextFrame();
    nextFrame();
    expect(onChange).not.toHaveBeenCalled();
    expect(field).toHaveValue('16');
    expect(action).toHaveBeenCalledOnce();
  });

  it('works for a field that closes when it is left, such as the scene name', () => {
    const commit = vi.fn();
    function Name() {
      const [editing, setEditing] = useState(true);
      return editing ? <input aria-label="Name" autoFocus onBlur={(e) => { commit(e.target.value); setEditing(false); }} /> : <span>closed</span>;
    }
    render(<Name />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Level 2' } });
    const action = vi.fn();
    commitPendingEdits(action);
    nextFrame();
    nextFrame();
    expect(commit).toHaveBeenCalledExactlyOnceWith('Level 2');
    expect(action).toHaveBeenCalledOnce();
  });

  it('waits when an editor applied its draft, also without a focused field', () => {
    const apply = (e: Event) => e.preventDefault();
    window.addEventListener(COMMIT_EDITS_EVENT, apply);
    const action = vi.fn();
    commitPendingEdits(action);
    window.removeEventListener(COMMIT_EDITS_EVENT, apply);
    expect(action).not.toHaveBeenCalled();
    nextFrame();
    nextFrame();
    expect(action).toHaveBeenCalledOnce();
  });
});
