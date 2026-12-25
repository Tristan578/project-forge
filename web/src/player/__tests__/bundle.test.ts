/** @vitest-environment node */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { REQUIRED_WORKER_POLICY } from '../scriptWorkerPolicy';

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

it('expects the policy that the host sends with the script worker', async () => {
  const { SCRIPT_WORKER_POLICY } = await import('../../../../infra/player-host/worker.js') as { SCRIPT_WORKER_POLICY: string };
  expect(REQUIRED_WORKER_POLICY).toBe(SCRIPT_WORKER_POLICY);
});

it('can be read in the browser when it is built for work on this machine, and is small otherwise', async () => {
  const [dev, deployed] = await Promise.all(['dev', 'a1'].map(async (build) => {
    const { directory } = await buildPlayer(build, output);
    return Promise.all(['player.js', 'script-worker.js'].map((file) => readFile(path.join(directory, file), 'utf8')));
  }));
  dev.forEach((code, index) => {
    expect(code).toContain('sourceMappingURL=data:');
    expect(deployed[index]).not.toContain('sourceMappingURL');
    expect(deployed[index].length).toBeLessThan(code.length / 2);
  });
  // Before the engine, on a phone. See section 8 of specs/2026-12-23-published-game-ui.md.
  expect(gzipSync(deployed[0]).length).toBeLessThan(45 * 1024);
}, 30_000);
