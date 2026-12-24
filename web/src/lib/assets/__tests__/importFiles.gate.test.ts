// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../../', import.meta.url));
const SENDS_A_FILE = /\b(importGltf|loadTexture|importAudio|setCustomSkybox|restoreAsset|setTilesetImage)\s*\(|\.(importGltf|loadTexture|importAudio|setCustomSkybox|restoreAsset|setTilesetImage)\b/;
/** The slices send the commands. These two decide what is stored. */
const ALLOWED = ['lib/assets/importFiles.ts', 'lib/assets/projectAssets.ts', 'stores/slices/assetSlice.ts', 'stores/slices/lightingSlice.ts'];

it('files reach the engine only through importFiles, which stores them', () => {
  const found = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((path) => path.split(sep).join('/'))
    .filter((path) => /\.tsx?$/.test(path) && !/__tests__|\.test\.|\.d\.ts$|^test\//.test(path))
    .filter((path) => {
      const code = readFileSync(join(SRC, path), 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '');
      return SENDS_A_FILE.test(code) || /'(import_gltf|load_texture|import_audio|set_custom_skybox|restore_asset)',\s*\{/.test(code);
    });
  // A file imported any other way is gone after a reload.
  expect(found.sort()).toEqual([...ALLOWED].sort());
});
