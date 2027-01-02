'use client';

import { Button, InlineAlert } from '@spawnforge/ui';
import { useMessageTurn } from '@/hooks/useMessageTurn';
import { useEngineStatus, PHASE_LABELS, type PhaseStatus } from '@/hooks/useEngineStatus';
import { copyInitLogToClipboard } from '@/lib/initLog';
import { setPreferredBackend } from '@/hooks/useEngine';
import { useDownloadProgress } from '@/lib/wasm/downloadProgress';
import type { InitPhase } from '@/lib/initLog';
import { useState } from 'react';

const GITHUB_ISSUES_URL = 'https://github.com/Tristan578/project-forge/issues/new';

function PhaseItem({ phase }: { phase: PhaseStatus }) {
  const icon =
    phase.status === 'done'
      ? '\u2713' // checkmark
      : phase.status === 'active'
        ? '\u23F3' // hourglass
        : '\u2022'; // bullet

  const textColor =
    phase.status === 'done'
      ? 'text-green-400'
      : phase.status === 'active'
        ? 'text-blue-400'
        : 'text-zinc-400';

  const timeStr =
    phase.status === 'done' && phase.duration > 0
      ? ` (${(phase.duration / 1000).toFixed(1)}s)`
      : '';

  return (
    <div className={`flex items-center gap-2 text-sm ${textColor}`}>
      <span className="w-4 text-center">{icon}</span>
      <span>
        {phase.message ?? PHASE_LABELS[phase.phase]}
        {timeStr}
      </span>
    </div>
  );
}

const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(0);

/** The download in numbers that move, so that a slow line does not look like a standstill. */
function DownloadBar() {
  const progress = useDownloadProgress();
  const { receivedBytes, totalBytes, state } = progress ?? { receivedBytes: 0, totalBytes: null, state: 'running' };
  const done = state === 'done' || (totalBytes !== null && receivedBytes === totalBytes);
  const percent = done ? 100 : totalBytes ? Math.floor((receivedBytes / totalBytes) * 100) : null;
  const label = done ? 'Preparing the engine' : state === 'retrying' ? 'Connection lost, starting again' : 'Downloading the engine';
  return (
    <div className="mt-4">
      <div className="mb-1 flex justify-between text-xs text-zinc-400">
        <span id="engine-download-label" aria-live="polite">{label}</span>
        <span>{percent !== null ? `${percent}%` : `${megabytes(receivedBytes)} MB`}</span>
      </div>
      <div
        role="progressbar"
        aria-labelledby="engine-download-label"
        {...(percent !== null
          ? { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent }
          : { 'aria-valuetext': `${megabytes(receivedBytes)} MB` })}
        className="h-2 overflow-hidden rounded bg-zinc-800"
      >
        <div
          className={`h-full bg-blue-500 ${percent === null ? 'w-1/3' : ''} ${percent === null || done ? 'animate-pulse' : ''}`}
          style={percent !== null ? { width: `${percent}%` } : undefined}
        />
      </div>
    </div>
  );
}

function TimeoutWarning({
  phase,
  retryCount,
}: {
  phase: InitPhase | null;
  retryCount: number;
}) {
  if (phase === 'wasm_loading') {
    return (
      <InlineAlert variant="warning" className="mt-4 text-sm">
        Slow network? Nothing has arrived for a while. Wait a little longer, or press Retry.
      </InlineAlert>
    );
  }

  if (phase === 'renderer_init') {
    return (
      <InlineAlert variant="warning" className="mt-4 text-sm">
        GPU initialization is taking a while. This may be a compatibility issue.
        {retryCount >= 1 && (
          <div className="mt-1 text-xs opacity-80">
            Tip: Try WebGL2 mode on the next retry.
          </div>
        )}
      </InlineAlert>
    );
  }

  return (
    <InlineAlert variant="error" className="mt-4 text-sm">
      {phase ? PHASE_LABELS[phase] : 'Engine initialization'} timed out. Select Retry to
      try again, or copy the debug log and report the issue if it keeps failing.
    </InlineAlert>
  );
}

