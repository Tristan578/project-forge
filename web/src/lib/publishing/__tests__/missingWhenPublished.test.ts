import { describe, expect, it } from 'vitest';
import { missingWhenPublished, type PublishedGamesToday } from '../missingWhenPublished';

const NOTHING = { scriptsOn: false };
const ALL = { scriptsOn: true };
const parts = (scene: unknown, today: PublishedGamesToday) => missingWhenPublished(scene, today).map(({ part }) => part);
const script = (source: string, enabled = true) => ({ scriptData: { source, enabled } });
const ui = (...screens: object[]) => JSON.stringify({ version: 1, screens });
const DIALOGUE = JSON.stringify({ version: 1, trees: { a: {} } });

describe('missingWhenPublished', () => {
  it('says nothing about a game that will be complete', () => {
    expect(missingWhenPublished({ entities: [{ name: 'Cube', materialData: { base_color: [1, 1, 1, 1], base_color_texture: null } }], gameUi: null }, ALL)).toEqual([]);
  });

  it('counts each imported file once', () => {
    const model = (assetId: string) => ({ assetRef: { assetId, assetName: '', assetType: 'gltf_model' } });
    const scene = {
      entities: [
        model('m1'), model('m1'), model('m2'),
        { materialData: { base_color_texture: 't1', normal_map_texture: 't2' } }, { materialData: { baseColorTexture: 't1' } },
        { spriteData: { texture_asset_id: 't3' } }, { skeleton2dData: { skins: { default: { attachments: { arm: { texture_id: 't4' } } } } } },
      ],
      tilesets: { t5: { tiles: [] } },
    };
    expect(missingWhenPublished(scene, ALL)).toEqual([
      { part: 'models', text: '2 imported models will be missing. Imported files are not published yet.' },
      { part: 'textures', text: '5 images on objects, sprites or tiles will be missing. Imported files are not published yet.' },
    ]);
    expect(missingWhenPublished({ entities: [model('m')] }, ALL)[0].text).toMatch(/^1 imported model will/);
  });

  it('names what the switch keeps off, and not what follows from it', () => {
    const scene = { entities: [script('forge.input.isPressed("jump"); forge.scene.load("Two");')], gameUi: ui({ widgets: [{ type: 'minimap' }] }), dialogue: DIALOGUE };
    expect(parts(scene, NOTHING)).toEqual(['scripts', 'menus', 'conversations']);
    expect(parts(scene, ALL)).toEqual(['conversations', 'keyboard', 'otherScenes', 'minimap']);
  });

  it('counts only scripts that are on', () => {
    expect(parts({ entities: [script('forge.input.isPressed("a")', false)] }, ALL)).toEqual([]);
  });

  it('knows that a character needs a keyboard also without a script', () => {
    expect(parts({ entities: [{ gameComponents: { components: [{ type: 'characterController', speed: 5 }] } }] }, NOTHING)).toEqual(['keyboard']);
  });

  it('says it only when the player shows no controls on a phone', () => {
    const actions = { jump: { actionType: { type: 'Digital' }, sources: [{ type: 'Key', value: 'Space' }] } };
    const scene = (source: string) => ({ inputBindings: { actions }, entities: [script(source), { entityId: 'hero', gameComponents: { components: [{ type: 'characterController', speed: 5 }] } }] });
    expect(parts(scene(''), ALL)).toEqual([]);
    expect(parts(scene(''), NOTHING)).toEqual(['scripts', 'keyboard']);
    // Nothing is bound to what the game asks for.
    expect(parts({ ...scene('forge.input.isPressed("jump")'), inputBindings: { actions: {} } }, ALL)).toEqual(['keyboard']);
  });

  it.each([
    ['an object with a sound', { entities: [{ audioData: { assetId: 'a' } }] }],
    ['music', { entities: [], musicArrangement: { tracks: [] } }],
    ['a script that plays one', { entities: [script('forge.audio.play("x")')] }],
  ])('says that %s is not heard', (_what, scene) => {
    expect(parts(scene, ALL)).toEqual(['sound']);
  });

  it('counts only screens that show in this scene', () => {
    const scene = (sceneIds: string[] | null) => ({ sceneId: 'one', entities: [], gameUi: ui({ sceneIds, showOnKey: 'Escape' }) });
    expect(parts(scene(['two']), NOTHING)).toEqual([]);
    expect(parts(scene(['one']), NOTHING)).toEqual(['menus']);
    expect(parts(scene(null), ALL)).toEqual(['keyScreens']);
  });

  it('counts the images in menus that a visitor would not see', () => {
    const image = (config: object) => ({ type: 'image', config });
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const gameUi = ui({ widgets: [image({ src: png }), image({ src: 'https://example.com/a.png' }), image({ src: null, assetId: 'a' }), image({ src: null })] });
    expect(missingWhenPublished({ entities: [], gameUi }, ALL)).toEqual([{ part: 'menuImages', text: expect.stringMatching(/^2 images in menus will be missing/) }]);
  });

  it.each([null, 7, [], {}, { entities: 'x', tilesets: 3, gameUi: '{', dialogue: '[]' }, { entities: [null, { assetRef: 1, scriptData: [], gameComponents: null }] }])(
    'does not fail on %j', (scene) => {
      expect(missingWhenPublished(scene, NOTHING)).toEqual([]);
    },
  );
});
