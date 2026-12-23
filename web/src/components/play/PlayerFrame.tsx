'use client';

/**
 * The published-game player on its own origin (specs/2026-12-22-published-game-runtime.md,
 * section 5.4). This page keeps the title, the share, remix and report buttons, and the
 * error screens. The frame has the engine and everything the creator made.
 */

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { PLAYER_FRAME_READY_TIMEOUT_MS } from '@/lib/config/timeouts';
import { playEngineCdnRoot } from '@/lib/engine/loadPlayEngine';
import { envelope, readFrameMessage, type FrameMessage } from '@/lib/play/playerMessages';

/**
 * `allow-same-origin` is safe here only because the frame's origin is not ours: it keeps
 * its own. No forms, popups, modals or navigation of the tab.
 */
const SANDBOX = 'allow-scripts allow-same-origin allow-pointer-lock';

/** Reports beyond this many from one frame are dropped, so that a fault that repeats cannot flood Sentry. */
const MAX_REPORTS = 20;

interface PlayerFrameProps {
  origin: string;
  url: string;
  title: string;
  scene: unknown;
  /** Every message but `ready`. A frame that never becomes ready is reported as `failed`. */
  onMessage: (message: FrameMessage) => void;
}

export function PlayerFrame({ origin, url, title, scene, onMessage }: PlayerFrameProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let reports = 0;
    const timer = setTimeout(
      () => onMessage({ type: 'status', state: 'failed', reason: 'The game player could not be reached. Check your connection and try again.' }),
      PLAYER_FRAME_READY_TIMEOUT_MS,
    );
    const listen = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== origin) return;
      const message = readFrameMessage(event.data);
      if (!message) return;
      if (message.type === 'ready') {
        clearTimeout(timer);
        setReady(true);
        frame.postMessage(envelope({ type: 'start', title, scene, engineRoot: playEngineCdnRoot() }), origin);
        return;
      }
      if ((message.type === 'render-error' || message.type === 'problem') && ++reports > MAX_REPORTS) return;
      onMessage(message);
    };
    window.addEventListener('message', listen);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('message', listen);
    };
  }, [origin, title, scene, onMessage]);

  return (
    <>
      <iframe
        ref={frameRef}
        src={url}
        title={`${title}, game`}
        sandbox={SANDBOX}
        allow="autoplay; fullscreen; gamepad"
        referrerPolicy="no-referrer"
        className="absolute inset-0 block h-full w-full border-0"
      />
      {!ready && (
        <div role="status" className="absolute inset-0 flex flex-col items-center justify-center bg-zinc-950">
          <Loader2 aria-hidden="true" size={32} className="mb-3 animate-spin text-zinc-400" />
          <p className="text-sm text-zinc-400">Loading game...</p>
        </div>
      )}
    </>
  );
}
