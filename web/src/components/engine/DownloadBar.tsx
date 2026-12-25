'use client';

import { useDownloadProgress } from '@/lib/wasm/downloadProgress';
import { describeDownload } from '@/lib/wasm/progressNumbers';

/** The engine's download in numbers that move, so that a slow line does not look like a standstill. */
export function DownloadBar() {
  const { label, amount, percent, isDone } = describeDownload(useDownloadProgress());
  return (
    <div className="mt-4">
      <div className="mb-1 flex justify-between text-xs text-zinc-400">
        <span id="engine-download-label" aria-live="polite">{label}</span>
        <span>{amount}</span>
      </div>
      <div
        role="progressbar"
        aria-labelledby="engine-download-label"
        {...(percent !== null
          ? { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent }
          : { 'aria-valuetext': amount })}
        className="h-2 overflow-hidden rounded bg-zinc-800"
      >
        <div
          className={`h-full bg-blue-500 ${percent === null ? 'w-1/3' : ''} ${percent === null || isDone ? 'animate-pulse' : ''}`}
          style={percent !== null ? { width: `${percent}%` } : undefined}
        />
      </div>
    </div>
  );
}
