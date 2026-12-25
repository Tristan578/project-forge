'use client';

import { megabytes, percentOf, useDownloadProgress } from '@/lib/wasm/downloadProgress';

/** The engine's download in numbers that move, so that a slow line does not look like a standstill. */
export function DownloadBar({ label }: { label: string }) {
  const progress = useDownloadProgress() ?? { receivedBytes: 0, totalBytes: null };
  const percent = percentOf(progress);
  return (
    <div className="mt-4">
      <div className="mb-1 flex justify-between text-xs text-zinc-400">
        <span id="engine-download-label">{label}</span>
        <span>{percent !== null ? `${percent}%` : `${megabytes(progress.receivedBytes)} MB`}</span>
      </div>
      <div
        role="progressbar"
        aria-labelledby="engine-download-label"
        {...(percent !== null
          ? { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent }
          : { 'aria-valuetext': `${megabytes(progress.receivedBytes)} MB` })}
        className="h-2 overflow-hidden rounded bg-zinc-800"
      >
        <div
          className={`h-full bg-blue-500 ${percent === null ? 'w-1/3 animate-pulse' : ''}`}
          style={percent !== null ? { width: `${percent}%` } : undefined}
        />
      </div>
    </div>
  );
}
