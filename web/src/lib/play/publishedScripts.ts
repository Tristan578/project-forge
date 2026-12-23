import { getBooleanFlag } from '@/lib/flags/posthogFlags';

/**
 * Whether published games run their creators' scripts. One switch for all games, which
 * needs no deployment (specs/2026-12-22-published-game-runtime.md, PR 3).
 *
 * Off whenever there is no answer: flags are not configured, the flag is unknown, or
 * nothing has been read yet. A change takes about 30 seconds to arrive on a busy server,
 * and games that are open keep running.
 */
export const arePublishedScriptsOn = (): boolean => getBooleanFlag('published-game-scripts', false);
