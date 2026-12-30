import { useSyncExternalStore } from 'react';

/** How far the engine's download is, for the page to show (#10688). */
export interface DownloadProgress {
  receivedBytes: number;
  /** Null when the size is not known, or was wrong. */
  totalBytes: number | null;
  /** `retrying` from a broken connection to the next byte, `done` after the last one. */
  state: 'running' | 'retrying' | 'done';
}

/** The page draws again only after this much more, or after this long. */
const STEP_BYTES = 512 * 1024;
const STEP_MS = 1000;

let current: DownloadProgress | null = null;
let shownAt = 0;
const listeners = new Set<() => void>();

function show(next: DownloadProgress | null): void {
  current = next;
  shownAt = performance.now();
  listeners.forEach((listener) => listener());
}

/**
 * Report the running download.
 * @param receivedBytes Unpacked bytes received by the running attempt; less than before after a new start.
 * @param totalBytes The unpacked size of the file, or null.
 */
export function setDownloadProgress(receivedBytes: number, totalBytes: number | null): void {
  const total = totalBytes !== null && receivedBytes <= totalBytes ? totalBytes : null;
  if (
    current?.state === 'running' && total === current.totalBytes && receivedBytes !== total
    && receivedBytes >= current.receivedBytes && receivedBytes - current.receivedBytes < STEP_BYTES
    && performance.now() - shownAt < STEP_MS
  ) return;
  show({ receivedBytes, totalBytes: total, state: 'running' });
}

/** Say that the connection broke and a new attempt follows, or that the last byte is there. */
export function setDownloadState(state: 'retrying' | 'done'): void {
  show({ receivedBytes: 0, totalBytes: null, ...current, state });
}

/** Forget the last download. */
export function clearDownloadProgress(): void {
  if (current) show(null);
}

/** The running or last download of the engine, or null before the first byte. */
export function useDownloadProgress(): DownloadProgress | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => current,
    () => null,
  );
}
