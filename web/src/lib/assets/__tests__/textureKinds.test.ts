// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DATA_TEXTURE_SLOTS, noteSceneTextures, textureKindForId, textureKindForSlot } from '../textureKinds';

describe('texture kinds', () => {
  it('match what the engine does on import', () => {
    const source = readFileSync(fileURLToPath(new URL('../../../../../engine/src/bridge/scene_io.rs', import.meta.url)), 'utf8');
    const list = /let is_srgb = !matches!\(request\.slot\.as_str\(\), ([^)]+)\)/.exec(source)?.[1] ?? '';
    expect([...list.matchAll(/"(\w+)"/g)].map((match) => match[1]).sort()).toEqual([...DATA_TEXTURE_SLOTS].sort());
    expect(textureKindForSlot('normal_map')).toBe('data_texture');
    expect(textureKindForSlot('sprite')).toBe('texture');
  });

  it('are read from a scene', () => {
    const [normal, colour] = [crypto.randomUUID(), crypto.randomUUID()];
    noteSceneTextures(JSON.stringify({ entities: [{ materialData: { normal_map_texture: normal, base_color_texture: colour } }] }, null, 2));
    expect(textureKindForId(normal)).toBe('data_texture');
    expect(textureKindForId(colour)).toBe('texture');
  });
});
