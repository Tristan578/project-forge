// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DATA_TEXTURE_SLOTS, noteSceneTextures, textureKindForId, textureKindForSlot } from '../textureKinds';

describe('texture kinds', () => {
  it('match what the engine does on import', () => {
    const source = readFileSync(fileURLToPath(new URL('../../../../../engine/src/core/asset_import_guard.rs', import.meta.url)), 'utf8');
    const words = (text: string | undefined) => [...(text ?? '').matchAll(/"(\w+)"/g)].map((match) => match[1]);
    const slots = words(/MATERIAL_TEXTURE_SLOTS: \[&str; \d+\] = \[([^\]]+)\]/.exec(source)?.[1]);
    const colour = words(/matches!\(slot, ([^)]+)\)/.exec(source)?.[1]);
    expect(colour).toContain('base_color');
    expect(slots.filter((slot) => !colour.includes(slot)).sort()).toEqual([...DATA_TEXTURE_SLOTS].sort());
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
