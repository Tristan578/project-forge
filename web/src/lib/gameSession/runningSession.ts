/** The game that the editor plays, for what has to reach it without React. */
import type { GameSession } from './gameSession';

let session: GameSession | null = null;
const listeners = new Set<() => void>();

export const getRunningSession = (): GameSession | null => session;

export function setRunningSession(next: GameSession | null): void {
  session = next;
  for (const listener of listeners) listener();
}

/** Called when another game runs, or none. Returns a function that ends it. */
export function onRunningSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
