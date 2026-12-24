/** The player of one published game. Server only: it uses Node's hash. */
import { createHash } from 'node:crypto';
import { playEngineCdnRoot } from '@/lib/engine/loadPlayEngine';
import { originUnder, playerFromEnv } from './playerOrigin';

/** What the page needs to show a game in the player. */
export interface GamePlayerAddress {
  /** The game's own origin. Messages are accepted from it and sent to it only. */
  origin: string;
  /** The player's page. */
  url: string;
  /** Where this deployment's engine is, or `null` for the player's own host. */
  engineRoot: string | null;
}

/**
 * The name of a game's origin. Republishing keeps it, and it says nothing readable about
 * the owner or the game. `infra/player-host/worker.js` serves names of this form only.
 */
export function gameLabel(ownerId: string, slug: string): string {
  return `g${createHash('sha256').update(JSON.stringify([ownerId, slug])).digest('hex').slice(0, 40)}`;
}

/** @returns Where the game runs, or `null` to run it in our own page. */
export function playerForGame(ownerId: string, slug: string): GamePlayerAddress | null {
  const player = playerFromEnv();
  if (!player) return null;
  const origin = originUnder(player.base, gameLabel(ownerId, slug));
  return { origin, url: `${origin}/${player.build}/index.html`, engineRoot: playEngineCdnRoot() };
}
