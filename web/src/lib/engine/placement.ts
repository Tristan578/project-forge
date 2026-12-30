/**
 * Waiting for the engine to say what came of a file it was given (#10409).
 *
 * `load_texture`, `import_gltf` and `import_audio` answer when the file is queued. The engine
 * applies it later, and names it by its asset id in its events. So the id is made here,
 * goes with the command, and is what an event is matched by.
 */

import type { AssetCommandResult } from '@/stores/slices/assetSlice';

export interface Placement {
  autoPlaced: boolean;
  placementError?: string;
}

const CONFIRM_SECONDS = 30;
export const NOT_CONFIRMED = 'the engine did not confirm it in time';

const waiting = new Map<string, (error?: string) => void>();

/** The engine has applied this file, or could not: then `error` says why. */
export function settlePlacement(assetId: string, error?: string): void {
  waiting.get(assetId)?.(error);
}

/** @param send Gives the file to the engine under this id. An answer of nothing means that no engine was asked. */
export function place(
  send: (assetId: string) => AssetCommandResult | void,
  assetId: string = crypto.randomUUID(),
): Promise<Placement> {
  return new Promise((resolve) => {
    let seconds = 0;
    const timer = setInterval(() => {
      // In a hidden tab the engine draws no frames, so it cannot apply anything either.
      if (!document.hidden && ++seconds >= CONFIRM_SECONDS) settle(NOT_CONFIRMED);
    }, 1_000);
    const settle = (error?: string) => {
      clearInterval(timer);
      waiting.delete(assetId);
      resolve(error === undefined ? { autoPlaced: true } : { autoPlaced: false, placementError: error });
    };
    waiting.set(assetId, settle);
    const answer = send(assetId);
    if (!answer) settle();
    else if (!answer.success) settle(answer.error ?? 'the engine rejected it');
  });
}
