import { expect, it } from 'vitest';
import { healthAtZero, respawnsAtFirst } from '../healthAtZero';

const lost = [{ name: 'HUD', showOnNoHealth: false, sceneIds: null }, { name: 'Lost', showOnNoHealth: true, sceneIds: null }];

it('lets new health respawn, but not that of the player where a Game Over screen of the project would open', () => {
  const inOne = [{ name: 'Lost', showOnNoHealth: true, sceneIds: ['one'] }];
  expect([[], [{ name: 'HUD', showOnNoHealth: false, sceneIds: null }], lost, inOne].map((screens) => respawnsAtFirst(true, screens, 'one'))).toEqual([true, true, false, false]);
  expect([respawnsAtFirst(true, inOne, 'two'), respawnsAtFirst(true, inOne, null)]).toEqual([true, true]);
  expect(respawnsAtFirst(false, lost, 'one')).toBe(true);
});

it.each([
  [{ respawnOnDeath: true, despawnOnDeath: true }, true, lost, 'comes back'],
  [{ respawnOnDeath: false, despawnOnDeath: true }, true, lost, 'your screen "Lost" opens'],
  [{ respawnOnDeath: false, despawnOnDeath: true }, true, [{ ...lost[1], sceneIds: ['two'] }], 'opens only in other scenes'],
  [{ respawnOnDeath: false, despawnOnDeath: true }, true, [], 'add a screen with the Game Over preset'],
  [{ respawnOnDeath: false, despawnOnDeath: true }, false, lost, 'Objects that a spawner made are removed'],
  [{ respawnOnDeath: false, despawnOnDeath: false }, false, lost, 'stays where it is.'],
])('says what happens at zero (%o, player: %s)', (health, isPlayer, screens, words) => {
  expect(healthAtZero(health, isPlayer, screens, 'one')).toContain(words);
});
