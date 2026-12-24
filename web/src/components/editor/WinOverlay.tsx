'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { getRunningSession, onRunningSession } from '@/lib/gameSession/runningSession';
import { MENU_WAIT_MS } from '@/lib/gameUi/menuInput';
import { useEditorStore } from '@/stores/editorStore';

const none = () => null;
const no = () => false;
const BUTTON = 'pointer-events-auto rounded-lg px-4 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-300';

/** Says that the game was won, for a game that has no end screen of its own. */
export function WinOverlay() {
  const session = useSyncExternalStore(onRunningSession, getRunningSession, none);
  const stop = useEditorStore((s) => s.stop);
  const isShown = useSyncExternalStore(
    useCallback((changed: () => void) => session?.onChange(changed) ?? (() => {}), [session]),
    () => session?.showsWin() ?? false,
    no,
  );

  const shownAt = useRef(0);
  useEffect(() => { if (isShown) shownAt.current = performance.now(); }, [isShown]);
  /** Not for a press that was meant for the game. */
  const press = (action: () => void) => () => { if (performance.now() - shownAt.current >= MENU_WAIT_MS) action(); };

  return (
    // Always there, so that a screen reader hears what is put into it.
    <div role="status" aria-live="polite" className="pointer-events-none absolute inset-0 flex items-center justify-center">
      {isShown && (
        <div className="rounded-2xl bg-zinc-900/85 px-10 py-6 text-center shadow-2xl ring-1 ring-purple-500/40">
          <p className="text-4xl font-extrabold tracking-wide text-purple-300">You Win!</p>
          <div className="mt-4 flex justify-center gap-3">
            <button type="button" onClick={press(() => session?.restart())} className={`${BUTTON} bg-purple-600 text-white hover:bg-purple-500`}>Play again</button>
            <button type="button" onClick={press(stop)} className={`${BUTTON} bg-zinc-700 text-zinc-100 hover:bg-zinc-600`}>Stop</button>
          </div>
        </div>
      )}
    </div>
  );
}
