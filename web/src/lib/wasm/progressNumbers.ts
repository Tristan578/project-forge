/** How far a download is, in words for a person. Free of React, for the player's frame. */
export interface DownloadProgress {
  receivedBytes: number;
  /** Null when the size is not known, or was wrong. */
  totalBytes: number | null;
}

export const megabytes = (bytes: number): string => (bytes / 1_000_000).toFixed(0);
/** Whole percent, or `null` when the size is not known. */
export const percentOf = ({ receivedBytes, totalBytes }: DownloadProgress): number | null =>
  (totalBytes && receivedBytes <= totalBytes ? Math.floor((receivedBytes / totalBytes) * 100) : null);
