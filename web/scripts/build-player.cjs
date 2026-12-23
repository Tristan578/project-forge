/**
 * Build the published-game player into `web/player-dist/<build>/`, the files that
 * `infra/player-host` serves (docs/operations/player-host.md).
 *
 *     node scripts/build-player.cjs [build]     # from web/; the build is "dev" by default
 */
'use strict';

// CommonJS so that the Playwright spec and sandbox-worker-loader.cjs can share it.
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs/promises');
const path = require('node:path');
const esbuild = require('esbuild');
const { bundleScriptWorker } = require('./sandbox-worker-loader.cjs');
/* eslint-enable @typescript-eslint/no-require-imports */

const WEB_ROOT = path.join(__dirname, '..');
const SOURCE = path.join(WEB_ROOT, 'src', 'player');
const OUTPUT = path.join(WEB_ROOT, 'player-dist');
const WORKER = path.join(SOURCE, 'scriptWorkerEntry.ts');

/**
 * @param {string} build The build id, a directory name: a commit in a deployment.
 * @param {string} [output] The directory to write it under.
 * @param {{ workerPlugins?: import('esbuild').Plugin[] }} [options] For tests, which take a second layer away.
 * @returns {Promise<{ directory: string, inputs: string[], workerInputs: string[] }>} Where it is, and the files of our own in player.js and in script-worker.js.
 */
async function buildPlayer(build, output = OUTPUT, { workerPlugins = [] } = {}) {
  // The same rule as in src/lib/play/playerOrigin.ts and infra/player-host/worker.js.
  if (!/^(?!\.+$)[A-Za-z0-9._-]{1,64}$/.test(build)) throw new Error(`build-player: "${build}" is not a build id`);
  const directory = path.join(output, build);
  // Readable in the browser's tools on this machine. A deployment never uses this name.
  const dev = build === 'dev';
  const [player, worker] = await Promise.all([
    esbuild.build({
      absWorkingDir: WEB_ROOT,
      entryPoints: [path.join(SOURCE, 'main.ts')],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      minify: !dev,
      sourcemap: dev && 'inline',
      legalComments: 'none',
      write: false,
      metafile: true,
      logLevel: 'silent',
      // The page sends the engine's address, so the bundle needs no settings.
      define: { 'process.env.NEXT_PUBLIC_ENGINE_CDN_URL': '""', 'process.env.NEXT_PUBLIC_ENGINE_VERSION': '""' },
    }),
    bundleScriptWorker({ entry: WORKER, plugins: workerPlugins, minify: !dev, sourcemap: dev && 'inline' }),
  ]);
  await fs.rm(directory, { recursive: true, force: true });
  await fs.mkdir(directory, { recursive: true });
  await Promise.all([
    fs.copyFile(path.join(SOURCE, 'index.html'), path.join(directory, 'index.html')),
    fs.copyFile(path.join(SOURCE, 'player.css'), path.join(directory, 'player.css')),
    fs.writeFile(path.join(directory, 'player.js'), player.outputFiles[0].text),
    fs.writeFile(path.join(directory, 'script-worker.js'), worker.code),
  ]);
  return {
    directory,
    inputs: Object.keys(player.metafile.inputs),
    workerInputs: worker.inputs.map((file) => path.relative(WEB_ROOT, file).replaceAll('\\', '/')),
  };
}

module.exports = { buildPlayer, OUTPUT };

if (require.main === module) {
  buildPlayer(process.argv[2] ?? 'dev').then(
    ({ directory }) => console.log(`Player built in ${directory}`),
    (error) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}
