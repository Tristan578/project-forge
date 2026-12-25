/**
 * Who hears first that the tab went back or forward within the app (#10737).
 *
 * The router of Next.js shows the other page as soon as it hears of it. Chromium calls the listeners
 * of `popstate` in the order in which they were added, whatever `capture` says, so this one has to be
 * there before the router: `instrumentation-client.ts` loads it before the app starts.
 */

type Listener = (event: PopStateEvent) => void;

let first: Listener | null = null;
if (typeof window !== 'undefined') window.addEventListener('popstate', (event) => first?.(event), true);

/** @returns A function that stops listening. */
export function hearHistoryStepsFirst(listener: Listener): () => void {
  first = listener;
  return () => { if (first === listener) first = null; };
}
