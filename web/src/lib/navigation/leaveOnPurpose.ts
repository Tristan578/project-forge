/** Leaving the page after the author agreed, or to repair it, so that the browser does not ask about unsaved work again (#10708). */

/** Within the app the page stays, and leaving it later is another matter. */
const LASTS_MS = 1000;
let leftAt = -Infinity;
/** Whether the page is being left after the author agreed, or to repair it. Then the browser must not ask again. */
export const isLeavingOnPurpose = (): boolean => performance.now() - leftAt < LASTS_MS;

/** Do what leaves the page, without the browser's question. */
export function leaveOnPurpose(leave: () => void): void {
  leftAt = performance.now();
  leave();
}

/** Reload the page to repair it, or after everything was put aside. */
export const reloadOnPurpose = (): void => leaveOnPurpose(() => window.location.reload());
