import { expect, it } from 'vitest';
import { starterSceneFile } from '../starterScene';
import { emptySceneFile, isSceneFileEnvelope } from '../sceneValidation';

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

it('has no scripts, because no one is asked about them', () => {
  expect(JSON.stringify(starterSceneFile('A'))).not.toMatch(/script/i);
});

it('gives each scene ids of its own', () => {
  const ids = [starterSceneFile('A'), starterSceneFile('B')].flatMap(({ entities }) => entities.map(({ entityId }) => entityId));
  expect(new Set(ids).size).toBe(4);
});
