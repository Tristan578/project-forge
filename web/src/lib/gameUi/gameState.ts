/**
 * The values of `forge.state` that the screens of a running game use.
 *
 * In a game with scripts the worker has the values that count, and this is a copy. What a
 * visitor changes shows here at once and goes to the worker with a number. Until the worker
 * says that it has taken that number, its own value for the same name is older, and is
 * ignored. In a game without scripts there is no other copy.
 */
import { MAX_NAME, readStateValue, sameValue, type StateValue } from './values';

/** How many changes of a visitor may wait for a busy worker. */
export const MAX_WAITING_WRITES = 100;

export interface GameState {
  get: (key: string) => StateValue | undefined;
  /** The visitor changed a value. Returns `false` when it could not be taken. */
  write: (key: string, value: unknown) => boolean;
  /** Give out the next number, for something else that the worker has to answer. `null` when too many wait. */
  number: () => number | null;
  /** The worker reports values that changed, and the last number that it has taken. */
  fromWorker: (changed: readonly unknown[], seen: number) => void;
}

/**
 * @param keys The names that the screens use. Others from the worker are dropped.
 * @param send Sends a change to the worker. `null` in a game without scripts.
 * @param changed Called for each value that is different now.
 */
export function createGameState(
  keys: readonly string[], send: ((write: { key: string; value: StateValue; count: number }) => void) | null, changed: (key: string) => void,
): GameState {
  const used = new Set(keys);
  const values = new Map<string, StateValue>();
  /** The number of the last change of each name that the worker has not taken. */
  const waiting = new Map<string, number>();
  let sent = 0;
  let taken = 0;

  const set = (key: string, value: StateValue | undefined) => {
    if (sameValue(values.get(key), value)) return;
    if (value === undefined) values.delete(key);
    else values.set(key, value);
    changed(key);
  };
  const number = () => (sent - taken >= MAX_WAITING_WRITES ? null : ++sent);

  return {
    get: (key) => values.get(key),
    number,
    write: (key, raw) => {
      const value = readStateValue(raw);
      if (value === undefined || key.length > MAX_NAME) return false;
      if (send) {
        const count = number();
        if (count === null) return false;
        waiting.set(key, count);
        send({ key, value, count });
      }
      set(key, value);
      return true;
    },
    fromWorker: (list, seen) => {
      // An escaped script can claim any number, but not one that was never given.
      taken = Math.max(taken, Math.min(Number.isFinite(seen) ? seen : 0, sent));
      for (const [key, count] of waiting) if (count <= taken) waiting.delete(key);
      for (const item of list) {
        if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
        const [key, value] = item as [string, unknown];
        if (used.has(key) && !waiting.has(key)) set(key, readStateValue(value));
      }
    },
  };
}
