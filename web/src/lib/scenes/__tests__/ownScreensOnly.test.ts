import { expect, it } from 'vitest';
import { withOwnScreensOnly } from '../sceneSetKeys';

it('does not name the screens and scenes of others in what a kept screen replaces', () => {
  const mine = { sceneId: 'main', id: 'old', name: 'Old HUD' };
  const scene = (standsFor: unknown[]) => ({ sceneId: 'main', gameUi: JSON.stringify({ version: 1, screens: [{ id: 'hud', sceneIds: null, standsFor }] }) });
  const kept = withOwnScreensOnly(scene([mine, null, { sceneId: 'secret', id: 'x', name: 'Final boss' }]));
  expect(JSON.parse(kept.gameUi)).toEqual({ version: 1, screens: [{ id: 'hud', sceneIds: null, standsFor: [mine] }] });
  const whole = scene([mine]);
  expect(withOwnScreensOnly(whole)).toBe(whole);
});
