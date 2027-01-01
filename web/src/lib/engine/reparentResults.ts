/**
 * The engine's answers to `reparent_entity`.
 *
 * The command only queues the move; the engine checks it in its next frame and answers with
 * a `REPARENT_RESULT` event. Whoever has to say whether an object moved waits for that.
 */
import { boundDisplayName } from '@/lib/text/boundDisplayName';

/** The engine stops answering while the browser tab is hidden. */
export const REPARENT_ANSWER_TIMEOUT_MS = 3000;

export type ReparentAnswer =
  | { state: 'moved' }
  | { state: 'refused'; reason: string }
  | { state: 'unanswered' };

const waiting = new Map<string, (answer: ReparentAnswer) => void>();
let requests = 0;

/**
 * Send one move and wait for its answer.
 * @param send Sends it with this id, which the engine gives back. False: the engine did not take it.
 */
export function askToMove(send: (requestId: string) => boolean | void): Promise<ReparentAnswer> {
  requests += 1;
  const requestId = `move-${requests}`;
  return new Promise((resolve) => {
    const settle = (answer: ReparentAnswer) => {
      clearTimeout(timer);
      waiting.delete(requestId);
      resolve(answer);
    };
    const timer = setTimeout(() => settle({ state: 'unanswered' }), REPARENT_ANSWER_TIMEOUT_MS);
    waiting.set(requestId, settle);
    if (send(requestId) === false) settle({ state: 'refused', reason: 'The engine is not ready yet' });
  });
}

/** @returns Whether someone waited for this answer, and will report it. */
export function settleReparent(requestId: string | null | undefined, success: boolean, error: string | null | undefined): boolean {
  const settle = requestId ? waiting.get(requestId) : undefined;
  settle?.(success ? { state: 'moved' } : { state: 'refused', reason: error ?? 'The engine gave no reason' });
  return settle !== undefined;
}

const NAMES_SHOWN = 3;

/**
 * One sentence about the moves that failed, for all objects that were moved together.
 * @returns Null when every object moved. `refused` is false when the engine only did not confirm.
 */
export function describeUnmoved(moves: ReadonlyArray<{ name: string; answer: ReparentAnswer }>): { text: string; refused: boolean } | null {
  const refused = moves.filter(({ answer }) => answer.state === 'refused');
  if (refused.length > 0) {
    const names = refused.slice(0, NAMES_SHOWN).map(({ name }) => `"${boundDisplayName(name)}"`).join(', ');
    const more = refused.length > NAMES_SHOWN ? ` and ${refused.length - NAMES_SHOWN} more` : '';
    const reasons = [...new Set(refused.map(({ answer }) => (answer.state === 'refused' ? answer.reason : '')))].join('. ');
    const count = moves.length > 1 ? `${refused.length} of ${moves.length} objects not moved: ${names}${more}` : `${names} not moved`;
    return { text: `${count}. ${reasons}.`, refused: true };
  }
  if (moves.every(({ answer }) => answer.state === 'moved')) return null;
  return { text: 'The engine has not confirmed the move yet.', refused: false };
}
