import { expect, it } from 'vitest';
import { healthAtZero, respawnsAtFirst } from '../healthAtZero';

const lost = [{ name: 'HUD' }, { name: 'Lost', showOnNoHealth: true }];

it('lets new health respawn, until the project has a Game Over screen of its own', () => {
  expect([[], [{ name: 'HUD', showOnNoHealth: false }], lost].map(respawnsAtFirst)).toEqual([true, true, false]);
});

it.each([
  [{ respawnOnDeath: true, despawnOnDeath: true }, true, lost, 'comes back'],
  [{ respawnOnDeath: false, despawnOnDeath: true }, true, lost, 'your screen "Lost" opens'],
  [{ respawnOnDeath: false, despawnOnDeath: true }, true, [], 'add a screen with the Game Over preset'],
  [{ respawnOnDeath: false, despawnOnDeath: true }, false, lost, 'Objects that a spawner made are removed'],
  [{ respawnOnDeath: false, despawnOnDeath: false }, false, lost, 'stays where it is.'],
])('says what happens at zero (%o, player: %s)', (health, isPlayer, screens, words) => {
  expect(healthAtZero(health, isPlayer, screens)).toContain(words);
});
