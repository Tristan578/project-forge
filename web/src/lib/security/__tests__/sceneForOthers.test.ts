/**
 * What another person's copy of a published scene holds (#10569). The play route's own
 * test covers `toPlayerScene`, except for the names of objects.
 *
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { toPlayerScene, toRemixScene } from '../sceneForOthers';

const MODEL = '3f8e0a52-3b1c-4a55-9c1e-0f2d8f3b7a01';
const SOUND = '3f8e0a52-3b1c-4a55-9c1e-0f2d8f3b7a02';
const SHEET = '3f8e0a52-3b1c-4a55-9c1e-0f2d8f3b7a03';
const upload = (id: string, kind: string, name: string) =>
  ({ id, name, kind, fileSize: 12, source: { type: 'upload', filename: name } });

/** A scene as the editor saves it, with a private word in every place that can hold one. */
const scene = () => ({
  formatVersion: 3,
  metadata: { name: 'My game', projectType: '3d' },
  assets: {
    [MODEL]: upload(MODEL, 'gltf_model', 'private-scan.glb'),
    // The engine records generated assets as uploads, named after the prompt.
    [SOUND]: upload(SOUND, 'audio', 'music-private lullaby'),
    [SHEET]: { ...upload(SHEET, 'texture', 'SpriteSheet_private_hero'), note: 'private' },
    ai: { id: 'ai', name: 'x', kind: 'texture', fileSize: 1, source: { type: 'generated', provider: 'p', prompt: 'private prompt' } },
    web: { id: 'web', name: 'private.png', kind: 'texture', fileSize: 1, source: { type: 'url', url: 'https://cdn.test/a.png' } },
  },
  entities: [
    { entityId: 'e1', name: 'Hero', assetRef: { assetId: MODEL, assetName: 'private-scan.glb', assetType: 'gltf_model' },
      materialData: { baseColorTexture: SHEET, normalMapTexture: null, roughness: 0.5 },
      scriptData: { source: 'forge.log("hi")', enabled: true } },
    { entityId: 'player', name: 'Radio', audioData: { assetId: 'music-private lullaby', volume: 0.7 } },
    // Its asset was deleted.
    { entityId: 'e3', name: 'Bell', audioData: { assetId: 'sfx-private bell', volume: 1 } },
    { entityId: 'e4', name: 'Sprite', spriteSheet: { asset_id: 'SpriteSheet_private_hero' }, spriteAnimator: { sprite_sheet_id: 'player' },
      tilemapData: { tilesetAssetId: 'private-tiles.png' } },
    null,
  ],
  tilesets: { 'private-tiles.png': { assetId: 'private-tiles.png', name: 'private-tiles', columns: 4 } },
  prefabDefinitions: [{ id: 'p1', name: 'Radio', category: 'props', description: 'Plays music', snapshot: { entityType: 'cube', audio: { assetId: 'music-private lullaby' } } }],
  prefabInstances: [{ instanceId: 'i1', prefabId: 'p1', entityId: 'player', overrides: { audio: { assetId: SOUND } } }],
  musicArrangement: {
    version: 1, tempoBpm: 90, tracks: [{ id: 't', name: 'Theme', muted: false }],
    clips: [
      { id: 'c1', trackId: 't', sourceUrl: 'music-private lullaby', name: 'music-private lullaby', startOffset: 2 },
      { id: 'c2', trackId: 't', sourceUrl: 'https://cdn.test/song.mp3', name: 'Outro', startOffset: 9 },
    ],
  },
});

