import { expect, it } from 'vitest';
import { missingInExport, type GameParts } from '../missingInExport';

const script = (source: string, enabled = true) => ({ source, enabled });
const game = (parts: Partial<GameParts> = {}): GameParts => ({ scripts: {}, sounds: 0, conversations: 0, screens: [], sceneId: 'one', ...parts });
const screen = (parts: object) => ({ sceneIds: null, widgets: [], ...parts }) as unknown as GameParts['screens'][number];

it('says nothing of a game that works as a file', () => {
  expect(missingInExport(game({ scripts: { a: script('forge.spawn("cube"); forge.scene.restart(); forge.ui.showScreen("HUD");') }, screens: [screen({})] }))).toEqual([]);
});

it.each([
  ['forge.ai.generateTexture("x")', 'forge.ai'],
  ['forge . asset.loadImage("x")', 'forge.asset'],
  ['forge.leaderboard.submit("a", "b", 1)', 'Leaderboards'],
  ['forge.multiplayer.send()', 'Multiplayer'],
  ['forge.scene.load("Two")', 'Only one scene'],
  ['forge.audio.play("x")', 'Sound'],
  ['forge.dialogue.start("x")', 'Conversations'],
])('names what a script uses: %s', (source, words) => {
  expect(missingInExport(game({ scripts: { a: script(source) } }))).toEqual([expect.stringContaining(words)]);
  expect(missingInExport(game({ scripts: { a: script(source, false) } }))).toEqual([]);
});

it('names what the scene has without a script, and only what shows in this scene', () => {
  const parts = { showOnKey: 'Tab', widgets: [{ type: 'minimap' }] };
  expect(missingInExport(game({ sounds: 1, conversations: 1, screens: [screen(parts)] }))).toHaveLength(4);
  expect(missingInExport(game({ screens: [screen({ ...parts, sceneIds: ['two'] })] }))).toEqual([]);
});
