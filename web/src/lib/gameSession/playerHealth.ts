/**
 * The health of the player in the running game, as the engine reports it. Kept here and not in
 * a session, because the first report can come before the editor has made its session. The
 * engine also reports the end of a game, so nothing has to clear this.
 */
export interface PlayerHealth { current: number; max: number }

let health: PlayerHealth | null = null;
const listeners = new Set<() => void>();

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
/** Damage over time leaves fractions, and a player with a little health left does not have 0. */
const readable = (value: number, max: number) => (max >= 10 ? Math.ceil(value) : Math.ceil(value * 10) / 10);

/** @param payload What came with `PLAYER_HEALTH_CHANGED`: numbers, or `null` when the game has ended. */
export function setPlayerHealth(payload: { current?: unknown; max?: unknown }): void {
  const { current, max } = payload;
  health = isNumber(current) && isNumber(max) ? { current: readable(Math.max(0, current), max), max } : null;
  for (const listener of [...listeners]) listener();
}

export const getPlayerHealth = (): PlayerHealth | null => health;

export function onPlayerHealth(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
