/**
 * What a load puts in the store must survive an edit (#10563).
 *
 * An edit in the editor or by the AI sends the whole component back, and the engine
 * replaces its own with it. So a field that a parser does not carry is erased by the
 * next edit of any other field. Each sample below sets every field that the Rust struct
 * has, to a value that is not its default, and must come out of the round trip unchanged.
 * The field names are read from the Rust source, so a new field fails here until it is carried.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { toWireComponent } from '@/lib/engine/gameComponentWire';
import { buildSetGameCameraPayload } from '@/lib/game/gameCameraPayload';
import { buildSetJoint2dPayload, buildSetPhysics2dPayload } from '@/lib/physics/physics2dPayload';
import { buildWireSkeletonData2d } from '@/lib/skeleton2d/skeletonPayload';
import { buildSetSpriteDataPayload } from '@/lib/sprite/sprite2dPayload';
import { TILE_COLLISION_SHAPES } from '@/stores/slices/types';
import { readPlayDataFromSceneData } from '../scenePlayData';

const rust = (file: string) => readFileSync(path.resolve(process.cwd(), '../engine/src/core', file), 'utf8');
const camel = (key: string) => key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());

/** The text between the braces that follow `head`. */
function body(source: string, head: string): string {
  const start = source.indexOf(`${head} {`);
  if (start < 0) throw new Error(`${head} is not in the Rust source`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') depth -= 1;
    if (depth === 0) return source.slice(source.indexOf('{', start) + 1, i);
  }
  throw new Error(`${head} is not closed`);
}

