import { useSyncExternalStore } from 'react';
import type { DownloadProgress } from './progressNumbers';

export { megabytes, percentOf, type DownloadProgress } from './progressNumbers';

/** The page draws again only after this much more. */
const STEP_BYTES = 512 * 1024;

let current: DownloadProgress | null = null;
const listeners = new Set<() => void>();

/**
 * Report the running download.
 * @param receivedBytes Unpacked bytes received by the running attempt; less than before after a new start.
 * @param totalBytes The unpacked size of the file, or null.
 */
export function setDownloadProgress(receivedBytes: number, totalBytes: number | null): void {
  const total = totalBytes !== null && receivedBytes <= totalBytes ? totalBytes : null;
  if (
    current && total === current.totalBytes && receivedBytes !== total
    && receivedBytes >= current.receivedBytes && receivedBytes - current.receivedBytes < STEP_BYTES
  ) return;
  current = { receivedBytes, totalBytes: total };
  listeners.forEach((listener) => listener());
}

/** Forget the last download. */
export function clearDownloadProgress(): void {
  if (!current) return;
  current = null;
  listeners.forEach((listener) => listener());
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
