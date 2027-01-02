/**
 * Unit tests for useCelebrations hook.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { openDialogLayer } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';

// Mock checkMilestone
const mockCheckMilestone = vi.fn();
vi.mock('@/lib/celebrations/milestones', () => ({
  checkMilestone: (id: string) => mockCheckMilestone(id),
  recordMilestone: vi.fn(),
}));

// Must import AFTER mocking
import { useCelebrations } from '../useCelebrations';

describe('useCelebrations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckMilestone.mockReturnValue(null);
    // Reset store state
    useEditorStore.setState({
      nodeCount: 0,
      engineMode: 'edit',
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe('initial state', () => {
    it('starts with no active celebration', () => {
      const { result } = renderHook(() => useCelebrations());
      expect(result.current.activeCelebration).toBeNull();
    });
  });

  describe('dismissCelebration', () => {
    it('removes the current celebration from the queue', () => {
      mockCheckMilestone.mockReturnValue({ title: 'Test', message: 'Hello' });

      const { result } = renderHook(() => useCelebrations());

      act(() => {
        result.current.triggerMilestone('FIRST_SCENE');
      });

      expect(result.current.activeCelebration).not.toBeNull();

      act(() => {
        result.current.dismissCelebration(result.current.activeCelebration!.id);
      });

      expect(result.current.activeCelebration).toBeNull();
    });

    it('advances to the next celebration in the queue', () => {
      mockCheckMilestone
        .mockReturnValueOnce({ title: 'First', message: 'Msg 1' })
        .mockReturnValueOnce({ title: 'Second', message: 'Msg 2' });

      const { result } = renderHook(() => useCelebrations());

      act(() => {
        result.current.triggerMilestone('FIRST_SCENE');
        result.current.triggerMilestone('ENTITY_COUNT_50');
      });

      expect(result.current.activeCelebration?.title).toBe('First');

      act(() => {
        result.current.dismissCelebration(result.current.activeCelebration!.id);
      });

      expect(result.current.activeCelebration?.title).toBe('Second');
    });
  });

  it('ignores a duplicate dismissal for the previous note', () => {
    mockCheckMilestone
      .mockReturnValueOnce({ title: 'First', message: 'Msg 1' })
      .mockReturnValueOnce({ title: 'Second', message: 'Msg 2' });
    const { result } = renderHook(() => useCelebrations());
    act(() => {
      result.current.triggerMilestone('FIRST_SCENE');
      result.current.triggerMilestone('ENTITY_COUNT_50');
    });
    const first = result.current.activeCelebration!.id;
    act(() => {
      result.current.dismissCelebration(first);
      result.current.dismissCelebration(first);
    });
    expect(result.current.activeCelebration?.title).toBe('Second');
  });

  it('does not dequeue a hidden note if its old timeout fires while a dialog opens', () => {
    mockCheckMilestone.mockReturnValue({ title: 'Keep me', message: 'Full interval' });
    const { result } = renderHook(() => useCelebrations());
    act(() => { result.current.triggerMilestone('FIRST_SCENE'); });
    const id = result.current.activeCelebration!.id;
    let dialog: ReturnType<typeof openDialogLayer>;
    act(() => { dialog = openDialogLayer(); });
    act(() => { result.current.dismissCelebration(id); });
    act(() => { dialog.close(); });
    expect(result.current.activeCelebration?.id).toBe(id);
  });

  describe('triggerMilestone', () => {
    it('enqueues a celebration when checkMilestone returns data', () => {
      mockCheckMilestone.mockReturnValue({ title: 'Milestone!', message: 'You did it.' });

      const { result } = renderHook(() => useCelebrations());

      act(() => {
        result.current.triggerMilestone('FIRST_SCENE');
      });

      expect(result.current.activeCelebration).toEqual(
        expect.objectContaining({ title: 'Milestone!', message: 'You did it.' }),
      );
    });

    it('does not enqueue when checkMilestone returns null', () => {
      mockCheckMilestone.mockReturnValue(null);

      const { result } = renderHook(() => useCelebrations());

      act(() => {
        result.current.triggerMilestone('FIRST_SCENE');
      });

      expect(result.current.activeCelebration).toBeNull();
    });
  });

  describe('store subscription — entity counts', () => {
    it('fires ENTITY_COUNT_50 when crossing the 50-entity threshold', () => {
      mockCheckMilestone.mockImplementation((id: string) => {
        if (id === 'ENTITY_COUNT_50') return { title: '50 entities!', message: 'Nice scene.' };
        return null;
      });

      useEditorStore.setState({ nodeCount: 49 });
      const { result } = renderHook(() => useCelebrations());

      act(() => {
        useEditorStore.setState({ nodeCount: 50 });
      });

      expect(result.current.activeCelebration?.title).toBe('50 entities!');
    });

    it('fires ENTITY_COUNT_100 when crossing the 100-entity threshold', () => {
      mockCheckMilestone.mockImplementation((id: string) => {
        if (id === 'ENTITY_COUNT_100') return { title: '100 entities!', message: 'Impressive.' };
        return null;
      });

      useEditorStore.setState({ nodeCount: 99 });
      const { result } = renderHook(() => useCelebrations());

      act(() => {
        useEditorStore.setState({ nodeCount: 100 });
      });

      expect(result.current.activeCelebration?.title).toBe('100 entities!');
    });
  });

  describe('the first object and the first Play (#10805)', () => {
    it('put no card over the view', () => {
      mockCheckMilestone.mockReturnValue({ title: 'Card', message: 'Over the game' });
      const { result } = renderHook(() => useCelebrations());

      act(() => { useEditorStore.setState({ nodeCount: 1 }); });
      act(() => { useEditorStore.setState({ engineMode: 'play' }); });

      expect(result.current.activeCelebration).toBeNull();
    });
  });

  describe('while a game runs (#10811)', () => {
    beforeEach(() => { mockCheckMilestone.mockReturnValue({ title: '50 objects!', message: 'Keep building.' }); });

    it('shows nothing, and shows what was due after Stop', () => {
      const { result } = renderHook(() => useCelebrations());
      act(() => { useEditorStore.setState({ nodeCount: 50 }); });
      act(() => { useEditorStore.setState({ engineMode: 'play' }); });
      expect(result.current.activeCelebration).toBeNull();
      act(() => { useEditorStore.setState({ engineMode: 'edit' }); });
      expect(result.current.activeCelebration?.title).toBe('50 objects!');
    });

    it('does not count what a script makes', () => {
      renderHook(() => useCelebrations());
      // One after the other, as the engine reports them.
      act(() => { useEditorStore.setState({ nodeCount: 10 }); });
      act(() => { useEditorStore.setState({ engineMode: 'play' }); });
      act(() => { useEditorStore.setState({ nodeCount: 60 }); });
      act(() => { useEditorStore.setState({ engineMode: 'edit' }); });
      act(() => { useEditorStore.setState({ sceneModified: true }); });
      act(() => { useEditorStore.setState({ nodeCount: 10 }); });
      expect(mockCheckMilestone).not.toHaveBeenCalled();

      act(() => { useEditorStore.setState({ nodeCount: 50 }); });
      expect(mockCheckMilestone).toHaveBeenCalledExactlyOnceWith('ENTITY_COUNT_50');
    });

    it('counts on after a game that made nothing', () => {
      renderHook(() => useCelebrations());
      act(() => { useEditorStore.setState({ nodeCount: 49 }); });
      act(() => { useEditorStore.setState({ engineMode: 'play' }); });
      act(() => { useEditorStore.setState({ engineMode: 'edit' }); });
      act(() => { useEditorStore.setState({ nodeCount: 50 }); });
      expect(mockCheckMilestone).toHaveBeenCalledExactlyOnceWith('ENTITY_COUNT_50');
    });
  });

  it('waits behind an open dialog, and is shown when that closes (#10811)', () => {
    mockCheckMilestone.mockReturnValue({ title: '50 objects!', message: 'Keep building.' });
    const { result } = renderHook(() => useCelebrations());
    let dialog = openDialogLayer();
    act(() => { useEditorStore.setState({ nodeCount: 50 }); });
    expect(result.current.activeCelebration).toBeNull();
    act(() => { dialog.close(); });
    expect(result.current.activeCelebration?.title).toBe('50 objects!');
    act(() => { dialog = openDialogLayer(); });
    expect(result.current.activeCelebration).toBeNull();
    act(() => { dialog.close(); });
  });

  describe('no spurious re-renders from bare store reads (PF-872 regression)', () => {
    it('returns stable function references across renders', () => {
      const { result, rerender } = renderHook(() => useCelebrations());

      const firstDismiss = result.current.dismissCelebration;
      const firstTrigger = result.current.triggerMilestone;

      rerender();

      expect(result.current.dismissCelebration).toBe(firstDismiss);
      expect(result.current.triggerMilestone).toBe(firstTrigger);
    });
  });
});
