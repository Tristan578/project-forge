/**
 * @vitest-environment jsdom
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { useEditorStore } from '@/stores/editorStore';
import { loadStarterScene } from '../loadStarterScene';
import { starterSceneFile } from '../starterScene';
import { emptySceneFile, isSceneFileEnvelope } from '../sceneValidation';

const loadScene = vi.fn(() => true);
beforeEach(() => {
  loadScene.mockClear();
  useEditorStore.setState({ projectType: '3d', sceneName: 'Untitled', loadScene });
});

it('is an empty scene plus a light and a ground that is solid, with its top at height 0', () => {
  const { entities, ...rest } = starterSceneFile('First');
  const { entities: _none, ...empty } = emptySceneFile('First', '3d');
  expect(rest).toEqual(empty);
  expect(isSceneFileEnvelope(starterSceneFile('First'))).toBe(true);
  expect(entities.map(({ name }) => name)).toEqual(['Sun', 'Ground']);
  const [sun, ground] = entities;
  expect(sun.lightData).toMatchObject({ lightType: 'directional', shadowsEnabled: true });
  expect(ground).toMatchObject({ physicsEnabled: true, physicsData: { bodyType: 'fixed', isSensor: false } });
  expect(ground.transform.position[1] + ground.transform.scale[1] / 2).toBe(0);
});

it('has no scripts, because the assistant loads it without asking about scripts', () => {
  expect(JSON.stringify(starterSceneFile('A'))).not.toMatch(/script/i);
});

it('gives each scene ids of its own', () => {
  const ids = [starterSceneFile('A'), starterSceneFile('B')].flatMap(({ entities }) => entities.map(({ entityId }) => entityId));
  expect(new Set(ids).size).toBe(4);
});

it('is loaded into a new 3D scene, and leaves a 2D one empty', async () => {
  expect(await loadStarterScene()).toBe(true);
  expect(JSON.parse((loadScene.mock.calls as unknown[][])[0][0] as string).entities).toHaveLength(2);
  // The project's menus and conversations stay as they are (#10571).
  expect(loadScene).toHaveBeenCalledWith(expect.any(String), { rejectionStrandsEditor: false, projectSet: 'ignore' });
  loadScene.mockClear();
  useEditorStore.setState({ projectType: '2d' });
  expect(await loadStarterScene()).toBe(false);
  expect(loadScene).not.toHaveBeenCalled();
});
