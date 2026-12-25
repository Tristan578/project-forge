/**
 * Hook for tracking engine initialization status with timeout detection and retry logic.
 */

import { reloadOnPurpose } from '@/lib/navigation/leaveOnPurpose';
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  type InitPhase,
  type InitEvent,
  logInitEvent,
  clearInitEvents,
} from '@/lib/initLog';

import { DOWNLOAD_STALL_TIMEOUT_MS, ENGINE_GLOBAL_TIMEOUT_MS } from '@/lib/config/timeouts';
import { useDownloadProgress, type DownloadProgress } from '@/lib/wasm/downloadProgress';

// Timeout thresholds in milliseconds
const PHASE_TIMEOUTS: Partial<Record<InitPhase, number>> = {
  // Since the last news of the download. A little longer than the download itself waits before it
  // starts again, so this is for what comes before it, which does not start again by itself.
  wasm_loading: DOWNLOAD_STALL_TIMEOUT_MS + 5_000,
  renderer_init: 15_000,
};
const GLOBAL_TIMEOUT = ENGINE_GLOBAL_TIMEOUT_MS;
const MAX_RETRIES = 3;

export interface PhaseStatus {
  phase: InitPhase;
  duration: number;
  status: 'done' | 'active' | 'pending';
  message?: string | undefined;
  error?: string | undefined;
}

export interface EngineStatus {
  currentPhase: InitPhase | null;
  phases: PhaseStatus[];
  totalElapsed: number;
  error: string | null;
  isTimedOut: boolean;
  timeoutPhase: InitPhase | null;
  retryCount: number;
  canRetry: boolean;
  isReady: boolean;
}

// Event emitter for cross-hook communication
type StatusListener = (event: InitEvent) => void;
const listeners: Set<StatusListener> = new Set();

export function emitStatusEvent(event: InitEvent): void {
  listeners.forEach((listener) => listener(event));
}

// Ordered phases for display
const PHASE_ORDER: InitPhase[] = [
  'wasm_loading',
  'wasm_loaded',
  'engine_starting',
  'bevy_plugins',
  'renderer_init',
  'scene_setup',
  'ready',
];

const PHASE_LABELS: Record<InitPhase, string> = {
  wasm_loading: 'Loading WASM module',
  wasm_loaded: 'WASM module loaded',
  engine_starting: 'Starting engine',
  bevy_plugins: 'Registering plugins',
  renderer_init: 'Initializing renderer',
  scene_setup: 'Setting up scene',
  ready: 'Ready',
  error: 'Error',
};

