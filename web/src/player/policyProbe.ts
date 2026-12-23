/**
 * Runs in the script worker before anything else does, and tells the player's frame whether
 * the worker is locked in: whether exactly our policy came with its file. The frame gives it
 * no script until it hears yes.
 *
 * It tries what that policy forbids. A `data:` address needs no network, so being offline
 * does not look like being locked in. That both fail is not enough, because `connect-src *`
 * does not cover `data:` either, so it also reads the policy that the browser names as the
 * reason.
 */
import { REQUIRED_WORKER_POLICY } from './scriptWorkerPolicy';

/** The browser can report the reason a moment after the refusal. */
const REPORT_WAIT_MS = 2000;

const worker = globalThis as unknown as {
  postMessage: (message: unknown) => void;
  importScripts: (address: string) => void;
  addEventListener: (type: string, listener: (event: SecurityPolicyViolationEvent) => void) => void;
};

const enforced = new Promise<boolean>((resolve) => {
  worker.addEventListener('securitypolicyviolation', ({ disposition, effectiveDirective, originalPolicy }) => {
    // A policy that only reports stops nothing.
    if (disposition === 'enforce' && effectiveDirective === 'connect-src' && originalPolicy === REQUIRED_WORKER_POLICY) resolve(true);
  });
  setTimeout(() => resolve(false), REPORT_WAIT_MS);
});

function canLoadScripts(): boolean {
  try {
    worker.importScripts('data:text/javascript,');
    return true;
  } catch {
    return false;
  }
}

const loadsScripts = canLoadScripts();
// Now, before `scriptWorker.ts` takes the name away.
void fetch('data:,').then(() => true, () => false).then(async (canConnect) => {
  worker.postMessage({ type: 'policy', locked: !loadsScripts && !canConnect && await enforced });
});
