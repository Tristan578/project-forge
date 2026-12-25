/** How far the engine's download is, for a person. Free of React, for the player's frame. */
export interface DownloadProgress {
  receivedBytes: number;
  /** Null when the size is not known, or was wrong. */
  totalBytes: number | null;
  /** `retrying` from a broken connection to the next byte, `done` after the last one. */
  state: 'running' | 'retrying' | 'done';
}

/** What the page says about a download; `null` before the first byte. */
export function describeDownload(progress: DownloadProgress | null): { label: string; amount: string; percent: number | null; isDone: boolean } {
  const { receivedBytes, totalBytes, state } = progress ?? { receivedBytes: 0, totalBytes: null, state: 'running' };
  const isDone = state === 'done' || (totalBytes !== null && receivedBytes === totalBytes);
  const percent = isDone ? 100 : totalBytes && receivedBytes <= totalBytes ? Math.floor((receivedBytes / totalBytes) * 100) : null;
  return {
    label: isDone ? 'Preparing the engine' : state === 'retrying' ? 'Connection lost, starting again' : 'Downloading the engine',
    amount: percent !== null ? `${percent}%` : `${(receivedBytes / 1_000_000).toFixed(0)} MB`,
    percent,
    isDone,
  };
}
