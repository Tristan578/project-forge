/**
 * The engine's answers to `reparent_entity`.
 *
 * The command only queues the move; the engine checks it in its next frame and answers with
 * a `REPARENT_RESULT` event. Whoever has to say whether an object moved waits for that.
 */

/** The engine stops answering while the browser tab is hidden. */
export const REPARENT_ANSWER_TIMEOUT_MS = 3000;

export type ReparentAnswer =
  | { state: 'moved' }
  | { state: 'refused'; reason: string }
  | { state: 'unanswered' };

const waiting = new Map<string, Array<(answer: ReparentAnswer) => void>>();

/** Wait for the answer about `entityId`. Call it before the move is sent. */
export function waitForReparent(entityId: string): Promise<ReparentAnswer> {
  return new Promise((resolve) => {
    const queue = waiting.get(entityId) ?? [];
    waiting.set(entityId, queue);
    const settle = (answer: ReparentAnswer) => {
      clearTimeout(timer);
      queue.splice(queue.indexOf(settle), 1);
      if (queue.length === 0) waiting.delete(entityId);
      resolve(answer);
    };
    const timer = setTimeout(() => settle({ state: 'unanswered' }), REPARENT_ANSWER_TIMEOUT_MS);
    queue.push(settle);
  });
}

/** Hand an answer of the engine to the one who has waited longest for this object. */
export function settleReparent(entityId: string, success: boolean, error: string | null | undefined): void {
  waiting.get(entityId)?.[0]?.(success ? { state: 'moved' } : { state: 'refused', reason: error ?? 'The engine gave no reason' });
}
