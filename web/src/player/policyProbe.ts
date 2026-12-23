/**
 * Runs in the script worker before anything else does, and tells the player's frame whether
 * the worker is locked in: whether the policy came with its file (`SCRIPT_WORKER_POLICY`
 * in `infra/player-host/worker.js`). The frame gives it no script until it hears yes.
 *
 * It tries what that policy forbids. A `data:` address needs no network, so being offline
 * does not look like being locked in.
 */
const worker = globalThis as unknown as {
  postMessage: (message: unknown) => void;
  importScripts: (address: string) => void;
};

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
void fetch('data:,').then(() => true, () => false).then((canConnect) => {
  worker.postMessage({ type: 'policy', locked: !loadsScripts && !canConnect });
});
