// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openProjectOfLevels } from '@/test/utils/projectOfLevels';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { gameForPlayers } from '../gameForPlayers';
import { generateGameHTML } from '../gameTemplate';
import { generateServiceWorker } from '../pwaGenerator';
import { exportAsZip } from '../zipExporter';

vi.mock('@/lib/export/exportedPlayer.bundle', () => ({ default: '/* player */' }));

const PICTURE = 'data:image/png;base64,iVBORw0KGgo=';
const scene = (source: string, more: object = {}) => ({
  formatVersion: 3, metadata: { projectType: '3d' }, entities: [{ entityId: 'a', name: 'A', scriptData: { source, enabled: true } }], ...more,
});
const talk = (id: string) => ({ id, name: id, startNodeId: 'n', variables: {}, nodes: [{ id: 'n', type: 'text', speaker: '', text: `${id} text`, next: null }] });
const open = (id: string) => ({
  ...scene('forge.scene.load("Cave")'), sceneId: id, dialogue: JSON.stringify({ version: 1, trees: { bat: talk('bat'), draft: talk('draft') } }),
});

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 }))));
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('has the scenes that scripts open, each with its own screens, and nothing of the others', () => {
  const ids = openProjectOfLevels('forge.scene.load("Cave")', {
    Cave: scene('forge.dialogue.start("bat")', { assets: { x: { name: 'SECRET.png' } } }), Draft: scene('SECRET'),
  });
  const ui = useUIBuilderStore.getState();
  for (const name of ['Everywhere', 'Depth', 'SECRET']) ui.createScreen(name);
  const screens = useUIBuilderStore.getState().screens;
  ui.updateScreen(screens.find(({ name }) => name === 'Depth')!.id, { sceneIds: [ids.Cave] });
  ui.updateScreen(screens.find(({ name }) => name === 'SECRET')!.id, { sceneIds: [ids.Draft] });

  const game = gameForPlayers(open(ids.Main ?? Object.values(ids)[0]));
  expect(game.list.map(({ name }) => name)).toEqual([Object.keys(ids)[0], 'Cave']);
  const names = (of: Record<string, unknown>) => (JSON.parse(of.gameUi as string) as { screens: { name: string }[] }).screens.map(({ name }) => name);
  expect(names(game.scene)).toEqual(['Everywhere']);
  expect(names(game.levels[0])).toEqual(['Everywhere', 'Depth']);
  expect(game.levels[0].sceneId).toBe(ids.Cave);
  // Only the cave starts it. All conversations are in the first scene.
  expect(game.scene.dialogue).toContain('bat text');
  expect(game.levels[0]).not.toHaveProperty('dialogue');
  expect(JSON.stringify(game)).not.toMatch(/SECRET|draft/);
});

it('puts them into a page, where no text of theirs can end the script', () => {
  const level = JSON.stringify({ name: '</script><script>bad()</script><!--' });
  const html = generateGameHTML({
    title: 'Game', bgColor: '#000000', resolution: 'responsive', sceneData: '{}', player: '', includeDebug: false,
    scenes: [{ id: 'a', name: 'A' }, { id: 'b', name: '</script><!--\u2028' }], levels: [level],
  });
  const page = new DOMParser().parseFromString(html, 'text/html');
  expect(page.getElementById('forge-level-1')!.textContent).not.toBe('');
  expect(JSON.parse(page.getElementById('forge-level-1')!.textContent!)).toEqual(JSON.parse(level));
  expect(html).not.toContain('<script>bad()');
  expect(html).toContain('{"id":"b","name":"\\u003c/script>\\u003c!--\\u2028"}');
});

it('puts them into a ZIP beside the first, a picture of two scenes once, and keeps them for play without a connection', async () => {
  const withPicture = { ...scene(''), picture: PICTURE };
  const zip = await exportAsZip(
    { scene: withPicture, list: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], levels: [withPicture] },
    { format: 'pwa', includeSourceMaps: false, compressTextures: false, title: 'Game', resolution: 'responsive', bgColor: '#000000', includeDebug: false },
  );
  const content = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(zip);
  });
  // Each name is before its file and in the list at the end.
  expect(content.split('levels/1.json')).toHaveLength(4);
  expect(content.split('PK\u0001\u0002').filter((part) => part.includes('assets/textures/'))).toHaveLength(2);
  expect(generateServiceWorker('1', ['levels/1.json'])).toContain("'./levels/1.json',");
});
