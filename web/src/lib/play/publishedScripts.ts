import { getFreshBooleanFlag } from '@/lib/flags/posthogFlags';

/** How long a server may go on with "on" when it cannot read the flag again. */
export const SCRIPTS_FLAG_MAX_AGE_MS = 3 * 60_000;

/**
 * Whether published games run their creators' scripts. One switch for all games, which
 * needs no deployment. How to use it: docs/operations/player-host.md.
 *
 * Off whenever there is no answer: flags are not configured, the flag is unknown, or it was
 * last read more than three minutes ago and cannot be read now. A change arrives after about
 * 30 seconds on a busy server. Games that are open keep running.
 */
export async function arePublishedScriptsOn(): Promise<boolean> {
  // For work on this machine, without PostHog. Any build replaces NODE_ENV with "production".
  if (process.env.NODE_ENV === 'development' && process.env.PUBLISHED_GAME_SCRIPTS === 'on') return true;
  return getFreshBooleanFlag('published-game-scripts', false, SCRIPTS_FLAG_MAX_AGE_MS);
}
