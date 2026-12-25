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

/** A download that takes longer than this is given up for a new one, as soon as somebody asks again. */
export const SCRIPT_WORKER_STALE_MS = 30_000;

let loaded = false;
let current: { promise: Promise<void>; since: number; giveUp: () => void } | null = null;

function load(): NonNullable<typeof current> {
  const probe = newScriptWorker();
  let giveUp = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    giveUp = () => reject(new Error('The script worker did not load'));
    probe.onmessage = () => resolve();
    probe.onerror = giveUp;
    // Without scripts it only says that it is done.
    probe.postMessage({ type: 'init', scripts: [] });
  }).then(() => { loaded = true; }).finally(() => {
    probe.terminate();
    if (current === mine) current = null;
  });
  const mine = { promise, since: performance.now(), giveUp };
  return mine;
}

/**
 * `null` when the code is there. Otherwise it is being loaded, and a load that failed or
 * hangs is tried again.
 */
export function loadScriptWorker(): Promise<void> | null {
  if (loaded) return null;
  if (current && performance.now() - current.since >= SCRIPT_WORKER_STALE_MS) {
    current.giveUp();
    current = null;
  }
  current ??= load();
  return current.promise;
}
