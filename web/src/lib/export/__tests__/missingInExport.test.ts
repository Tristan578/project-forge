import { expect, it } from 'vitest';
import { missingInExport, type GameParts } from '../missingInExport';

const game = (parts: Partial<GameParts> = {}): GameParts => ({ sources: [], sounds: 0, screens: [], sceneIds: ['one'], leftOut: [], ...parts });
const screen = (parts: object) => ({ sceneIds: null, widgets: [], ...parts }) as unknown as GameParts['screens'][number];

it('says nothing of a game that works as a file', () => {
  expect(missingInExport(game({ sources: ['forge.spawn("cube"); forge.scene.load("Two"); forge.ui.showScreen("HUD");'], screens: [screen({})] }))).toEqual([]);
});

it.each([
  ['forge.ai.generateTexture("x")', 'forge.ai'],
  ['forge . asset.loadImage("x")', 'forge.asset'],
  ['forge.leaderboard.submit("a", "b", 1)', 'Leaderboards'],
  ['forge.multiplayer.send()', 'Multiplayer'],
  ['forge.audio.play("x")', 'Sound'],
])('names what a script uses: %s', (source, words) => {
  expect(missingInExport(game({ sources: [source] }))).toEqual([expect.stringContaining(words)]);
});

it('names what the scene has without a script, and only what shows in a scene of the game', () => {
  const parts = { showOnKey: 'Tab', widgets: [{ type: 'minimap' }] };
  expect(missingInExport(game({ sounds: 1, screens: [screen(parts)] }))).toHaveLength(3);
  expect(missingInExport(game({ screens: [screen({ ...parts, sceneIds: ['two'] })] }))).toEqual([]);
  expect(missingInExport(game({ sceneIds: ['one', 'two'], screens: [screen({ ...parts, sceneIds: ['two'] })] }))).toHaveLength(2);
  expect(missingInExport(game({ leftOut: ['Scenes that are empty: "B".'] }))).toEqual(['Scenes that are empty: "B".']);
});
