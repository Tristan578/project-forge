/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import type { GameCameraData } from '@/stores/slices/types';
import { componentsFor } from '../gameParts';
import { startFollowingPlayer, stopFollowingPlayer } from '../followCamera';

const dispatch = vi.fn((_command: string, _payload: unknown) => ({ success: true }));
const commands = () => dispatch.mock.calls.map(([command]) => command);
const node = (entityId: string, name: string) =>
  ({ entityId, name, parentId: null, children: [], components: [], visible: true });

beforeEach(() => {
  setCommandDispatcher(dispatch);
  useEditorStore.setState({
    sceneGraph: { nodes: { cam: node('cam', 'Main Camera'), hero: node('hero', 'Hero') }, rootIds: ['cam', 'hero'] },
    allGameComponents: { hero: componentsFor('player', 'hero', [0, 0, 0]) },
    allGameCameras: {}, activeGameCameraId: null, projectType: '3d',
  });
  dispatch.mockClear();
});
afterEach(() => stopFollowingPlayer());

it('follows the player from the side where right is right, and stops with the game', () => {
  startFollowingPlayer();
  const [[command, payload], active] = dispatch.mock.calls;
  expect(command).toBe('set_game_camera');
  expect(payload).toMatchObject({ entityId: 'cam', mode: 'thirdPersonFollow', targetEntity: 'hero' });
  expect((payload as { offset: number[] }).offset[2]).toBeGreaterThan(0);
  expect(active).toEqual(['set_active_game_camera', { entityId: 'cam' }]);

  // The engine reports its camera like one the creator chose. It must not stay in the scene.
  useEditorStore.setState({ allGameCameras: { cam: { mode: 'thirdPersonFollow', targetEntity: 'hero' } as GameCameraData }, activeGameCameraId: 'cam' });
  dispatch.mockClear();
  stopFollowingPlayer();
  expect(commands()).toEqual(['remove_game_camera', 'orbit_camera']);
  expect(useEditorStore.getState()).toMatchObject({ allGameCameras: {}, activeGameCameraId: null });

  // So the next Play follows again.
  dispatch.mockClear();
  startFollowingPlayer();
  expect(commands()).toEqual(['set_game_camera', 'set_active_game_camera']);
});

it.each([
  ['the creator chose a camera', { allGameCameras: { cam: { mode: 'topDown', targetEntity: null } as GameCameraData } }],
  ['there is no player', { allGameComponents: {} }],
  ['the game is 2D', { projectType: '2d' as const }],
])('does nothing when %s', (_name, change) => {
  useEditorStore.setState(change);
  startFollowingPlayer();
  stopFollowingPlayer();
  expect(dispatch).not.toHaveBeenCalled();
});
