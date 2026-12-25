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
import {
  envelope, PROTOCOL_VERSION, readFrameMessage, type FrameMessage, type LevelAnswer, type LevelName, type PageMessage, type PlayerFailure,
} from '@/lib/play/playerMessages';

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
  /** The game has parts that `scene` is without. The frame tells the visitor. */
  missing: boolean;
  /** All scenes of the game, `scene` first. Without it there is only that one. */
  levels?: LevelName[] | undefined;
  /** Get another of them for the frame. Must not reject. */
  loadLevel: (id: string, signal: AbortSignal) => Promise<LevelAnswer>;
  /** Every message but `ready`, `failed` and `level-wanted`. */
  onMessage: (message: FrameMessage) => void;
  /** Called at most once. The frame is not listened to after it. */
  onFailed: (reason: FrameFailure) => void;
}

export function PlayerFrame({ player: { origin, url, engineRoot }, title, scene, scripts, missing, levels, loadLevel, onMessage, onFailed }: PlayerFrameProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let started = false;
    let reports = 0;
    const loads = new AbortController();
    /** Scenes that are on their way. */
    const asked = new Set<string>();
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
        const start: PageMessage = { type: 'start', title, scene, engineRoot, scripts, missing, ...(levels ? { levels } : {}) };
        frame.postMessage(envelope(start), origin);
      } else if (message?.type === 'level-wanted') {
        const { id } = message;
        // The frame runs what strangers made, so it gets nothing but the scenes of this game.
        if (asked.has(id) || !levels?.some((level) => level.id === id)) return;
        asked.add(id);
        void loadLevel(id, loads.signal).then((answer) => {
          asked.delete(id);
          if (!loads.signal.aborted) frame.postMessage(envelope({ type: 'level', id, ...answer }), origin);
        });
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
      loads.abort();
      window.removeEventListener('message', listen);
    };
    window.addEventListener('message', listen);
    return stop;
  }, [origin, engineRoot, title, scene, scripts, missing, levels, loadLevel, onMessage, onFailed]);

  // A notch covers part of the page, and only the page can measure it.
  useEffect(() => {
    const frame = frameRef.current;
    const probe = probeRef.current;
    if (!ready || !frame || !probe) return;
    const send = () => {
      const { left, top, right, bottom } = frame.getBoundingClientRect();
      const { paddingTop, paddingRight, paddingBottom, paddingLeft } = getComputedStyle(probe);
      const covered = (padding: string, away: number) => Math.max(0, (parseFloat(padding) || 0) - Math.max(0, away));
      frame.contentWindow?.postMessage(envelope({
        type: 'insets',
        top: covered(paddingTop, top), right: covered(paddingRight, window.innerWidth - right),
        bottom: covered(paddingBottom, window.innerHeight - bottom), left: covered(paddingLeft, left),
      }), origin);
    };
    send();
    // Turning the phone and full screen change the size of the frame, and with it these.
    const observer = new ResizeObserver(send);
    observer.observe(frame);
    window.addEventListener('resize', send);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', send);
    };
  }, [ready, origin]);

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
      <div
        ref={probeRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute h-0 w-0 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)]"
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
