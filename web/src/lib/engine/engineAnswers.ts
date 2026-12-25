/**
 * Waiting for the engine to answer a query.
 *
 * A command only queues work. The engine does it in its next frame, and a query is
 * answered with an event in that frame. The event hub (`useEngineEvents`) offers every
 * event here before it hands it to the store.
 */

/** Longer than any frame. The engine makes no frames at all while the tab is hidden. */
export const ENGINE_ANSWER_TIMEOUT_MS = 5000;

export function isTabHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden;
}

type Listener = (type: string, payload: unknown) => boolean;
const listeners = new Set<Listener>();

/** @returns Whether someone waited for this event. */
export function offerEngineAnswer(type: string, payload: unknown): boolean {
  let taken = false;
  for (const listener of [...listeners]) taken = listener(type, payload) || taken;
  return taken;
}

/**
 * Send a query and wait for its answer.
 * @param send Sends the query. When it returns false, the engine refused it.
 * @param read Picks the answer out of the events; undefined for any other event.
 * @param whileHidden The engine makes no frames while the tab is hidden. 'wait' for the tab,
 *   or 'stop' at once, for an assistant that works in the background.
 * @returns The answer, or null when the engine refused the query or did not answer in time.
 */
export function askEngine<T>(
  send: () => boolean,
  read: (type: string, payload: unknown) => T | undefined,
  whileHidden: 'wait' | 'stop' = 'wait',
): Promise<T | null> {
  const stops = whileHidden === 'stop' && typeof document !== 'undefined';
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = (answer: T | null) => {
      clearTimeout(timer);
      listeners.delete(listener);
      if (stops) document.removeEventListener('visibilitychange', stopWhenHidden);
      resolve(answer);
    };
    const listener: Listener = (type, payload) => {
      const answer = read(type, payload);
      if (answer === undefined) return false;
      finish(answer);
      return true;
    };
    const wait = () => {
      timer = setTimeout(() => (isTabHidden() ? wait() : finish(null)), ENGINE_ANSWER_TIMEOUT_MS);
    };
    const stopWhenHidden = () => {
      if (isTabHidden()) finish(null);
    };
    listeners.add(listener);
    if (stops) document.addEventListener('visibilitychange', stopWhenHidden);
    wait();
    // A throw counts as a refusal: whoever waits must go on, or a save would never run.
    try {
      if (!send()) finish(null);
    } catch {
      finish(null);
    }
    if (stops) stopWhenHidden();
  });
}

/**
 * Wait until the engine has carried out every command sent so far.
 *
 * It empties its queues once in each frame, in no fixed order. An answer therefore proves
 * that the frame is running, and the timer lets it end before the caller goes on.
 * @returns False when the engine refused the question or did not answer in time.
 */
export async function engineCaughtUp(
  dispatch: (command: string, payload: unknown) => unknown,
  whileHidden: 'wait' | 'stop' = 'wait',
): Promise<boolean> {
  const answer = await askEngine(
    () => (dispatch('get_post_processing', {}) as { success?: boolean } | undefined)?.success !== false,
    (type) => (type === 'QUERY_POST_PROCESSING' ? true : undefined),
    whileHidden,
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  return answer !== null;
}