function FailedState({
  onCopyLog,
  copied,
  onSwitchToWebGL2,
}: {
  onCopyLog: () => void;
  copied: boolean;
  onSwitchToWebGL2: () => void;
}) {
  return (
    <div className="text-center">
      <div className="mb-4 text-4xl">:(</div>
      <h2 className="mb-2 text-lg font-semibold text-zinc-100">
        Unable to Initialize Engine
      </h2>
      <p className="mb-2 text-sm text-zinc-400">
        We tried 3 times but couldn&apos;t start the engine.
      </p>
      <ul className="mb-4 list-inside list-disc text-left text-xs text-zinc-500">
        <li>Chrome 113+ or Edge 113+ recommended (WebGPU support)</li>
        <li>Hardware GPU acceleration must be enabled</li>
        <li>Ensure your browser is up to date</li>
        <li>Try WebGL2 mode below for broader compatibility</li>
      </ul>
      <div className="mb-3">
        <button
          onClick={onSwitchToWebGL2}
          className="w-full rounded bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500"
        >
          Switch to WebGL2 Mode
        </button>
        <p className="mt-1 text-xs text-zinc-500">
          Uses an older but more compatible renderer
        </p>
      </div>
      <div className="flex justify-center gap-3">
        <button
          onClick={onCopyLog}
          className="rounded bg-zinc-700 px-4 py-2 text-sm text-zinc-200 hover:bg-zinc-600"
        >
          {copied ? 'Copied!' : 'Copy Debug Log'}
        </button>
        <a
          href={GITHUB_ISSUES_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded bg-zinc-700 px-4 py-2 text-sm text-zinc-200 hover:bg-zinc-600"
        >
          Report Issue
        </a>
      </div>
    </div>
  );
}

export function InitOverlay() {
  const {
    currentPhase,
    phases,
    totalElapsed,
    isTimedOut,
    timeoutPhase,
    retryCount,
    canRetry,
    isReady,
    retry,
    error,
  } = useEngineStatus();

  const [copied, setCopied] = useState(false);
  // Always seen, and the others wait for it.
  useMessageTurn('engine', !isReady && (isTimedOut || Boolean(error)));

  // Don't render if ready
  if (isReady) {
    return null;
  }

  const handleCopyLog = async () => {
    const success = await copyInitLogToClipboard();
    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleSwitchToWebGL2 = () => {
    setPreferredBackend('webgl2');
    window.location.reload();
  };

  const showFailedState = retryCount >= 3 || (!canRetry && (isTimedOut || error));
  // The error InlineAlert below renders its own inline Retry button for the
  // non-timeout error case. The bottom bar must not render a second one for
  // that same case (#9726 review) — it still owns Retry for the timeout case,
  // where TimeoutWarning has no button of its own.
  const showInlineRetry = Boolean(error) && !isTimedOut && canRetry;
  const showFooterRetry = canRetry && (isTimedOut || Boolean(error)) && !showInlineRetry;
  const showFooterWebGL2Retry =
    canRetry && (isTimedOut || Boolean(error)) && retryCount >= 1;

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-zinc-950">
      <div className="w-full max-w-md rounded-lg border border-zinc-800 bg-zinc-900 p-6 shadow-xl">
        {showFailedState ? (
          <FailedState onCopyLog={handleCopyLog} copied={copied} onSwitchToWebGL2={handleSwitchToWebGL2} />
        ) : (
          <>
            <h2 className="mb-4 text-lg font-semibold text-zinc-100">
              Initializing Engine...
            </h2>

            <div className="space-y-2">
              {phases.map((phase) => (
                <PhaseItem key={phase.phase} phase={phase} />
              ))}
            </div>

            {currentPhase === 'wasm_loading' && <DownloadBar />}

            {isTimedOut && (
              <TimeoutWarning phase={timeoutPhase} retryCount={retryCount} />
            )}

            {error && !isTimedOut && (
              <InlineAlert variant="error" className="mt-4 text-sm">
                <p>Error: {error}</p>
                {canRetry && (
                  <Button onClick={retry} size="sm" className="mt-2">
                    Retry
                  </Button>
                )}
              </InlineAlert>
            )}

            <div className="mt-4 flex items-center justify-between border-t border-zinc-800 pt-4">
              <div className="text-xs text-zinc-400">
                Elapsed: {(totalElapsed / 1000).toFixed(1)}s
                {retryCount > 0 && ` | Attempt ${retryCount + 1}/3`}
              </div>

              {(showFooterRetry || showFooterWebGL2Retry) && (
                <div className="flex gap-2">
                  {showFooterRetry && (
                    <button
                      onClick={retry}
                      className="rounded bg-zinc-700 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-600"
                    >
                      Retry
                    </button>
                  )}
                  {showFooterWebGL2Retry && (
                    <button
                      onClick={() => {
                        setPreferredBackend('webgl2');
                        window.location.reload();
                      }}
                      className="rounded bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-500"
                    >
                      Try WebGL2 Mode
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
