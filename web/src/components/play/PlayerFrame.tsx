'use client';

/**
 * The published-game player on an origin of its own
 * (specs/2026-12-22-published-game-runtime.md, section 5.4). This page keeps the title, the
 * share, remix and report buttons, and the error screens. The frame has the engine and
 * everything the creator made.
 */

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { PLAYER_FRAME_READY_TIMEOUT_MS } from '@/lib/config/timeouts';
import type { GamePlayerAddress } from '@/lib/play/gamePlayer';
import { envelope, PROTOCOL_VERSION, readFrameMessage, type FrameMessage, type PlayerFailure } from '@/lib/play/playerMessages';

/**
 * `allow-same-origin` is safe here only because the frame's origin is not ours: it keeps
 * its own. No forms, popups, modals or navigation of the tab.
 */
const SANDBOX = 'allow-scripts allow-same-origin allow-pointer-lock';

/** Reports beyond this many from one frame are dropped, so that a fault that repeats cannot flood Sentry. */
const MAX_REPORTS = 20;
const MAX_COMMAND_ERRORS = 5;

/** `unreachable`: it never became ready. `version`: it is not the one this page was made with. */
export type FrameFailure = PlayerFailure | 'unreachable' | 'version';

interface PlayerFrameProps {
  player: GamePlayerAddress;
  title: string;
  scene: unknown;
  /** Whether the game's scripts may run. */
  scripts: boolean;
  /** Every message but `ready` and `failed`. */
  onMessage: (message: FrameMessage) => void;
  /** Called at most once. The frame is not listened to after it. */
  onFailed: (reason: FrameFailure) => void;
}

export function PlayerFrame({ player: { origin, url, engineRoot }, title, scene, scripts, onMessage, onFailed }: PlayerFrameProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let started = false;
    let reports = 0;
    let commandErrors = 0;
    const fail = (reason: FrameFailure) => {
      stop();
      onFailed(reason);
    };
    const timer = setTimeout(() => fail('unreachable'), PLAYER_FRAME_READY_TIMEOUT_MS);
    const listen = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== origin) return;
      const message = readFrameMessage(event.data);
      if (message?.type === 'ready') {
        if (started) return;
        started = true;
        clearTimeout(timer);
        if (message.version !== PROTOCOL_VERSION) {
          fail('version');
          return;
        }
        setReady(true);
        frame.postMessage(envelope({ type: 'start', title, scene, engineRoot, scripts }), origin);
      } else if (message?.type === 'failed') {
        fail(message.reason);
      } else if (message) {
        const isReport = message.type === 'render-error' || message.type === 'origin-skipped' || message.type === 'refused'
          || message.type === 'scripts-stopped';
        if (isReport && ++reports > MAX_REPORTS) return;
        // Counted apart, so that they never keep a render error from being shown.
        if (message.type === 'command-error' && ++commandErrors > MAX_COMMAND_ERRORS) return;
        onMessage(message);
      }
    };
    const stop = () => {
      clearTimeout(timer);
      window.removeEventListener('message', listen);
    };
    window.addEventListener('message', listen);
    return stop;
  }, [origin, engineRoot, title, scene, scripts, onMessage, onFailed]);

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
