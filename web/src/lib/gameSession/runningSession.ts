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

const restartListeners = new Set<() => void>();

/** The game starts again. Editor code that follows one game from its start has to end. */
export function announceRestart(): void {
  for (const listener of [...restartListeners]) listener();
}

/** Called when the running game starts again, before the engine leaves it. Returns a function that ends it. */
export function onGameRestart(listener: () => void): () => void {
  restartListeners.add(listener);
  return () => { restartListeners.delete(listener); };
}

/** The engine is about to be told to stop. A game that is starting again would otherwise go on. */
export function endRestart(): void {
  if (session?.isRestarting()) session.stop();
}
