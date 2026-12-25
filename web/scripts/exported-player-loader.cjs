/**
 * Build-time loader for the player inside exported games (#10756): turns
 * `src/lib/export/exportedPlayer.bundle.ts` into the text of `src/player/exported/main.ts`,
 * bundled with the script worker inside. Like `sandbox-worker-loader.cjs`, which says why this
 * is a loader and which parts of the loader API it may use.
 */
'use strict';

/* eslint-disable @typescript-eslint/no-require-imports */
const path = require('node:path');
const esbuild = require('esbuild');
const { bundleScriptWorker, toModuleSource } = require('./sandbox-worker-loader.cjs');
/* eslint-enable @typescript-eslint/no-require-imports */

const WEB_ROOT = path.join(__dirname, '..');

/** @returns {Promise<{ code: string, inputs: string[] }>} The script, and every file that it was made from. */
async function bundleExportedPlayer({ minify = true } = {}) {
  const worker = await bundleScriptWorker({ minify });
  const result = await esbuild.build({
    absWorkingDir: WEB_ROOT,
    entryPoints: [path.join(WEB_ROOT, 'src', 'player', 'exported', 'main.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'SpawnForgeGame',
    platform: 'browser',
    target: 'es2022',
    minify,
    legalComments: 'none',
    write: false,
    metafile: true,
    logLevel: 'silent',
    loader: { '.html': 'text', '.css': 'text' },
    define: { 'process.env.NEXT_PUBLIC_ENGINE_CDN_URL': '""', 'process.env.NEXT_PUBLIC_ENGINE_VERSION': '""' },
    plugins: [{
      name: 'script-worker-as-text',
      setup(build) {
        build.onLoad({ filter: /scriptWorkerSource\.bundle\.ts$/ }, () => ({ contents: toModuleSource(worker.code), loader: 'js' }));
      },
    }],
  });
  const own = Object.keys(result.metafile.inputs).map((input) => path.resolve(WEB_ROOT, input));
  return { code: result.outputFiles[0].text, inputs: [...new Set([...own, ...worker.inputs])] };
}

/** @this {{ async(): (err: Error | null, out?: string) => void, addDependency?(file: string): void }} */
function exportedPlayerLoader() {
  const callback = this.async();
  bundleExportedPlayer().then(
    ({ code, inputs }) => {
      if (typeof this.addDependency === 'function') inputs.forEach((input) => this.addDependency(input));
      callback(null, toModuleSource(code));
    },
    (err) => callback(err instanceof Error ? err : new Error(String(err))),
  );
}

module.exports = exportedPlayerLoader;
module.exports.bundleExportedPlayer = bundleExportedPlayer;
