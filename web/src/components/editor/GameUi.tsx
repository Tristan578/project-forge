'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getRunningSession, onRunningSession } from '@/lib/gameSession/runningSession';
import { createUiRenderer, type Insets, type TooSmall, type UiRenderer } from '@/lib/gameUi/uiRenderer';
import { useEditorStore } from '@/stores/editorStore';

const none = () => null;
const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * The menus and HUDs of the game that the editor plays, over its canvas.
 *
 * They can be a stranger's. So they stay in this box, which cuts them off and has a stacking
 * order of its own: put it before every control of the editor, and those are above it.
 */
export function GameUi({ canvasId, insets = NO_INSETS, onTooSmall = null }: {
  canvasId: string; insets?: Insets | undefined; onTooSmall?: ((found: TooSmall[]) => void) | null;
}) {
  const session = useSyncExternalStore(onRunningSession, getRunningSession, none);
  const stop = useEditorStore((s) => s.stop);
  const root = useRef<HTMLDivElement>(null);
  const drawn = useRef<UiRenderer | null>(null);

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
    drawn.current = renderer;
    return () => {
      drawn.current = null;
      renderer.destroy();
    };
  }, [session, canvasId, stop]);
  // After the renderer is made, and again for another device: a menu keeps its state and focus.
  useEffect(() => { drawn.current?.setInsets(insets); }, [session, canvasId, stop, insets]);
  useEffect(() => {
    drawn.current?.watchSizes(onTooSmall);
    return () => onTooSmall?.([]);
  }, [session, canvasId, stop, onTooSmall]);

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