describe('toRemixScene', () => {
  it('leaves out every file name and prompt, and keeps the game', () => {
    const source = scene();
    const { sceneData, quarantined } = toRemixScene(source);
    expect(JSON.stringify(sceneData)).not.toContain('private');
    const [hero, radio, bell, sprite, hole] = source.entities;
    expect(sceneData).toEqual({
      ...source,
      assets: {
        [MODEL]: { ...upload(MODEL, 'gltf_model', 'Model 1'), source: { type: 'upload', filename: '' } },
        [SOUND]: { ...upload(SOUND, 'audio', 'Sound 1'), source: { type: 'upload', filename: '' } },
        [SHEET]: { ...upload(SHEET, 'texture', 'Texture 1'), source: { type: 'upload', filename: '' } },
        ai: { ...source.assets.ai, name: 'Texture 2', source: { type: 'generated', provider: 'p', prompt: '' } },
        web: { ...source.assets.web, name: 'Texture 3' },
      },
      entities: [
        { ...hero, assetRef: { ...hero!.assetRef, assetName: '' }, scriptData: { source: 'forge.log("hi")', enabled: false } },
        // By id, which finds the asset in any tab.
        { ...radio, audioData: { assetId: SOUND, volume: 0.7 } },
        { ...bell, audioData: { assetId: 'Asset 1', volume: 1 } },
        { ...sprite, spriteSheet: { asset_id: SHEET }, tilemapData: { tilesetAssetId: 'Asset 2' } },
        hole,
      ],
      tilesets: { 'Asset 2': { assetId: 'Asset 2', columns: 4 } },
      prefabDefinitions: [{ ...source.prefabDefinitions[0], snapshot: { entityType: 'cube', audio: { assetId: SOUND } } }],
      musicArrangement: {
        ...source.musicArrangement,
        clips: [{ ...source.musicArrangement.clips[0], sourceUrl: 'Sound 1', name: 'Sound 1' }, source.musicArrangement.clips[1]],
      },
    });
    expect(quarantined).toBe(1);
    expect(source).toEqual(scene());
  });

  it('changes nothing in a scene without assets, except its scripts', () => {
    const { assets: _assets, ...plain } = scene();
    const bare = { ...plain, entities: [{ entityId: 'player', name: 'cube', entityType: 'cube' }], tilesets: {}, prefabDefinitions: [], musicArrangement: undefined };
    expect(toRemixScene(bare)).toEqual({ sceneData: bare, quarantined: 0 });
  });

  it('does not mistake other fields for an asset that has a plain name', () => {
    const cube = { entityId: 'cube', name: 'cube', entityType: 'cube', gameComponents: [{ type: 'cube', clipName: 'cube' }] };
    const { sceneData } = toRemixScene({ assets: { a: upload('a', 'texture', 'cube') }, entities: [cube] });
    expect(sceneData).toMatchObject({ entities: [cube] });
  });

  it('leaves names out of the game UI and dialogue, which are saved as JSON strings', () => {
    const gameUi = { screens: [{ id: 's', name: 'HUD', widgets: [
      { type: 'image', config: { assetId: 'private-scan.glb', src: 'private.png' } },
      { type: 'image', config: { assetId: null, src: 'https://cdn.test/a.png' } },
    ] }] };
    const dialogue = { trees: { t: { nodes: [{ type: 'text', text: 'Hello', portrait: 'private.png', voiceAsset: 'music-private lullaby' }] } } };
    const { sceneData } = toRemixScene({ ...scene(), gameUi: JSON.stringify(gameUi), dialogue: JSON.stringify(dialogue) });
    expect(JSON.stringify(sceneData)).not.toContain('private');
    const { gameUi: ui, dialogue: trees } = sceneData as { gameUi: string; dialogue: string };
    expect(JSON.parse(ui)).toEqual({ screens: [{ id: 's', name: 'HUD', widgets: [
      { type: 'image', config: { assetId: MODEL, src: 'web' } },
      { type: 'image', config: { assetId: null, src: 'https://cdn.test/a.png' } },
    ] }] });
    expect(JSON.parse(trees)).toEqual({ trees: { t: { nodes: [{ type: 'text', text: 'Hello', portrait: 'web', voiceAsset: SOUND }] } } });
  });

  it('leaves out a game UI it cannot read', () => {
    expect(toRemixScene({ entities: [], gameUi: '{"src":"private.png"' }).sceneData).toEqual({ entities: [], gameUi: null });
  });

  it('leaves out the image paths of an imported skeleton, and keeps asset ids', () => {
    // The engine writes `texture_id`, the editor `textureId`.
    const attachment = (textureId: string) => ({ type: 'sprite', textureId, texture_id: textureId, rotation: 0 });
    const skeleton = (...ids: string[]) => ({ skins: { default: { attachments: Object.fromEntries(ids.map((id, i) => [`slot${i}`, attachment(id)])) } } });
    const { sceneData } = toRemixScene({ ...scene(), entities: [{ entityId: 'e', skeleton2d: skeleton('private/arm', SHEET, '', 'private/arm') }] });
    expect(JSON.stringify(sceneData)).not.toContain('private');
    const [entity] = (sceneData as { entities: unknown }).entities as [{ skeleton2d: ReturnType<typeof skeleton> }];
    const { slot0, slot1, slot2, slot3 } = entity.skeleton2d.skins.default.attachments;
    expect([slot1.textureId, slot2.textureId]).toEqual([SHEET, '']);
    expect(slot0.textureId).toMatch(/^Texture \d+$/);
    expect(slot3).toEqual(slot0);
  });

  it.each(['assetId', 'asset_id', 'texture_asset_id', 'skyboxAssetId', 'tilesetAssetId', 'spriteSheetId', 'sprite_sheet_id',
    'textureId', 'texture_id', 'pickupSoundAsset', 'baseColorTexture', 'normalMapTexture', 'src', 'portrait', 'voiceAsset'])(
    'follows a name in %s to the id of its asset', (key) => {
      const { sceneData } = toRemixScene({ assets: { [SOUND]: upload(SOUND, 'audio', 'sfx-private') }, entities: [{ part: { [key]: 'sfx-private' } }] });
      expect(sceneData).toMatchObject({ entities: [{ part: { [key]: SOUND } }] });
    });

  it('keeps the id of an object whose sprite sheet is used, even if an asset has that name', () => {
    const entities = [{ entityId: 'cat', spriteAnimator: { sprite_sheet_id: 'cat' } }];
    const { sceneData } = toRemixScene({ assets: { [SHEET]: upload(SHEET, 'texture', 'cat') }, entities });
    expect(sceneData).toMatchObject({ entities });
  });

  it('does not give the label of a deleted asset to another one', () => {
    const { sceneData } = toRemixScene({
      assets: { [SOUND]: upload(SOUND, 'audio', 'sfx-private') },
      entities: [], musicArrangement: { clips: [{ sourceUrl: 'Sound 1' }, { sourceUrl: 'sfx-private' }] },
    });
    expect(sceneData).toMatchObject({ musicArrangement: { clips: [{ sourceUrl: 'Sound 1' }, { sourceUrl: 'Sound 2' }] } });
  });

  describe('the name of an object that still has the name of its asset', () => {
    const auto = 'Model_statue_of_private_Rober';
    // The same rule for someone who plays the game and for someone who gets a copy (#10829).
    const names = (source: string | null, ...objects: string[]) => {
      const game = {
        assets: { [MODEL]: upload(MODEL, 'gltf_model', auto) },
        entities: [
          ...objects.map((name) => ({ entityId: name, name, assetRef: { assetId: MODEL, assetName: auto, assetType: 'gltf_model' } })),
          { entityId: 'p', name: 'Player', ...(source === null ? {} : { scriptData: { source, enabled: true } }) },
        ],
      };
      const [played, remixed] = [toPlayerScene(game), toRemixScene(game).sceneData].map((sceneData) =>
        (sceneData as { entities: { name: string }[] }).entities.slice(0, -1).map((entity) => entity.name));
      expect(played).toEqual(remixed);
      return remixed;
    };

    it('is another one for each model in a published game, and none that the game has already', () => {
      const object = (name: string, assetName = name) => ({ entityId: name, name, assetRef: { assetId: name, assetName } });
      const { entities } = toPlayerScene({ entities: [
        object('private.glb'), object('Generated_private statue'), object('private.glb (Copy)', 'private.glb'),
        object('Hero', 'private.glb'), { entityId: 'm', name: 'Model 2' }, { entityId: 'e', assetRef: { assetId: 'e', assetName: '' } },
      ] }) as { entities: { name?: string }[] };
      expect(entities.map((entity) => entity.name)).toEqual(['Model 1', 'Model 3', 'Model 1 (Copy)', 'Hero', 'Model 2', undefined]);
    });

    it('is replaced, on its duplicates too, but not a name the creator gave', () => {
      expect(names(null, auto, `${auto} (Copy)`, 'Dad')).toEqual(['Model 1', 'Model 1 (Copy)', 'Dad']);
      expect(names('forge.scene.findByName("Player");', auto)).toEqual(['Model 1']);
      // The new name must not be one that a script looks for either.
      expect(names('forge.scene.findByName("model 1");', auto)).toEqual(['Object 1']);
      expect(names('forge.scene.getEntitiesInRadius([0, 0, 0], 5);', auto)).toEqual(['Model 1']);
    });

    it.each([
      ['part of it', 'forge.scene.findByName("STATUE")'],
      ['all of it', `forge.scene.findByNameExact('${auto}')`],
      ['a name it works out', 'forge.scene.findByName(kind + "x")'],
      ['the object it hit', `if (event.otherEntityName === '${auto}') die();`],
      ['every object', 'forge.scene.getEntities().forEach(f)'],
    ])('stays when a script looks for %s', (_what, source) => {
      expect(names(source, auto)).toEqual([auto]);
    });
  });

  // Without a limit, a crafted scene kept the server busy for minutes.
  it('compares object names with a limited number of the names that scripts look for', () => {
    const lookups = (count: number) => Array.from({ length: count }, (_, i) => `forge.scene.findByName("part${i}");`).join('\n');
    const nameOf = (source: string, name = 'private.glb') => {
      const { sceneData } = toRemixScene({ entities: [
        { entityId: 'a', name, assetRef: { assetId: 'a', assetName: name } },
        { entityId: 's', name: 'S', scriptData: { source, enabled: true } },
      ] });
      return (sceneData as { entities: { name: string }[] }).entities[0].name;
    };
    expect(nameOf(lookups(200))).toBe('Model');
    expect(nameOf(lookups(201))).toBe('private.glb');
    // Nor very long ones.
    expect(nameOf(`forge.scene.findByName("${'x'.repeat(256)}");`)).toBe('Model');
    expect(nameOf(`forge.scene.findByName("${'x'.repeat(257)}");`)).toBe('private.glb');
    expect(nameOf('', 'a'.repeat(256))).toBe('Model');
    expect(nameOf('', 'a'.repeat(257))).toBe('a'.repeat(257));
    // The same name many times is one name.
    expect(nameOf('forge.scene.findByName("x");'.repeat(500))).toBe('Model');
  });

  it('turns off the scripts inside prefabs, without counting them', () => {
    const script = { source: 'x()', enabled: true };
    const { sceneData, quarantined } = toRemixScene({
      entities: [],
      prefabDefinitions: [{ id: 'p', snapshot: { script, children: [{ snapshot: { script } }] } }],
      prefabInstances: [{ overrides: { script } }],
    });
    expect(JSON.stringify(sceneData)).not.toContain('"enabled":true');
    expect(JSON.stringify(sceneData).match(/"enabled":false/g)).toHaveLength(3);
    expect(quarantined).toBe(0);
  });

  it('survives odd and hostile data', () => {
    const deep = JSON.parse(`${'['.repeat(20_000)}${']'.repeat(20_000)}`) as unknown;
    const odd = JSON.parse('{"assets":{"a":null,"b":{"name":5,"source":"x"}},"entities":{"__proto__":{"assetRef":3}}}') as Record<string, unknown>;
    expect(() => toRemixScene({ entities: [deep] })).not.toThrow();
    expect(toRemixScene(odd).sceneData).toMatchObject({ assets: { a: null, b: { name: 5, source: 'x' } } });
    expect(toRemixScene({ assets: [], entities: [] }).sceneData).toEqual({ entities: [] });
  });

  // The engine refuses the whole scene when one of these is missing, and drops what it does not know.
  it('keeps every field the engine requires of an asset record', () => {
    const rust = readFileSync(path.resolve(process.cwd(), '../engine/src/core/asset_manager.rs'), 'utf8');
    const body = (start: string) => {
      const from = rust.indexOf(start);
      expect(from).toBeGreaterThan(-1);
      return rust.slice(from).split('\n}')[0];
    };
    const camel = (name: string) => name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
    const fields = [...body('pub struct AssetMetadata {').matchAll(/^\s+pub (\w+):/gm)].map((m) => camel(m[1]));
    expect(fields).toContain('source');
    const variants = [...body('pub enum AssetSource {').matchAll(/^\s+(\w+) \{ (.+) \},/gm)];
    expect(variants.length).toBeGreaterThanOrEqual(3);
    for (const [, name, list] of variants) {
      const keys = list.split(',').map((field) => field.split(':')[0].trim());
      const source = Object.fromEntries([['type', name.toLowerCase()], ...keys.map((key) => [key, 'x'])]);
      const asset = { ...Object.fromEntries(fields.map((field) => [field, 'x'])), source };
      const kept = (toRemixScene({ assets: { a: asset } }).sceneData as { assets: { a: typeof asset } }).assets.a;
      expect(Object.keys(kept).toSorted()).toEqual(fields.toSorted());
      expect(Object.keys(kept.source).toSorted()).toEqual(['type', ...keys].toSorted());
    }
  });
});
