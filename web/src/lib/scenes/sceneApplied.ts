import { SCENE_LOADED_EVENT } from './checkpointRecovery';

/** How long the engine may take to put another scene on the screen. */
export const SCENE_APPLIED_TIMEOUT_MS = 10_000;

/**
 * Listen for the engine's report that another scene is there. It accepts a scene first, and
 * applies it in a later frame. Start this before the scene is sent.
 * @returns `applied` is `false` after {@link SCENE_APPLIED_TIMEOUT_MS} without a report.
 */
export function listenForScene(): { applied: Promise<boolean>; cancel: () => void } {
  // No engine runs on a server.
  if (typeof window === 'undefined') return { applied: Promise.resolve(true), cancel: () => {} };
  let finish: (applied: boolean) => void = () => {};
  const applied = new Promise<boolean>((resolve) => {
    const onLoaded = () => finish(true);
    const timer = setTimeout(() => finish(false), SCENE_APPLIED_TIMEOUT_MS);
    finish = (value) => {
      clearTimeout(timer);
      window.removeEventListener(SCENE_LOADED_EVENT, onLoaded);
      resolve(value);
    };
    window.addEventListener(SCENE_LOADED_EVENT, onLoaded);
  });
  return { applied, cancel: () => finish(false) };
}