/** Field names in declaration order, without those that are never saved. */
function fields(source: string, head: string): string[] {
  const found = [...body(source, head).matchAll(/^\s*(?:pub )?([a-z][a-z0-9_]*): /gm)];
  const skipped = new Set([...body(source, head).matchAll(/#\[serde\(skip\)\]\s*pub ([a-z_]+):/g)].map(([, name]) => name));
  const names = found.map(([, name]) => name).filter((name) => !skipped.has(name));
  if (names.length === 0) throw new Error(`${head} has no fields`);
  return names;
}

const load = (data: Record<string, unknown>) => readPlayDataFromSceneData({ entities: [{ entityId: 'e', ...data }] });
const sorted = (names: Iterable<string>) => [...names].sort();

describe('tilemaps', () => {
  const source = rust('tilemap.rs');
  const layer = {
    name: 'Ground', tiles: [3, null, 7], visible: false, opacity: 0.5, isCollision: true,
    collisionShapes: ['full', 'none', 'slopeLeft'],
    autotileRuleSets: [{ id: 'grass', name: 'Grass', neighbors: 'eight', rules: [{ mask: 255, tile: 4 }], defaultTile: null }],
  };
  const tilemap = { tilesetAssetId: 'tiles', tileSize: [16, 24], mapSize: [3, 1], origin: 'Center', layers: [layer] };

  it('keep every field', () => {
    expect(sorted(Object.keys(layer))).toEqual(sorted(fields(source, 'pub struct TilemapLayer').map(camel)));
    expect(sorted(Object.keys(tilemap))).toEqual(sorted(fields(source, 'pub struct TilemapData').map(camel)));
    expect(load({ tilemapData: tilemap }).tilemaps.e).toEqual(tilemap);
  });

  it('know the shapes the engine knows, and read any other as none', () => {
    const wire = [...body(source, 'pub fn as_wire(self) -> &\'static str').matchAll(/"(\w+)"/g)].map(([, name]) => name);
    expect(sorted(wire)).toEqual(sorted(TILE_COLLISION_SHAPES));
    const read = (collisionShapes: unknown) =>
      load({ tilemapData: { ...tilemap, layers: [{ ...layer, collisionShapes }] } }).tilemaps.e.layers[0].collisionShapes;
    expect(read(wire)).toEqual(wire);
    expect(read(['full', 'toString', null, 4])).toEqual(['full', 'none', 'none', 'none']);
    for (const none of [[], undefined, 'full']) expect(read(none)).toBeUndefined();
  });
});

describe('2D skeletons', () => {
  const source = rust('skeleton2d.rs');
  const bone = {
    name: 'root', parentBone: 'hip', localPosition: [1, 2, 3], localRotation: 30, localScale: [2, 3], length: 5,
    color: [0.1, 0.2, 0.3, 0.4],
  };
  const slot = { name: 's', boneName: 'root', spritePart: 'arm', blendMode: 'screen', attachment: 'sprite' };
  const sprite = { type: 'sprite', texture_id: 'arm.png', offset: [1, 2], rotation: 15, scale: [2, 2] };
  const mesh = {
    type: 'mesh', texture_id: 'cloak.png', vertices: [[0, 0], [1, 0], [0, 1]], uvs: [[0, 0], [1, 0], [0, 1]],
    triangles: [0, 1, 2], weights: [{ bones: ['root'], weights: [1] }, { bones: ['root'], weights: [1] }, { bones: ['root'], weights: [1] }],
  };
  const ik = { name: 'reach', boneChain: ['root', 'hand'], targetEntityId: 'target', bendDirection: -1, mix: 0.5 };
  const skeleton = {
    bones: [bone], slots: [slot], activeSkin: 'armor', ikConstraints: [ik],
    skins: { armor: { name: 'Armor', attachments: { sprite, mesh } } },
  };

  it('keep every field', () => {
    const matches = (sample: object, struct: string) =>
      expect(sorted(Object.keys(sample))).toEqual(sorted(fields(source, struct).map(camel)));
    matches(bone, 'pub struct Bone2dDef');
    matches(slot, 'pub struct SlotDef');
    matches(ik, 'pub struct IkConstraint2d');
    matches(skeleton, 'pub struct SkeletonData2d');
    matches(skeleton.skins.armor, 'pub struct SkinData');
    expect(buildWireSkeletonData2d(load({ skeleton2dData: skeleton }).skeletons2d.e)).toEqual(skeleton);
  });

  // `rename_all` on an enum renames its variants only. `rename_all_fields` would rename these.
  it('send attachment fields under the names the engine reads', () => {
    const attributes = source.slice(source.lastIndexOf('}', source.indexOf('pub enum AttachmentData')), source.indexOf('pub enum AttachmentData'));
    expect(attributes).toContain('rename_all = "camelCase"');
    expect(attributes).not.toContain('rename_all_fields');
    const variants = body(source, 'pub enum AttachmentData');
    expect(sorted(Object.keys(sprite))).toEqual(sorted(['type', ...fields(variants, 'Sprite')]));
    expect(sorted(Object.keys(mesh))).toEqual(sorted(['type', ...fields(variants, 'Mesh')]));
  });
});

describe('game cameras', () => {
  const source = rust('game_camera.rs');
  const modes = body(source, 'pub enum GameCameraMode');
  const samples: Record<string, Record<string, unknown>> = {
    ThirdPersonFollow: { offset: [1, 3, -6], damping: 4, min_distance: 1, max_distance: 20, look_at_target: false, collision_avoidance: false },
    FirstPerson: { eye_height: 2, mouse_sensitivity: 0.3, fov: 90, pitch_clamp: [-45, 45] },
    SideScroller: { z_offset: 12, follow_y: false, y_bounds: [1, 9], damping: 2 },
    TopDown: { height: 20, damping: 3, follow_rotation: true },
    Fixed: { look_at: [1, 2, 3] },
    Orbital: { radius: 9, auto_rotate: true, auto_rotate_speed: 30 },
  };

  it('cover every mode, and the data around it', () => {
    expect(Object.keys(samples)).toEqual([...modes.matchAll(/^ {4}([A-Z]\w+) \{/gm)].map(([, name]) => name));
    expect(fields(source, 'pub struct GameCameraData')).toEqual(['mode', 'target_entity']);
  });

  it.each(Object.entries(samples))('keep every setting of %s', (variant, settings) => {
    expect(sorted(Object.keys(settings))).toEqual(sorted(fields(modes, variant)));
    const { allGameCameras } = load({ gameCameraData: { mode: { [variant]: settings }, target_entity: 'hero' } });
    expect(buildSetGameCameraPayload('e', allGameCameras.e)).toEqual({
      entityId: 'e',
      mode: variant.charAt(0).toLowerCase() + variant.slice(1),
      targetEntity: 'hero',
      ...Object.fromEntries(Object.entries(settings).map(([key, value]) => [camel(key), value])),
    });
  });
});

it('2D bodies keep every field', () => {
  const physics2dData = {
    body_type: 'Kinematic', collider_shape: 'ConvexPolygon', size: [3, 4], radius: 2, vertices: [[0, 0], [1, 0], [0, 1]],
    mass: 7, friction: 0.1, restitution: 0.9, gravity_scale: 2, is_sensor: true, lock_rotation: true,
    continuous_detection: true, one_way_platform: true, surface_velocity: [5, 6],
  };
  expect(sorted(Object.keys(physics2dData))).toEqual(sorted(fields(rust('physics_2d.rs'), 'pub struct Physics2dData')));
  const { physicsData } = buildSetPhysics2dPayload('e', load({ physics2dData }).physics2d.e, true);
  const { bodyType, colliderShape, ...rest } = physicsData as Record<string, unknown>;
  expect([bodyType, colliderShape]).toEqual(['kinematic', 'convex_polygon']);
  const { body_type: _type, collider_shape: _shape, ...expected } = physics2dData;
  expect(rest).toEqual(Object.fromEntries(Object.entries(expected).map(([key, value]) => [camel(key), value])));
});

it('sprites keep every field', () => {
  const spriteData = {
    texture_asset_id: 'hero.png', color_tint: [0.1, 0.2, 0.3, 0.4], flip_x: true, flip_y: true, custom_size: [3, 4],
    sorting_layer: 'Foreground', sorting_order: 7, anchor: 'BottomRight',
  };
  expect(sorted(Object.keys(spriteData))).toEqual(sorted(fields(rust('sprite.rs'), 'pub struct SpriteData')));
  expect(buildSetSpriteDataPayload('e', load({ spriteData }).sprites.e)).toEqual({
    entityId: 'e', ...Object.fromEntries(Object.entries(spriteData).map(([key, value]) => [camel(key), value])),
  });
});

describe('2D joints', () => {
  const source = rust('physics_2d.rs');
  const types = body(source, 'pub enum JointType2d');
  const samples: Record<string, Record<string, unknown>> = {
    Revolute: { limits: [-1, 1], motor_velocity: 2, motor_max_force: 30 },
    Prismatic: { axis: [0, 1], limits: [0, 3], motor_velocity: 1, motor_max_force: 9 },
    Rope: { max_distance: 4.5 },
    Spring: { rest_length: 2.5, stiffness: 60, damping: 0.75 },
  };

  it('cover every type, and the data around it', () => {
    expect(Object.keys(samples)).toEqual([...types.matchAll(/^ {4}([A-Z]\w+) \{/gm)].map(([, name]) => name));
    expect(fields(source, 'pub struct PhysicsJoint2d')).toEqual(['target_entity_id', 'joint_type', 'local_anchor1', 'local_anchor2']);
  });

  it.each(Object.entries(samples))('keep every setting of %s', (variant, settings) => {
    expect(sorted(Object.keys(settings))).toEqual(sorted(fields(types, variant)));
    const joint2dData = { target_entity_id: 'b', joint_type: { [variant]: settings }, local_anchor1: [1, 2], local_anchor2: [3, 4] };
    expect(buildSetJoint2dPayload('e', load({ joint2dData }).joints2d.e)).toMatchObject({
      targetEntityId: 'b', jointType: variant.toLowerCase(), localAnchor1: [1, 2], localAnchor2: [3, 4],
      ...Object.fromEntries(Object.entries(settings).map(([key, value]) => [camel(key), value])),
    });
  });
});

it('reverb zones and terrain keep every field', () => {
  const reverbZoneData = {
    shape: { type: 'box', size: [1, 2, 3] }, preset: 'cave', wetMix: 0.8, decayTime: 3, preDelay: 20, blendRadius: 2, priority: 4,
  };
  const terrainData = {
    noiseType: 'simplex', octaves: 3, frequency: 0.05, amplitude: 0.4, heightScale: 12, seed: 9, resolution: 128, size: 80,
  };
  expect(sorted(Object.keys(reverbZoneData))).toEqual(sorted(fields(rust('reverb_zone.rs'), 'pub struct ReverbZoneData').map(camel)));
  expect(sorted(Object.keys(terrainData))).toEqual(sorted(fields(rust('terrain.rs'), 'pub struct TerrainData').map(camel)));
  const loaded = load({ reverbZoneData, terrainData });
  expect(loaded.reverbZones.e).toEqual(reverbZoneData);
  expect(loaded.terrainData.e).toEqual(terrainData);
});

it('scripts keep every field', () => {
  const scriptData = { source: 'a()', enabled: true, template: 'jump' };
  expect(Object.keys(scriptData)).toEqual(fields(rust('scripting.rs'), 'pub struct ScriptData'));
  expect(load({ scriptData }).allScripts.e).toEqual(scriptData);
});

describe('game components', () => {
  const source = rust('game_components.rs');
  const samples: Record<string, Record<string, unknown>> = {
    CharacterController: { speed: 7, jumpHeight: 9, gravityScale: 2, canDoubleJump: true },
    Health: { maxHp: 40, currentHp: 30, invincibilitySecs: 1, respawnOnDeath: false, respawnPoint: [1, 2, 3], despawnOnDeath: false },
    Collectible: { value: 3, destroyOnCollect: false, pickupSoundAsset: 'ding', rotateSpeed: 45 },
    DamageZone: { damagePerSecond: 5, oneShot: true },
    Checkpoint: { autoSave: false },
    Teleporter: { targetPosition: [4, 5, 6], cooldownSecs: 2 },
    MovingPlatform: { speed: 3, waypoints: [[1, 0, 0], [2, 0, 0], [3, 0, 0]], pauseDuration: 2, loopMode: 'once' },
    TriggerZone: { eventName: 'door', oneShot: true },
    Spawner: { entityType: 'sphere', intervalSecs: 9, maxCount: 2, spawnOffset: [1, 1, 1], onTrigger: 'door' },
    Follower: { targetEntityId: 'hero', speed: 6, stopDistance: 4, lookAtTarget: false },
    Projectile: { speed: 20, damage: 3, lifetimeSecs: 2, gravity: true, destroyOnHit: false },
    WinCondition: { conditionType: 'reachGoal', targetScore: 5, targetEntityId: 'flag' },
    DialogueTrigger: { dialogueTreeId: 'intro', interactionRadius: 6, autoStart: true, oneShot: true, interactionKey: 'talk' },
  };

  it('cover every type', () => {
    expect(Object.keys(samples)).toEqual([...body(source, 'pub enum GameComponentData').matchAll(/^\s*(\w+)\(/gm)].map(([, name]) => name));
  });

  it.each(Object.entries(samples))('keep every field of %s', (name, sample) => {
    expect(sorted(Object.keys(sample))).toEqual(sorted(fields(source, `pub struct ${name}Data`).map(camel)));
    const type = name.charAt(0).toLowerCase() + name.slice(1);
    const { allGameComponents } = load({ gameComponents: { components: [{ type, ...sample }] } });
    expect(toWireComponent(allGameComponents.e[0]).properties).toEqual(sample);
  });
});
