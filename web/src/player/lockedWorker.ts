import type { ScriptWorkerLike } from '@/lib/scripting/sandboxOrigin';
import type { ScriptFailure } from '@/lib/play/playerMessages';

/** Why a script worker cannot be used. */
export class WorkerRefused extends Error {
  constructor(readonly reason: Extract<ScriptFailure, 'worker' | 'unprotected'>) {
    super(`Script worker: ${reason}`);
  }
}

export interface LoadingWorker {
  /** The worker, once it has shown that its policy keeps it off the network (`policyProbe.ts`). */
  ready: Promise<ScriptWorkerLike>;
  /** End it, loaded or not. `ready` may then never settle. */
  cancel: () => void;
}

/** Start loading the script worker. Nobody gets it, and so no script reaches it, before it is known to be locked in. */
export function loadLockedWorker(address: string): LoadingWorker {
  let worker: Worker | null = null;
  const ready = new Promise<ScriptWorkerLike>((resolve, reject) => {
    const refuse = (reason: 'worker' | 'unprotected') => {
      worker?.terminate();
      reject(new WorkerRefused(reason));
    };
    try {
      worker = new Worker(address);
    } catch {
      refuse('worker');
      return;
    }
    const made = worker;
    // Only the first message can be the answer: no script has run before it.
    made.onmessage = ({ data }: MessageEvent<{ type?: unknown; locked?: unknown }>) => {
      made.onmessage = null;
      // From here on, an error of a script that the worker did not catch ends nothing.
      made.onerror = null;
      if (data?.type === 'policy' && data.locked === true) resolve(made);
      else refuse('unprotected');
    };
    made.onerror = () => refuse('worker');
  });
  // It is loaded early, and whoever waits for it later still hears of a failure.
  ready.catch(() => {});
  return { ready, cancel: () => worker?.terminate() };
}
