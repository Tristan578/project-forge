import { act, cleanup, renderHook } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearProjectStart, stashProjectStart } from '@/lib/onboarding/projectStart';
import { useEditorStore } from '@/stores/editorStore';
import { BUILD_LEFT_MESSAGE } from '@/stores/slices/orchestratorSlice';
import { useWaitingPlan } from '../useWaitingPlan';

vi.mock('sonner', () => ({ toast: { info: vi.fn((text: string) => text), dismiss: vi.fn(), success: vi.fn(), error: vi.fn() } }));

const show = vi.fn();
type State = Partial<ReturnType<typeof useEditorStore.getState>>;
const open = (state: State) => {
  useEditorStore.setState({ projectId: 'a', orchestratorError: null, planReturned: true, ...state });
  return renderHook(({ isShown }) => useWaitingPlan(show, isShown), { initialProps: { isShown: false } });
};
const READY = 'The plan for your game is ready.';
const PLANNING = 'Your game is still being planned.';

describe('useWaitingPlan (#10663)', () => {
  beforeEach(() => { vi.clearAllMocks(); clearProjectStart('a'); });
  afterEach(() => {
    cleanup();
    useEditorStore.setState({ projectId: null, orchestratorStatus: 'idle', orchestratorError: null, planReturned: false });
  });

  it.each<[State, string]>([
    [{ orchestratorStatus: 'awaiting_approval' }, READY],
    [{ orchestratorStatus: 'decomposing' }, PLANNING],
    [{ orchestratorStatus: 'awaiting_approval', orchestratorError: BUILD_LEFT_MESSAGE }, BUILD_LEFT_MESSAGE],
    [{ orchestratorStatus: 'failed', orchestratorError: 'No answer.' }, 'Your game could not be planned while you were away. No answer.'],
  ])('says what became of the plan, and shows it: %o', (state, text) => {
    const { unmount } = open(state);
    const [message, options] = vi.mocked(toast.info).mock.calls[0];
    expect(message).toBe(text);
    (options?.action as unknown as { onClick: () => void }).onClick();
    expect(show).toHaveBeenCalledTimes(1);
    // It must not follow the person to another page.
    unmount();
    expect(toast.dismiss).toHaveBeenCalledWith(text);
  });

  it('says so when the plan becomes ready', () => {
    open({ orchestratorStatus: 'decomposing' });
    act(() => { useEditorStore.setState({ orchestratorStatus: 'awaiting_approval' }); });
    expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith(PLANNING);
    expect(toast.info).toHaveBeenLastCalledWith(READY, expect.anything());
  });

  it.each(['is opened', 'is built', 'is dropped'])('is quiet for good once the plan %s', (what) => {
    const { rerender } = open({ orchestratorStatus: 'awaiting_approval' });
    if (what === 'is opened') rerender({ isShown: true });
    else act(() => { useEditorStore.setState({ orchestratorStatus: what === 'is built' ? 'executing' : 'idle' }); });
    expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith(READY);
    // Also when its build is refused after that, or the dialog is closed again.
    rerender({ isShown: false });
    act(() => { useEditorStore.setState({ orchestratorStatus: 'awaiting_approval' }); });
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it('says nothing about a plan that was made here, or when the dialog opens by itself', () => {
    open({ orchestratorStatus: 'awaiting_approval', planReturned: false });
    cleanup();
    stashProjectStart('a', { kind: 'description', text: 'cats' });
    open({ orchestratorStatus: 'awaiting_approval' });
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('has the browser ask before the tab is closed, only while a game is being built', () => {
    const isAsked = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    open({ orchestratorStatus: 'awaiting_approval' });
    expect(isAsked()).toBe(false);
    act(() => { useEditorStore.setState({ orchestratorStatus: 'executing' }); });
    expect(isAsked()).toBe(true);
    act(() => { useEditorStore.setState({ orchestratorStatus: 'completed' }); });
    expect(isAsked()).toBe(false);
  });
});
