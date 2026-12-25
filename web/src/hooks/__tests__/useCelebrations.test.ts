/**
 * Unit tests for useCelebrations hook.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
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
        result.current.dismissCelebration();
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
        result.current.dismissCelebration();
      });

      expect(result.current.activeCelebration?.title).toBe('Second');
    });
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
      act(() => { useEditorStore.setState({ engineMode: 'play', nodeCount: 60 }); });
      act(() => { useEditorStore.setState({ engineMode: 'edit', nodeCount: 10 }); });
      expect(mockCheckMilestone).not.toHaveBeenCalled();
    });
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
