/**
 * Whether a change can affect what the job "WASM Build" compiles or tests.
 *
 *     git -c core.quotePath=false diff --no-renames --name-only main HEAD | node scripts/engine-build-changes.mjs    # true or false
 *
 * The job takes about 20 minutes. Until #10758 it also ran for every change to a workflow, a
 * script or the lockfile, and in 14 of 60 merges nothing in this list had changed.
 *
 * ci.yml asks this before anything is installed, so it uses only Node itself. The job runs
 * scripts/__tests__/engine-build-changes.test.mjs first, which derives its files from the job
 * and from the Rust sources and fails when one of them is not covered here.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Files, and directories with a slash at the end. */
export const ENGINE_BUILD_PATHS = [
  // What is compiled.
  '.transform-gizmo-fork/',
  'engine/',
  // How it is compiled, checked and handed to CD. cd.yml has the same recipe, and its content
  // is part of the key under which CD takes over these binaries.
  '.github/workflows/cd.yml',
  '.github/workflows/quality-gates.yml',
  'scripts/engine-wasm-cache-key.sh',
  'scripts/install-wasm-bindgen-cli.sh',
  'scripts/verify-engine-wasm.mjs',
  // The files of the editor that the engine's own tests read.
  'web/src/hooks/events/__tests__/fixtures/terrainChanged.json',
  'web/src/lib/scripting/scriptAllowlist.ts',
  'web/src/lib/sprite/__tests__/spriteAnimationWire.fixture.json',
  // This decision and its test.
  'scripts/__tests__/engine-build-changes.test.mjs',
  'scripts/engine-build-changes.mjs',
];

/** @param {string} file A path from the root of the repository. */
export const isEngineBuildPath = (file) =>
  ENGINE_BUILD_PATHS.some((path) => (path.endsWith('/') ? file.startsWith(path) : file === path));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = readFileSync(0, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean);
  // No list is not "nothing changed", so the engine is built then.
  console.log(files.length === 0 || files.some(isEngineBuildPath));
}
