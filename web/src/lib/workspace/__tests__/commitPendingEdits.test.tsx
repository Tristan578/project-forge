/**
 * @vitest-environment jsdom
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { NumberInput } from '@/components/editor/NumberInput';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { ENGINE_ANSWER_TIMEOUT_MS, offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { showInfo } from '@/lib/toast';
import { commitPendingEdits, playWithPendingEdits } from '../commitPendingEdits';
import { COMMIT_EDITS_EVENT, isOutsideTheScene } from '../pendingEdits';

vi.mock('@/lib/toast', async (importOriginal) => ({ ...await importOriginal<object>(), showInfo: vi.fn() }));

describe('commitPendingEdits', () => {
  const sent = vi.fn((_command: string, _payload: unknown) => ({ success: true }));
  /** The engine answers in the middle of its frame; what waits goes on after it. */
  const engineFrame = async () => {
    offerEngineAnswer('QUERY_POST_PROCESSING', {});
    await vi.advanceTimersByTimeAsync(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    sent.mockClear();
    vi.mocked(showInfo).mockClear();
    setCommandDispatcher(sent);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setCommandDispatcher(null as never);
  });

  it.each([true, false])('shows the scene when the game starts, and only then (%s)', (started) => {
    const setActive = vi.fn();
    const { api, setApi } = useWorkspaceStore.getState();
    const { play } = useEditorStore.getState();
    setApi({ getPanel: (id: string) => (id === 'scene-viewport' ? { api: { setActive } } : undefined) } as never);
    useEditorStore.setState({ engineMode: 'edit', play: () => started });
    playWithPendingEdits();
    expect(setActive).toHaveBeenCalledTimes(started ? 1 : 0);
    useEditorStore.setState({ play });
    setApi(api);
  });

  it('runs at once when nothing is being edited', () => {
    const action = vi.fn();
    commitPendingEdits(action);
    expect(action).toHaveBeenCalledOnce();
  });

  it('applies the typed value, keeps the focus, and waits until the engine has it', async () => {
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
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(['value 32']);
    await engineFrame();
    expect(calls).toEqual(['value 32', 'save']);
  });

  it('treats an invalid value as leaving the field does, and still runs the action', async () => {
    const onChange = vi.fn();
    const action = vi.fn();
    render(<NumberInput value={16} precision={0} ariaLabel="Width" onChange={onChange} />);
    const field = screen.getByLabelText('Width');
    field.focus();
    fireEvent.change(field, { target: { value: 'abc' } });
    act(() => commitPendingEdits(action));
    await engineFrame();
    expect(onChange).not.toHaveBeenCalled();
    expect(field).toHaveValue('16');
    expect(action).toHaveBeenCalledOnce();
  });

  it('works for a field that closes when it is left, such as the scene name', async () => {
    const commit = vi.fn();
    function Name() {
      const [editing, setEditing] = useState(true);
      return editing ? <input aria-label="Name" autoFocus onBlur={(e) => { commit(e.target.value); setEditing(false); }} /> : <span>closed</span>;
    }
    render(<Name />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Level 2' } });
    const action = vi.fn();
    commitPendingEdits(action);
    await engineFrame();
    expect(commit).toHaveBeenCalledExactlyOnceWith('Level 2');
    expect(action).toHaveBeenCalledOnce();
  });

  it('waits when an editor applied its draft, also without a focused field', async () => {
    const apply = (e: Event) => e.preventDefault();
    window.addEventListener(COMMIT_EDITS_EVENT, apply);
    const action = vi.fn();
    commitPendingEdits(action);
    window.removeEventListener(COMMIT_EDITS_EVENT, apply);
    expect(action).not.toHaveBeenCalled();
    await engineFrame();
    expect(action).toHaveBeenCalledOnce();
  });

  it('waits for the engine and not for a time, but not for ever', async () => {
    render(<input aria-label="Field" />);
    screen.getByLabelText('Field').focus();
    const action = vi.fn();
    commitPendingEdits(action);
    await vi.advanceTimersByTimeAsync(ENGINE_ANSWER_TIMEOUT_MS - 1);
    expect(action).not.toHaveBeenCalled();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await vi.advanceTimersByTimeAsync(2);
    expect(action).toHaveBeenCalledOnce();
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('last change'));
    expect(warned).toHaveBeenCalledOnce();
    warned.mockRestore();
  });

  it('goes on waiting while the tab is hidden, because the engine makes no frames then', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    render(<input aria-label="Field" />);
    screen.getByLabelText('Field').focus();
    const action = vi.fn();
    commitPendingEdits(action);
    await vi.advanceTimersByTimeAsync(ENGINE_ANSWER_TIMEOUT_MS * 3);
    expect(action).not.toHaveBeenCalled();
    hidden.mockRestore();
    await engineFrame();
    expect(action).toHaveBeenCalledOnce();
  });

  it.each([
    ['refuses the question', () => ({ success: false })],
    ['throws', () => { throw new Error('unreachable'); }],
  ])('runs when the engine %s', async (_how, answer) => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(<input aria-label="Field" />);
    screen.getByLabelText('Field').focus();
    setCommandDispatcher(answer);
    const action = vi.fn();
    commitPendingEdits(action);
    await vi.advanceTimersByTimeAsync(0);
    expect(action).toHaveBeenCalledOnce();
    expect(showInfo).toHaveBeenCalledOnce();
    warned.mockRestore();
  });

  it('leaves the fields of a dialog and of the chat alone', () => {
    const onBlur = vi.fn();
    render(<><div data-chat-panel><textarea aria-label="Chat" onBlur={onBlur} /></div><div role="dialog"><input aria-label="In dialog" onBlur={onBlur} /></div></>);
    const action = vi.fn();
    for (const name of ['Chat', 'In dialog']) {
      const field = screen.getByLabelText(name);
      field.focus();
      onBlur.mockClear();
      expect(isOutsideTheScene(field)).toBe(true);
      commitPendingEdits(action);
      expect(onBlur).not.toHaveBeenCalled();
    }
    expect(action).toHaveBeenCalledTimes(2);
  });
});
