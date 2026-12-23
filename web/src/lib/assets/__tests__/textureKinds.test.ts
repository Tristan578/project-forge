// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DATA_TEXTURE_FIELDS, DATA_TEXTURE_SLOTS, noteSceneTextures, textureKindForId, textureKindForSlot } from '../textureKinds';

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

  it('are looked for under the names that the engine writes', () => {
    const source = readFileSync(fileURLToPath(new URL('../../../../../engine/src/core/material.rs', import.meta.url)), 'utf8');
    const data = /#\[serde\(rename_all = "camelCase"\)\]\s*pub struct MaterialData \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
    const fields = [...data.matchAll(/^    pub (\w+)_texture: Option<String>,$/gm)]
      .map(([, slot]) => `${slot}_texture`.replace(/_(.)/g, (_, letter: string) => letter.toUpperCase()));
    expect(fields).toHaveLength(9);
    expect(fields.filter((field) => !DATA_TEXTURE_FIELDS.includes(field)).sort()).toEqual(['baseColorTexture', 'emissiveTexture']);
    expect(DATA_TEXTURE_FIELDS.filter((field) => !fields.includes(field))).toEqual([]);
  });

  it('are read from a scene', () => {
    const [normal, colour] = [crypto.randomUUID(), crypto.randomUUID()];
    noteSceneTextures(JSON.stringify({ entities: [{ materialData: { normalMapTexture: normal, baseColorTexture: colour } }] }, null, 2));
    expect(textureKindForId(normal)).toBe('data_texture');
    expect(textureKindForId(colour)).toBe('texture');
  });
});
