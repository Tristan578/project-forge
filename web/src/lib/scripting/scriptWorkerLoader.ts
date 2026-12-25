/**
 * Loads the code of the script worker before Play needs it.
 *
 * The browser fetches that code when a worker is made, which was at Play. On a slow
 * connection the first Play then ended after five seconds, and the author read that a
 * script "may have an endless loop". So the editor loads it as it opens, and a Play that
 * comes first knows that the code is still on its way.
 */

/** The only place that makes one, so that the editor and Play load the same file. */
export const newScriptWorker = (): Worker => new Worker(new URL('./scriptWorker.ts', import.meta.url), { type: 'module' });

let loaded = false;
let loading: Promise<void> | null = null;

/**
 * `null` when the code is there. Otherwise it is being loaded, and a load that failed is
 * tried again.
 */
export function loadScriptWorker(): Promise<void> | null {
  if (loaded) return null;
  loading ??= new Promise<void>((resolve, reject) => {
    const probe = newScriptWorker();
    probe.onmessage = () => { probe.terminate(); resolve(); };
    probe.onerror = () => { probe.terminate(); reject(new Error('The script worker did not load')); };
    // Without scripts it only says that it is done.
    probe.postMessage({ type: 'init', scripts: [] });
  }).then(() => { loaded = true; }).finally(() => { loading = null; });
  return loading;
}
