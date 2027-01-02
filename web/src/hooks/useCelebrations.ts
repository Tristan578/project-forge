'use client';

import { useState, useCallback, useEffect } from 'react';
import { isAnyDialogOpen, useIsDialogOpen } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';
import { checkMilestone, recordMilestone, type MilestoneId, type QuietMilestoneId } from '@/lib/celebrations/milestones';

export interface ActiveCelebration {
  id: string;
  title: string;
  message: string;
}

export interface UseCelebrationsReturn {
  /** The currently visible celebration, or null if none is active. */
  activeCelebration: ActiveCelebration | null;
  /** Dismiss the current celebration and advance the queue. */
  dismissCelebration: (id: string) => void;
  /** Manually trigger a milestone check (for external event sources). */
  triggerMilestone: (milestone: Exclude<MilestoneId, QuietMilestoneId>) => void;
}

let _celebrationCounter = 0;

function makeCelebrationId(): string {
  _celebrationCounter += 1;
  return `celebration-${_celebrationCounter}`;
}

/**
 * Tracks editor state and triggers celebration overlays when milestones are reached.
 *
 * - At most one celebration is visible at a time; extras are queued.
 * - Each milestone fires at most once per user (tracked in localStorage).
 * - Integrates with Zustand editor store to detect entity counts, play mode, etc.
 *
 * Implementation: subscribes to the Zustand store outside of React render using
 * `useEditorStore.subscribe()`. Subscription callbacks run outside render so they
 * are free to call setState without triggering the react-hooks/set-state-in-effect
 * lint rule (subscriptions are not effects).
 */
export function useCelebrations(): UseCelebrationsReturn {
  const [queue, setQueue] = useState<ActiveCelebration[]>([]);
  // Never over a running game or behind a dialog. What is due then waits, with all its time.
  const isEditing = useEditorStore((s) => s.engineMode === 'edit');
  const isDialogOpen = useIsDialogOpen();
  const activeCelebration = isEditing && !isDialogOpen && queue.length > 0 ? queue[0] : null;

  const enqueueData = useCallback((title: string, message: string) => {
    setQueue((prev) => [
      ...prev,
      { id: makeCelebrationId(), title, message },
    ]);
  }, []);

  const triggerMilestone = useCallback(
    (milestone: Exclude<MilestoneId, QuietMilestoneId>) => {
      const data = checkMilestone(milestone);
      if (data) enqueueData(data.title, data.message);
    },
    [enqueueData],
  );

  const dismissCelebration = useCallback((id: string) => {
    // A timer from the previous note, or one firing as a dialog/game opens,
    // must not dismiss a newer or currently hidden note.
    if (useEditorStore.getState().engineMode !== 'edit' || isAnyDialogOpen()) return;
    setQueue((prev) => prev[0]?.id === id ? prev.slice(1) : prev);
  }, []);

  // Subscribe to entity count changes outside of render (Zustand subscribe API).
  // This runs in a useEffect so the subscription is set up after mount and
  // cleaned up on unmount. The callback does NOT run during render.
  useEffect(() => {
    let prevCount = useEditorStore.getState().nodeCount;

    // What a script makes is the game's, and gone after Stop. The engine says that it is back in
    // Edit before it sends the graph without the game's objects, so their number is still there then.
    let gameCount: number | null = null;

    const unsub = useEditorStore.subscribe((state, previous) => {
      if (state.engineMode !== 'edit') return;
      const count = state.nodeCount;
      if (previous.engineMode !== 'edit') gameCount = previous.nodeCount;
      if (count === gameCount) return;
      gameCount = null;
      if (count === prevCount) return;

      if (prevCount < 50 && count >= 50) {
        const d = checkMilestone('ENTITY_COUNT_50');
        if (d) enqueueData(d.title, d.message);
      }
      if (prevCount < 100 && count >= 100) {
        const d = checkMilestone('ENTITY_COUNT_100');
        if (d) enqueueData(d.title, d.message);
      }

      prevCount = count;
    });

    return unsub;
  }, [enqueueData]);

  // Nothing for the first object or the first Play (#10805): a card would cover the view, and take
  // the Esc that stops the game.

  // The first game that AI built (#10170). Only a run that finishes counts: 'executing' ->
  // 'completed' is the one transition `runPipelineFromPlan` makes on success. Recorded only: the
  // dialog says that the game is ready, and a card lay over its "Play now" (#10811). The record
  // keeps "Build a Game with AI" ticked in the Getting Started list when the next run starts.
  useEffect(() => useEditorStore.subscribe((state, previous) => {
    if (previous.orchestratorStatus === 'executing' && state.orchestratorStatus === 'completed') recordMilestone('FIRST_AI_GENERATION');
  }), []);

  return { activeCelebration, dismissCelebration, triggerMilestone };
}
