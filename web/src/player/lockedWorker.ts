import type { ScriptWorkerLike } from '@/lib/scripting/sandboxOrigin';
import type { ScriptFailure } from '@/lib/play/playerMessages';

/**
 * The script worker, which gets nothing until it has shown that its policy keeps it off the
 * network (`policyProbe.ts`). What the runner sends before that waits here.
 * @param fail Called once if the worker cannot start, or is not locked in.
 */
export function createLockedWorker(address: string, fail: (reason: ScriptFailure) => void): ScriptWorkerLike {
  const worker = new Worker(address);
  let waiting: unknown[] | null = [];
  const locked: ScriptWorkerLike = {
    onmessage: null,
    postMessage: (message) => {
      if (waiting) waiting.push(message);
      else worker.postMessage(message);
    },
    terminate: () => {
      waiting = [];
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    },
  };
  // Only the first message can be the answer: no script has run before it.
  worker.onmessage = ({ data }: MessageEvent<{ type?: unknown; locked?: unknown }>) => {
    if (data?.type !== 'policy' || data.locked !== true) {
      fail('unprotected');
      return;
    }
    const messages = waiting ?? [];
    waiting = null;
    worker.onmessage = (event) => locked.onmessage?.(event);
    for (const message of messages) worker.postMessage(message);
  };
  // After it has started, an error of a script that the worker did not catch ends nothing.
  worker.onerror = () => { if (waiting) fail('worker'); };
  return locked;
}
