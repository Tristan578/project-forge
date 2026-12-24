import { describe, expect, it } from 'vitest';
import { createWidget } from '@/stores/uiBuilderPresets';
import type { UIScreen, UIWidget } from '@/stores/uiBuilderTypes';
import { readGameUi } from '@/lib/gameUi/readGameUi';
import { toPlayerGameUi } from '../playerGameUi';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SECRET = 'SECRET';
const binding = { stateKey: 'score', direction: 'read', transform: { type: 'map', entries: [{ from: '1', to: 'One', note: SECRET }], note: SECRET }, note: SECRET };
const widgets = [
  createWidget('text', { name: 'title', config: { content: 'Hi {{name}}', binding, note: SECRET } }),
  createWidget('button', { name: 'go', config: { label: 'Go', action: { type: 'set_state', key: 'a', value: 1, note: SECRET }, hoverStyle: { opacity: 0.5, note: SECRET } } }),
  createWidget('image', { name: 'logo', config: { src: PNG, assetId: SECRET, alt: 'Logo' } }),
  createWidget('grid', { name: 'bag', config: { itemBinding: binding, cellTemplate: { ...createWidget('text', { name: 'cell' }), note: SECRET } } }),
  createWidget('slider', { name: 'volume' }), createWidget('toggle', { name: 'sound' }), createWidget('progress_bar', { name: 'bar' }),
  createWidget('panel', { name: 'panel' }), createWidget('scroll_view', { name: 'list' }),
  createWidget('minimap', { name: 'map', config: { trackedEntityIds: [SECRET] } }),
].map((widget) => ({ ...widget, note: SECRET, style: { ...widget.style, note: SECRET }, constraints: { offsetX: 1, offsetY: 0, minWidth: 5, maxWidth: null, minHeight: null, maxHeight: null } }));
const screen = (id: string, extra: object = {}) => ({
  id, name: id, widgets: [], visible: false, showOnStart: true, showOnKey: SECRET, transition: { type: 'fade', durationMs: 1, easing: 'linear', note: SECRET },
  zIndex: 1, backgroundColor: 'red', blockInput: true, pausesGame: true, sceneIds: null, note: SECRET, ...extra,
});
const scene = (screens: unknown[], extra: object = {}) => ({ sceneId: 'main', gameUi: JSON.stringify({ version: 1, screens, globalTheme: { note: SECRET } }), ...extra });
const read = (result: ReturnType<typeof toPlayerGameUi>) => JSON.parse(result.keys.gameUi!) as { screens: UIScreen[]; globalTheme: unknown };

describe('the menus of a published game', () => {
  it('are sent whole, and nothing that is not on the lists is', () => {
    const result = toPlayerGameUi(scene([screen('Menu', { widgets })]), true);
    // The minimap.
    expect(result.isMissing).toBe(true);
    expect(result.keys.sceneId).toBe('main');
    expect(result.keys.gameUi).not.toContain(SECRET);
    const [sent] = read(result).screens;
    // All that the player reads is as the author made it, once the unknown fields are gone.
    const known = JSON.parse(JSON.stringify(widgets, (key, value: unknown) => (key === 'note' ? undefined : value))) as UIWidget[];
    expect(sent.widgets.slice(0, 2)).toEqual(known.slice(0, 2));
    expect(sent.widgets.slice(3, 9)).toEqual(known.slice(3, 9));
    expect(sent.widgets[2].config).toEqual({ src: PNG, fit: 'contain', alt: 'Logo' });
    expect(sent.widgets[9].config).toEqual({});
    expect(sent).toMatchObject({ id: 'Menu', name: 'Menu', showOnStart: true, zIndex: 1, backgroundColor: 'red', blockInput: true, pausesGame: true });
    // The player's reader finds nothing wrong with it.
    const problems: string[] = [];
    expect(readGameUi(result.keys.gameUi, (message) => problems.push(message))?.screens).toHaveLength(1);
    expect(problems).toEqual([]);
  });

  it('are only those of the one scene, without a word about the others', () => {
    const standsFor = [{ sceneId: 'main', id: 'first', name: 'HUD' }, { sceneId: SECRET, id: SECRET, name: SECRET }];
    const result = toPlayerGameUi(scene([screen('Here', { sceneIds: ['main', SECRET], standsFor, showOnKey: null }), screen(SECRET, { sceneIds: ['other'] })]), true);
    const { screens } = read(result);
    expect(screens.map(({ id, sceneIds, standsFor: first }) => [id, sceneIds, first])).toEqual([['Here', null, [standsFor[0]]]]);
    expect(result.keys.gameUi).not.toContain(SECRET);
    expect(result.isMissing).toBe(false);
  });

  it.each<[string, object, boolean, boolean]>([
    ['are off', scene([screen('Menu')]), false, true],
    ['cannot be read', { gameUi: '{"screens": [' }, true, true],
    ['nest too deeply', { gameUi: `{"screens":${'['.repeat(500)}${']'.repeat(500)}}` }, true, true],
    ['are none', {}, true, false],
    ['are none that show here', scene([screen('Menu', { sceneIds: ['other'] })]), true, false],
  ])('are not sent at all when they %s', (_name, data, isOn, isMissing) => {
    expect(toPlayerGameUi(data as Record<string, unknown>, isOn)).toEqual({ keys: {}, isMissing });
  });

  it('lose an image that the player would not show, and the visitor hears of it', () => {
    const pictures = ['https://example.com/a.png', 'data:image/svg+xml;base64,AAAA', ''].map((src) => createWidget('image', { config: { src } }));
    const result = toPlayerGameUi(scene([screen('Menu', { widgets: pictures })]), true);
    expect(read(result).screens[0].widgets.map(({ config }) => (config as { src: unknown }).src)).toEqual([null, null, '']);
    expect(result.isMissing).toBe(true);
  });

  it.each([['a minimap', { widgets: [createWidget('minimap', {})] }, true], ['a key that opens them', { showOnKey: 'Escape' }, true], ['neither', { showOnKey: null }, false]])(
    'say whether parts are missing when they have %s', (_what, extra, isMissing) => {
      expect(toPlayerGameUi(scene([screen('Menu', extra)]), true).isMissing).toBe(isMissing);
    });

  it('say that conversations are missing, and do not send them', () => {
    const dialogue = JSON.stringify({ trees: { a: { id: 'a', text: SECRET } } });
    expect(toPlayerGameUi({ dialogue }, true)).toEqual({ keys: {}, isMissing: true });
    expect(toPlayerGameUi({ dialogue: '{"trees":{}}' }, true).isMissing).toBe(false);
    expect(toPlayerGameUi(scene([screen('Menu')], { dialogue }), true)).toMatchObject({ isMissing: true, keys: { sceneId: 'main' } });
  });
});
