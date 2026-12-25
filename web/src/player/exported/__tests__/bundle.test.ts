/** @vitest-environment node */
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

const { bundleExportedPlayer } = createRequire(__filename)('../../../../scripts/exported-player-loader.cjs') as {
  bundleExportedPlayer(options?: { minify?: boolean }): Promise<{ code: string; inputs: string[] }>;
};

it('has the script worker and the look of the player inside, and nothing of the editor', async () => {
  const { code, inputs } = await bundleExportedPlayer();
  const files = inputs.map((input) => input.replaceAll('\\', '/').replace(/^.*\/web\//, ''));
  for (const file of ['src/lib/scripting/scriptWorker.ts', 'src/lib/scripting/scriptRunner.ts', 'src/lib/gameSession/gameSession.ts', 'src/player/index.html', 'src/player/player.css']) {
    expect(files, file).toContain(file);
  }
  // The names of the worker's functions are in it as text.
  expect(code).toContain('isGrounded');
  // `types.ts` has a few constants that the worker needs. acorn reads the scripts for the loop guards.
  expect(files.filter((file) => /stores|chat|clerk|sentry|components|hooks|node_modules/i.test(file) && !/stores\/slices\/types\.ts$|\/acorn\//.test(file))).toEqual([]);
  // Beside an engine of about 14 MB.
  expect(code.length).toBeLessThan(400_000);
}, 30_000);
