'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getRunningSession, onRunningSession } from '@/lib/gameSession/runningSession';
import { createUiRenderer } from '@/lib/gameUi/uiRenderer';
import { useEditorStore } from '@/stores/editorStore';

const none = () => null;

/**
 * The menus and HUDs of the game that the editor plays, over its canvas.
 *
 * They can be a stranger's. So they stay in this box, which cuts them off and has a stacking
 * order of its own: put it before every control of the editor, and those are above it.
 */
export function GameUi({ canvasId }: { canvasId: string }) {
  const session = useSyncExternalStore(onRunningSession, getRunningSession, none);
  const stop = useEditorStore((s) => s.stop);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const game = document.getElementById(canvasId);
    if (!session || !game || !root.current) return;
    const renderer = createUiRenderer({
      root: root.current, game, session,
      escape: () => {
        stop();
        return true;
      },
      hasPageAround: true,
      // The person has just pressed Play, or asked for a game. Someone who types is left alone.
      mayTakeFocusAtStart: (element) => element.closest('input, textarea, select, [contenteditable], [role="dialog"]') === null,
    });
    return renderer.destroy;
  }, [session, canvasId, stop]);

  return (
    <div
      ref={root}
      data-testid="game-ui"
      className="pointer-events-none absolute inset-0 isolate z-0 overflow-hidden"
      // The shortcut that stops Play leaves out inputs, and a slider is one (`Sidebar.tsx`).
      onKeyDown={(event) => {
        if (event.key !== 'p' || !(event.ctrlKey || event.metaKey) || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        stop();
      }}
    />
  );
}
