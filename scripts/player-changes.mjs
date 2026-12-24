/**
 * Whether a change can affect the published-game player on its own origin.
 *
 *     git diff --name-only HEAD^1 HEAD | node scripts/player-changes.mjs    # changed=true|false
 *
 * player-host-test.yml always runs and reports, so that it can be a required check, and
 * uses this to skip its work. scripts/__tests__/player-deploy.test.mjs fails when a file of
 * the player's bundle is not covered here.
 */
import { appendFileSync, readFileSync } from 'node:fs';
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
  'scripts/player-changes.mjs',
  'scripts/upload-player-to-r2.sh',
  'web/e2e/player/',
  'web/next.config.ts',
  'web/playwright.player.config.ts',
  'web/scripts/build-player.cjs',
  'web/scripts/sandbox-worker-loader.cjs',
  'web/scripts/serve-player.mjs',
  'web/src/app/play/',
  'web/src/components/play/',
  'web/src/lib/async/',
  'web/src/lib/config/timeouts.ts',
  'web/src/lib/engine/commandPayloadGuard.ts',
  'web/src/lib/engine/loadPlayEngine.ts',
  'web/src/lib/engine/playSceneLoad.ts',
  'web/src/lib/engine/renderErrorWire.ts',
  'web/src/lib/play/',
  'web/src/lib/playMode/',
  'web/src/lib/scenes/sceneProjectType.ts',
  'web/src/lib/scripting/',
  'web/src/lib/security/',
  'web/src/lib/tilemap/',
  'web/src/player/',
  'web/src/proxy.ts',
  'web/src/stores/slices/types.ts',
];

/** @param {string} file A path from the root of the repository. */
export const isPlayerPath = (file) =>
  PLAYER_PATHS.some((path) => (path.endsWith('/') ? file.startsWith(path) : file === path));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = readFileSync(0, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean);
  // No list is not "nothing changed": a diff that failed must not turn the check green.
  if (files.length === 0) throw new Error('player-changes: no changed files were given');
  const changed = files.some(isPlayerPath);
  console.log(changed ? 'The player can be affected.' : 'Nothing of the player changed.');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}
