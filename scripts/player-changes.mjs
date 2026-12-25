/**
 * Whether a change can affect the published-game player on its own origin.
 *
 *     git -c core.quotePath=false diff --no-renames --name-only main HEAD | node scripts/player-changes.mjs    # true or false
 *
 * ci.yml asks this to decide whether the player's tests run (player-host-test.yml). It runs
 * there before anything is installed, so it uses only Node itself.
 * scripts/__tests__/player-deploy.test.mjs fails when a file of the player's bundle is not
 * covered here.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Files, and directories with a slash at the end. */
export const PLAYER_PATHS = [
  '.github/workflows/cd.yml',
  '.github/workflows/player-host-test.yml',
  '.node-version',
  'infra/player-host/',
  'package-lock.json',
  'scripts/__tests__/player-deploy.test.mjs',
  'scripts/check-player-host.mjs',
  'scripts/install-playwright-ci.sh',
  'scripts/player-changes.mjs',
  'scripts/upload-player-to-r2.sh',
  'web/e2e/player/',
  'web/e2e/tests/production-smoke.spec.ts',
  'web/next.config.ts',
  'web/playwright.player.config.ts',
  'web/scripts/build-player.cjs',
  'web/scripts/exported-player-loader.cjs',
  'web/scripts/sandbox-worker-loader.cjs',
  'web/scripts/serve-player.mjs',
  'web/src/app/api/play/',
  'web/src/app/play/',
  'web/src/components/play/',
  'web/src/lib/async/',
  'web/src/lib/audio/',
  'web/src/lib/config/',
  'web/src/lib/dialogue/',
  'web/src/lib/engine/',
  'web/src/lib/export/',
  'web/src/lib/flags/',
  'web/src/lib/game/',
  'web/src/lib/gameSession/',
  'web/src/lib/gameUi/',
  'web/src/lib/physics/',
  'web/src/lib/play/',
  'web/src/lib/playMode/',
  'web/src/lib/prefabs/',
  'web/src/lib/scenes/',
  'web/src/lib/scripting/',
  'web/src/lib/security/',
  'web/src/lib/skeleton2d/',
  'web/src/lib/sprite/',
  'web/src/lib/tilemap/',
  'web/src/lib/ui/',
  'web/src/lib/utils/',
