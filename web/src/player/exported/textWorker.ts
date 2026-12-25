import source from '@/lib/scripting/scriptWorkerSource.bundle';
import { WorkerRefused, type LoadingWorker } from '../lockedWorker';

/**
 * Start the script worker from the text inside this bundle, because an exported file can be all
 * there is. No header keeps such a worker off the network: it takes its network functions away
 * itself before any script runs (`revokeNetworkGlobals`), as the editor's does.
 */
export function loadWorkerFromText(): LoadingWorker {
  let worker: Worker | null = null;
  const ready = (async () => {
    const address = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
      worker = new Worker(address);
      return worker;
    } catch {
      throw new WorkerRefused('worker');
    } finally {
      // The browser may still be reading it.
      setTimeout(() => URL.revokeObjectURL(address), 60_000);
    }
  })();
  ready.catch(() => {});
  return { ready, cancel: () => worker?.terminate() };
}
