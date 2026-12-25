// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../../', import.meta.url));
const SENDS_A_SOUND = /\bimportAudio\s*\(|\.importAudio\b|'import_audio',\s*\{/;
/** The slice sends the command. The other one decides what is stored. */
const ALLOWED = ['lib/assets/importFiles.ts', 'stores/slices/assetSlice.ts'];

it('sounds reach the engine only through importFiles, which stores them', () => {
  const found = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((path) => path.split(sep).join('/'))
    .filter((path) => /\.tsx?$/.test(path) && !/__tests__|\.test\.|\.d\.ts$|^test\//.test(path))
    .filter((path) => {
      const code = readFileSync(join(SRC, path), 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '');
      return SENDS_A_SOUND.test(code);
    });
  // A sound imported any other way is silent after a reload.
  expect(found.sort()).toEqual([...ALLOWED].sort());
});
