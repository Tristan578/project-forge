/** Scene JSON can come from anyone: what is usable loads, the rest is left out (#10563). */
import { describe, expect, it, vi } from 'vitest';
import { parseSkeletonWire2d } from '@/lib/skeleton2d/skeletonPayload';
import { readPlayDataFromSceneData } from '../scenePlayData';

const EMPTY = readPlayDataFromSceneData(null);
const read = (...entities: unknown[]) => readPlayDataFromSceneData({ entities });
const HEALTH = { type: 'health', maxHp: 40, currentHp: 40, invincibilitySecs: 1, respawnOnDeath: true, respawnPoint: [0, 0, 0] };

describe('readPlayDataFromSceneData', () => {
  it.each([null, undefined, 'text', 5, [], {}, { entities: null }, { entities: {} }, { entities: [null, 4, 'x', []] }])(
    'reads %j as an empty scene',
    (scene) => { expect(readPlayDataFromSceneData(scene)).toEqual(EMPTY); },
  );

  it('keeps the usable scripts and never turns on one that does not say so', () => {
    const { allScripts } = read(
      { entityId: 'good', scriptData: { source: 'a()', enabled: true, template: 'jump' } },
      { entityId: 'off', scriptData: { source: 'b()', enabled: false } },
      { entityId: 'odd', scriptData: { source: 'c()', enabled: 'true', template: 9 } },
      ...[null, 'd()', [], {}, { source: 5, enabled: true }].map((scriptData, i) => ({ entityId: `bad${i}`, scriptData })),
    );
    expect(allScripts).toEqual({
      good: { source: 'a()', enabled: true, template: 'jump' },
      off: { source: 'b()', enabled: false, template: null },
      odd: { source: 'c()', enabled: false, template: null },
    });
  });

  it('keeps the usable components of an entity, and says once which type it cannot use', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { allGameComponents } = read(
      { entityId: 'mixed', gameComponents: { components: [null, { type: 'toString' }, HEALTH, { type: 'fromTheFuture' }] } },
      // The hole is the input under test.
      { entityId: 'hole', gameComponents: { components: [, HEALTH] } },
      { entityId: 'none', gameComponents: { components: [{ type: 'fromTheFuture' }] } },
      { entityId: 'bad', gameComponents: { components: 'health' } },
    );
    expect(Object.keys(allGameComponents)).toEqual(['mixed', 'hole']);
    expect(allGameComponents.mixed).toMatchObject([{ type: 'health', health: { maxHp: 40 } }]);
    expect(allGameComponents.hole).toHaveLength(1);
    expect(warn.mock.calls.filter(([message]) => String(message).includes('"fromTheFuture"'))).toHaveLength(1);
    warn.mockRestore();
  });

  it.each([
    [{ ThirdPersonFollow: { offset: [1, 3, -6], damping: 4, min_distance: 1 } }, { mode: 'thirdPersonFollow', followHeight: 3, followDistance: 6, followSmoothing: 4 }],
    [{ FirstPerson: { eye_height: 2, mouse_sensitivity: 0.3 } }, { mode: 'firstPerson', firstPersonHeight: 2, firstPersonMouseSensitivity: 0.3 }],
    [{ SideScroller: { z_offset: 12, follow_y: true, y_bounds: null, damping: 2 } }, { mode: 'sideScroller', sideScrollerDistance: 12, followSmoothing: 2 }],
    [{ TopDown: { height: 20, damping: 3, follow_rotation: true } }, { mode: 'topDown', topDownHeight: 20, followSmoothing: 3 }],
    [{ Fixed: { look_at: null } }, { mode: 'fixed' }],
    [{ Orbital: { radius: 9, auto_rotate: true, auto_rotate_speed: 30 } }, { mode: 'orbital', orbitalDistance: 9, orbitalAutoRotateSpeed: 30 }],
  ])('reads the camera mode %j', (mode, expected) => {
    const { allGameCameras } = read({ entityId: 'cam', gameCameraData: { mode, target_entity: 'hero' } });
    expect(allGameCameras.cam).toMatchObject({ ...expected, targetEntity: 'hero' });
  });

  it.each([{}, { mode: 'FirstPerson' }, { mode: {} }, { mode: { Unknown: {} } }, { mode: { Fixed: 3 } }])(
    'leaves out the camera %j',
    (gameCameraData) => { expect(read({ entityId: 'cam', gameCameraData }).allGameCameras).toEqual({}); },
  );

  it('fills what a 2D body leaves out with the engine defaults, and reads its switch', () => {
    const { physics2d, physics2dEnabled } = read(
      { entityId: 'a', physics2dData: { body_type: 'Static' }, physics2dEnabled: true },
      { entityId: 'b', physics2dData: { mass: 3 } },
      { entityId: 'c', physics2dData: 'Static', physics2dEnabled: true },
    );
    expect(physics2d).toMatchObject({ a: { bodyType: 'static', size: [1, 1] }, b: { bodyType: 'dynamic', mass: 3 } });
    expect(physics2dEnabled).toEqual({ a: true, b: false });
  });

  it.each([
    [{ Revolute: { limits: [-1, 1], motor_velocity: 2, motor_max_force: 30 } }, { jointType: 'revolute', limits: [-1, 1], motorVelocity: 2, motorMaxForce: 30 }],
    [{ Prismatic: { axis: [0, 1], limits: null, motor_velocity: 0, motor_max_force: 9 } }, { jointType: 'prismatic', axis: [0, 1], motorVelocity: 0, motorMaxForce: 9 }],
    [{ Rope: { max_distance: 4.5 } }, { jointType: 'rope', maxDistance: 4.5 }],
  ])('reads the 2D joint %j', (joint_type, expected) => {
    const joint2dData = { target_entity_id: 'b', joint_type, local_anchor1: [1, 0], local_anchor2: [0, 1] };
    expect(read({ entityId: 'a', joint2dData }).joints2d.a)
      .toEqual({ ...expected, targetEntityId: 'b', localAnchor1: [1, 0], localAnchor2: [0, 1] });
  });

  it('leaves out joints, reverb zones, terrain and sprites it cannot use', () => {
    const zone = { shape: { type: 'box', size: [1, 2, 3] }, preset: 'hall', wetMix: 1, decayTime: 1, preDelay: 1, blendRadius: 1, priority: 0 };
    const data = read(
      { entityId: 'ok', reverbZoneData: zone },
      { entityId: 'a', joint2dData: { target_entity_id: 'b', joint_type: 'Rope' }, reverbZoneData: { ...zone, wetMix: null }, reverbZoneEnabled: true },
      { entityId: 'b', joint2dData: { joint_type: { Rope: {} } }, reverbZoneData: { ...zone, shape: { type: 'box', size: [1, 2] } }, terrainData: { noiseType: 'perlin' } },
      { entityId: 'c', reverbZoneData: { ...zone, shape: { type: 'cone' } }, terrainData: { noiseType: 'toString' }, spriteData: 'hero.png' },
    );
    expect(data).toEqual({ ...EMPTY, reverbZones: { ok: zone }, reverbZonesEnabled: { ok: false } });
  });

  it('leaves out only the field whose parser throws, or refuses it', () => {
    const throws = { get bones(): never { throw new Error('unreadable'); } };
    expect(() => parseSkeletonWire2d(throws)).toThrow('unreadable');
    const data = read(
      { entityId: 'a', scriptData: { source: 'a()', enabled: true }, skeleton2dData: throws },
      { entityId: 'b', scriptData: { source: 'b()', enabled: true }, tilemapData: { tilesetAssetId: 't', layers: [null] } },
    );
    expect(data).toEqual({
      ...EMPTY,
      allScripts: { a: { source: 'a()', enabled: true, template: null }, b: { source: 'b()', enabled: true, template: null } },
    });
  });

  it.each(['__proto__', 'constructor', 'prototype', '', 7])('ignores an entity called %j', (entityId) => {
    const data = readPlayDataFromSceneData(JSON.parse(
      JSON.stringify({ entities: [{ entityId, scriptData: { source: 'x', enabled: true }, activeGameCamera: true }] }),
    ));
    expect(data).toEqual(EMPTY);
    expect(Object.getPrototypeOf(data.allScripts)).toBe(Object.prototype);
  });
});
