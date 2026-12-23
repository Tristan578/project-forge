/** @vitest-environment node */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

const { buildPlayer } = createRequire(__filename)('../../../scripts/build-player.cjs') as {
  buildPlayer(build: string, output: string): Promise<{ directory: string; inputs: string[] }>;
};

let output: string;
beforeAll(async () => { output = await mkdtemp(path.join(tmpdir(), 'player-')); });
afterAll(() => rm(output, { recursive: true, force: true }));

it('writes the files that the host serves, without the editor, sign-in, monitoring or React', async () => {
  const { directory, inputs } = await buildPlayer('test', output);
  expect((await readdir(directory)).sort()).toEqual(['index.html', 'player.css', 'player.js', 'script-worker.js']);
  expect(inputs).toContain('src/player/main.ts');
  expect(inputs.filter((input) => /stores|node_modules|chat|clerk|sentry|components|hooks/i.test(input))).toEqual([]);
}, 30_000);

it.each(['..', '../x', 'a/b', ''])('refuses to build into %j', async (build) => {
  await expect(buildPlayer(build, output)).rejects.toThrow('is not a build id');
});