export function useEngineStatus(): EngineStatus & {
  retry: () => void;
  logEvent: (phase: InitPhase, message?: string, error?: string) => void;
} {
  const [events, setEvents] = useState<InitEvent[]>([]);
  const [retryCount, setRetryCount] = useState(0);
  const [timedOut, setIsTimedOut] = useState(false);
  const download = useDownloadProgress();
  const [stalledAt, setStalledAt] = useState<DownloadProgress | null>(null);
  const [timeoutPhase, setTimeoutPhase] = useState<InitPhase | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const phaseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Get current phase from events
  const currentPhase = events.length > 0 ? events[events.length - 1].phase : null;
  const isReady = currentPhase === 'ready';
  // A download that goes on again has not timed out after all.
  const isTimedOut = timedOut
    && (timeoutPhase !== 'wasm_loading' || (currentPhase === 'wasm_loading' && download === stalledAt));
  const hasError = events.some((e) => e.phase === 'error');
  const error = events.find((e) => e.error)?.error ?? null;

  // Clear timeouts
  const clearTimeouts = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (phaseTimeoutRef.current) {
      clearTimeout(phaseTimeoutRef.current);
      phaseTimeoutRef.current = null;
    }
  }, []);

  // Log an event
  const logEvent = useCallback(
    (phase: InitPhase, message?: string, eventError?: string) => {
      const event = logInitEvent(phase, message, eventError);
      setEvents((prev) => [...prev, event]);
      emitStatusEvent(event);
    },
    []
  );

  // Handle incoming events
  useEffect(() => {
    const handleEvent = (event: InitEvent) => {
      setEvents((prev) => {
        // Avoid duplicates
        if (prev.some((e) => e.phase === event.phase && e.timestamp === event.timestamp)) {
          return prev;
        }
        return [...prev, event];
      });
    };

    listeners.add(handleEvent);
    return () => {
      listeners.delete(handleEvent);
    };
  }, []);

  // Set up timeouts when phase changes
  useEffect(() => {
    if (isReady || hasError || isTimedOut) {
      clearTimeouts();
      return;
    }

    // Phase-specific timeout
    // The compiler, which works on after the last byte, has a limit of its own in `useEngine`.
    const preparing = currentPhase === 'wasm_loading' && download?.state === 'done';
    if (currentPhase && PHASE_TIMEOUTS[currentPhase] && !preparing) {
      phaseTimeoutRef.current = setTimeout(() => {
        setIsTimedOut(true);
        setTimeoutPhase(currentPhase);
        setStalledAt(download);
        if (currentPhase !== 'wasm_loading') logEvent('error', `Phase "${currentPhase}" timed out`);
      }, PHASE_TIMEOUTS[currentPhase]);
    }

    // A download may take as long as it takes.
    if (currentPhase === 'wasm_loading') return clearTimeouts;

    // Global timeout for everything after the download, or since the start when there was none
    const lastEventTime = events.length > 0 ? events[events.length - 1].timestamp : 0;
    const downloadEvent = events.findLastIndex((e) => e.phase === 'wasm_loading');
    const startedAt = downloadEvent === -1 ? 0 : events[downloadEvent + 1]?.timestamp ?? lastEventTime;
    const remaining = GLOBAL_TIMEOUT - (lastEventTime - startedAt);
    if (remaining > 0) {
      timeoutRef.current = setTimeout(() => {
        setIsTimedOut(true);
        setTimeoutPhase(currentPhase);
        logEvent('error', 'Initialization timed out');
      }, remaining);
    }

    return clearTimeouts;
  }, [currentPhase, isReady, hasError, isTimedOut, clearTimeouts, logEvent, events, download]);

  // Build phase status list
  const phases: PhaseStatus[] = PHASE_ORDER.map((phase) => {
    const phaseEvents = events.filter((e) => e.phase === phase);
    const lastEvent = phaseEvents[phaseEvents.length - 1];

    let status: 'done' | 'active' | 'pending' = 'pending';
    if (lastEvent) {
      status = phase === 'wasm_loading' && currentPhase === 'wasm_loading' ? 'active' : 'done';
    } else if (phase === currentPhase) {
      status = 'active';
    } else {
      // Check if we've passed this phase
      const currentIndex = currentPhase ? PHASE_ORDER.indexOf(currentPhase) : -1;
      const phaseIndex = PHASE_ORDER.indexOf(phase);
      if (phaseIndex < currentIndex) {
        status = 'done';
      }
    }

    return {
      phase,
      duration: lastEvent?.timestamp ?? 0,
      status,
      message: lastEvent?.message ?? PHASE_LABELS[phase],
      error: lastEvent?.error,
    };
  });

  // Calculate total elapsed from last event timestamp
  const totalElapsed = events.length > 0
    ? events[events.length - 1].timestamp
    : 0;

  // Retry function
  const retry = useCallback(() => {
    if (retryCount >= MAX_RETRIES) return;

    clearTimeouts();
    clearInitEvents();
    setEvents([]);
    setIsTimedOut(false);
    setTimeoutPhase(null);
    setRetryCount((prev) => prev + 1);

    // Reload the page to retry
    if (typeof window !== 'undefined') {
      reloadOnPurpose();
    }
  }, [retryCount, clearTimeouts]);

  return {
    currentPhase,
    phases,
    totalElapsed,
    error,
    isTimedOut,
    timeoutPhase,
    retryCount,
    canRetry: retryCount < MAX_RETRIES && !isReady,
    isReady,
    retry,
    logEvent,
  };
}

// Export for external use
export { PHASE_LABELS };
