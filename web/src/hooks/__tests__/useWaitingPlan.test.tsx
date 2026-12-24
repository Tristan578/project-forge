import { cleanup, renderHook } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearProjectStart, stashProjectStart } from '@/lib/onboarding/projectStart';
import { useEditorStore } from '@/stores/editorStore';
import { BUILD_LEFT_MESSAGE } from '@/stores/slices/orchestratorSlice';
import { useWaitingPlan } from '../useWaitingPlan';

vi.mock('sonner', () => ({ toast: { info: vi.fn(), dismiss: vi.fn(), success: vi.fn(), error: vi.fn() } }));

const show = vi.fn();
const open = (state: Partial<ReturnType<typeof useEditorStore.getState>>) => {
  useEditorStore.setState({ projectId: 'a', orchestratorError: null, ...state });
  return renderHook(() => useWaitingPlan(show));
};

describe('useWaitingPlan (#10663)', () => {
  beforeEach(() => { vi.clearAllMocks(); clearProjectStart('a'); });
  afterEach(() => { cleanup(); useEditorStore.setState({ projectId: null, orchestratorStatus: 'idle', orchestratorError: null }); });

  it.each([
    [{ orchestratorStatus: 'awaiting_approval' as const }, 'The plan for your game is still waiting for you.'],
    [{ orchestratorStatus: 'decomposing' as const }, 'Your game is still being planned.'],
    [{ orchestratorStatus: 'awaiting_approval' as const, orchestratorError: BUILD_LEFT_MESSAGE }, BUILD_LEFT_MESSAGE],
  ])('says what is there, and shows it: %o', (state, text) => {
    const { unmount } = open(state);
    const [message, options] = vi.mocked(toast.info).mock.calls[0];
    expect(message).toBe(text);
    (options?.action as unknown as { onClick: () => void }).onClick();
    expect(show).toHaveBeenCalledTimes(1);
    // It must not follow the person to another page.
    unmount();
    expect(toast.dismiss).toHaveBeenCalledWith(options?.id);
  });

  it('says nothing without a plan, or when the dialog opens by itself', () => {
    open({ orchestratorStatus: 'idle' });
    cleanup();
    stashProjectStart('a', { kind: 'description', text: 'cats' });
    open({ orchestratorStatus: 'awaiting_approval' });
    expect(toast.info).not.toHaveBeenCalled();
  });
});
