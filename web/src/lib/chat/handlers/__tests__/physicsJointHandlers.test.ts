/**
 * Tests for physicsJointHandlers — physics, joints, CSG, terrain,
 * extrude, lathe, array, and combine mesh commands.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invokeHandler } from './handlerTestUtils';
import { physicsJointHandlers } from '../physicsJointHandlers';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { answerMeshOperation, MESH_OPERATION_TIMEOUT_MS } from '@/lib/engine/meshOperations';

vi.mock('@vercel/analytics', () => ({ track: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});

// ===========================================================================
// update_physics
// ===========================================================================

/** Without the questions about the object, which come before and after the change. */
const changesSent = (dispatch: { mock: { calls: unknown[][] } }) =>
  dispatch.mock.calls.filter(([command]) => command === 'update_physics') as [string, Record<string, unknown>][];

describe('update_physics', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'update_physics', {
      bodyType: 'dynamic',
    });
    expect(result.success).toBe(false);
  });

  it('dispatches ONLY the fields the tool call supplied', async () => {
    const { result, dispatchCommand } = await invokeHandler(physicsJointHandlers, 'update_physics', {
      entityId: 'ent-1',
      bodyType: 'fixed',
    });

    expect(result.success).toBe(true);
    const changes = changesSent(dispatchCommand);
    expect(changes).toHaveLength(1);
    const [[, payload]] = changes;
    // FULL-shape equality on purpose. `expect.objectContaining` is exactly what
    // let the old 13-field payload go unnoticed: it asserts what IS there and is
    // blind to the ten invented fields that flipped platforms to dynamic.
    expect(payload).toEqual({ entityId: 'ent-1', bodyType: 'fixed' });
  });

  it('never sources unspecified fields from another entity\'s primaryPhysics', async () => {
    // `primaryPhysics` is the SELECTED entity's config. Synthesizing a full
    // payload from it made "make the ground bouncier" copy the selected sensor
    // cube's bodyType/isSensor onto the ground and drop the player through the
    // level (PF-1118 F4).
    const selectedEntityPhysics = {
      bodyType: 'dynamic',
      colliderShape: 'ball',
      restitution: 0.8,
      friction: 0.3,
      density: 2.0,
      gravityScale: 1.0,
      lockTranslationX: false, lockTranslationY: false, lockTranslationZ: false,
      lockRotationX: false, lockRotationY: false, lockRotationZ: false,
      isSensor: true,
    };
    const { dispatchCommand, store } = await invokeHandler(physicsJointHandlers, 'update_physics', {
      entityId: 'ground',
      restitution: 0.9,
    }, { primaryPhysics: selectedEntityPhysics });

    const [[, payload]] = changesSent(dispatchCommand);
    expect(payload).toEqual({ entityId: 'ground', restitution: 0.9 });
    // And the global selection state stays untouched — `store.updatePhysics`
    // writes `primaryPhysics` unconditionally, desyncing the inspector from the
    // entity it is actually showing.
    expect(store.updatePhysics).not.toHaveBeenCalled();
  });

  it('accepts all valid bodyType values', async () => {
    const bodyTypes = ['dynamic', 'fixed', 'kinematic_position', 'kinematic_velocity'];
    for (const bodyType of bodyTypes) {
      const { result } = await invokeHandler(physicsJointHandlers, 'update_physics', {
        entityId: 'ent-1',
        bodyType,
      });
      expect(result.success).toBe(true);
    }
  });

  it('accepts all valid colliderShape values', async () => {
    const shapes = ['cuboid', 'ball', 'cylinder', 'capsule', 'auto'];
    for (const colliderShape of shapes) {
      const { result } = await invokeHandler(physicsJointHandlers, 'update_physics', {
        entityId: 'ent-1',
        colliderShape,
      });
      expect(result.success).toBe(true);
    }
  });

  it('rejects invalid bodyType', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'update_physics', {
      entityId: 'ent-1',
      bodyType: 'flying',
    });
    expect(result.success).toBe(false);
  });

  it('dispatches only the lock flags that were named, not all six', async () => {
    const { dispatchCommand } = await invokeHandler(physicsJointHandlers, 'update_physics', {
      entityId: 'ent-1',
      lockTranslationY: true,
      lockRotationX: true,
    });
    const [[, payload]] = changesSent(dispatchCommand);
    // The four unnamed lock flags must be ABSENT, not `false` — the engine's
    // PhysicsPatch leaves an absent field alone, whereas a `false` would unlock
    // an axis the user never mentioned.
    expect(payload).toEqual({ entityId: 'ent-1', lockTranslationY: true, lockRotationX: true });
  });
});

// ===========================================================================
// toggle_physics
// ===========================================================================

describe('toggle_physics', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'toggle_physics', {
      enabled: true,
    });
    expect(result.success).toBe(false);
  });

  it('returns error when enabled is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'toggle_physics', {
      entityId: 'ent-1',
    });
    expect(result.success).toBe(false);
  });

  it('enables physics and returns message', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'toggle_physics', {
      entityId: 'ent-1',
      enabled: true,
    });
    expect(result.success).toBe(true);
    expect(store.togglePhysics).toHaveBeenCalledWith('ent-1', true);
    const data = result.result as { message: string };
    expect(data.message).toContain('enabled');
  });

  it('disables physics and returns message', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'toggle_physics', {
      entityId: 'ent-1',
      enabled: false,
    });
    expect(result.success).toBe(true);
    expect(store.togglePhysics).toHaveBeenCalledWith('ent-1', false);
    const data = result.result as { message: string };
    expect(data.message).toContain('disabled');
  });
});

// ===========================================================================
// toggle_debug_physics
// ===========================================================================

describe('toggle_debug_physics', () => {
  it('calls store.toggleDebugPhysics and returns success', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'toggle_debug_physics', {});
    expect(result.success).toBe(true);
    expect(store.toggleDebugPhysics).toHaveBeenCalledTimes(1);
  });

  it('returns message confirming toggle', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'toggle_debug_physics', {});
    const data = result.result as { message: string };
    expect(data.message).toContain('Toggled');
  });
});

// ===========================================================================
// get_physics
// ===========================================================================

describe('get_physics', () => {
  it('returns physics data and enabled state from store', async () => {
    const physics = { bodyType: 'dynamic', colliderShape: 'ball' };
    const { result } = await invokeHandler(physicsJointHandlers, 'get_physics', {}, {
      primaryPhysics: physics,
      physicsEnabled: true,
    });
    expect(result.success).toBe(true);
    const data = result.result as { physics: unknown; enabled: boolean };
    expect(data.physics).toEqual(physics);
    expect(data.enabled).toBe(true);
  });

  it('returns null physics when entity has no physics', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'get_physics', {}, {
      primaryPhysics: null,
      physicsEnabled: false,
    });
    const data = result.result as { physics: null; enabled: boolean };
    expect(data.physics).toBeNull();
    expect(data.enabled).toBe(false);
  });
});

// ===========================================================================
// apply_force
// ===========================================================================

describe('apply_force', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'apply_force', {});
    expect(result.success).toBe(false);
  });

  it('sends force, torque and impulse to the engine while the game plays', async () => {
    const { result, dispatchCommand } = await invokeHandler(physicsJointHandlers, 'apply_force', {
      entityId: 'ent-1', force: [1, 0, 0], torque: [0, 1, 0], impulse: [0, 5, 0],
    }, { engineMode: 'play' });
    expect(result.success).toBe(true);
    expect(dispatchCommand.mock.calls.filter(([command]) => command !== 'get_object_state')).toEqual([
      ['apply_force', { entityId: 'ent-1', force: [1, 0, 0], torque: [0, 1, 0] }],
      ['apply_force', { entityId: 'ent-1', force: [0, 5, 0], isImpulse: true }],
    ]);
  });

});

// ===========================================================================
// create_joint
// ===========================================================================

describe('create_joint', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'create_joint', {});
    expect(result.success).toBe(false);
  });

  it('creates revolute joint by default', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'create_joint', {
      entityId: 'ent-1',
    });
    expect(result.success).toBe(true);
    expect(store.createJoint).toHaveBeenCalledTimes(1);
    const [entityId, jointData] = (store.createJoint as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { jointType: string }];
    expect(entityId).toBe('ent-1');
    expect(jointData.jointType).toBe('revolute');
  });

  it('creates joint with specified type', async () => {
    const { store } = await invokeHandler(physicsJointHandlers, 'create_joint', {
      entityId: 'ent-1',
      jointType: 'fixed',
    });
    const [, jointData] = (store.createJoint as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { jointType: string }];
    expect(jointData.jointType).toBe('fixed');
  });

  it('accepts all valid joint types', async () => {
    const types = ['fixed', 'revolute', 'spherical', 'prismatic', 'rope', 'spring'];
    for (const jointType of types) {
      const { result } = await invokeHandler(physicsJointHandlers, 'create_joint', {
        entityId: 'ent-1',
        jointType,
      });
      expect(result.success).toBe(true);
    }
  });

  it('applies limits and motor when provided', async () => {
    const { store } = await invokeHandler(physicsJointHandlers, 'create_joint', {
      entityId: 'ent-1',
      limits: { min: -1.5, max: 1.5 },
      motor: { targetVelocity: 2.0, maxForce: 100 },
    });
    const [, jointData] = (store.createJoint as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      { limits: { min: number; max: number }; motor: { targetVelocity: number } },
    ];
    expect(jointData.limits).toEqual({ min: -1.5, max: 1.5 });
    expect(jointData.motor.targetVelocity).toBe(2.0);
  });

  it('result message includes joint type and entity id', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'create_joint', {
      entityId: 'ent-1',
      jointType: 'spring',
    });
    const data = result.result as { message: string };
    expect(data.message).toContain('spring');
    expect(data.message).toContain('ent-1');
  });
});

// ===========================================================================
// update_joint
// ===========================================================================

describe('update_joint', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'update_joint', {
      jointType: 'fixed',
    });
    expect(result.success).toBe(false);
  });

  it('updates only provided fields', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'update_joint', {
      entityId: 'ent-1',
      connectedEntityId: 'ent-2',
    });
    expect(result.success).toBe(true);
    const [entityId, updates] = (store.updateJoint as ReturnType<typeof vi.fn>).mock.calls[0] as [string, Record<string, unknown>];
    expect(entityId).toBe('ent-1');
    expect(updates.connectedEntityId).toBe('ent-2');
    // jointType not passed, so should not be in updates
    expect(updates.jointType).toBeUndefined();
  });

  it('result message includes entity id', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'update_joint', {
      entityId: 'ent-1',
      jointType: 'rope',
    });
    const data = result.result as { message: string };
    expect(data.message).toContain('ent-1');
  });
});

// ===========================================================================
// remove_joint
// ===========================================================================

describe('remove_joint', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'remove_joint', {});
    expect(result.success).toBe(false);
  });

  it('calls store.removeJoint with correct entityId', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'remove_joint', {
      entityId: 'ent-1',
    });
    expect(result.success).toBe(true);
    expect(store.removeJoint).toHaveBeenCalledWith('ent-1');
  });
});

// ===========================================================================
// get_joint
// ===========================================================================

describe('get_joint', () => {
  it('returns primaryJoint from store', async () => {
    const joint = { jointType: 'revolute', connectedEntityId: 'ent-2' };
    const { result } = await invokeHandler(physicsJointHandlers, 'get_joint', {}, {
      primaryJoint: joint,
    });
    expect(result.success).toBe(true);
    const data = result.result as { joint: unknown };
    expect(data.joint).toEqual(joint);
  });

  it('returns null joint when no joint present', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'get_joint', {}, {
      primaryJoint: null,
    });
    const data = result.result as { joint: null };
    expect(data.joint).toBeNull();
  });
});

// ===========================================================================
// csg_union / csg_subtract / csg_intersect
// ===========================================================================

describe('spawn_terrain name and position', () => {
  it('passes both on', async () => {
    const { store } = await invokeHandler(physicsJointHandlers, 'spawn_terrain', { name: 'Hills', position: [1, 2, 3], size: 50 });
    expect(store.spawnTerrain).toHaveBeenCalledWith({ position: [1, 2, 3], size: 50 }, 'Hills');
  });
});

describe('csg operations', () => {
  it('csg_union returns error when entityIdA is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'csg_union', {
      entityIdB: 'ent-2',
    });
    expect(result.success).toBe(false);
  });

  it('csg_union dispatches to the engine with correct args', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'csg_union', {
      entityIdA: 'ent-1',
      entityIdB: 'ent-2',
    });
    expect(result.success).toBe(true);
    expect(store.csgUnion).toHaveBeenCalledWith('ent-1', 'ent-2', true, undefined, expect.any(String));
  });

  it.each([['csg_union', 'csgUnion'], ['csg_subtract', 'csgSubtract'], ['csg_intersect', 'csgIntersect']] as const)('%s gives the result the requested name', async (tool, action) => {
    const { store } = await invokeHandler(physicsJointHandlers, tool, { entityIdA: 'a', entityIdB: 'b', name: 'Door frame' });
    expect(store[action]).toHaveBeenCalledWith('a', 'b', true, 'Door frame', expect.any(String));
  });

  it('csg_union passes deleteSources=false when specified', async () => {
    const { store } = await invokeHandler(physicsJointHandlers, 'csg_union', {
      entityIdA: 'ent-1',
      entityIdB: 'ent-2',
      deleteSources: false,
    });
    expect(store.csgUnion).toHaveBeenCalledWith('ent-1', 'ent-2', false, undefined, expect.any(String));
  });

  it('csg_subtract dispatches to the engine', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'csg_subtract', {
      entityIdA: 'ent-1',
      entityIdB: 'ent-2',
    });
    expect(result.success).toBe(true);
    expect(store.csgSubtract).toHaveBeenCalledWith('ent-1', 'ent-2', true, undefined, expect.any(String));
  });

  it('csg_intersect dispatches to the engine', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'csg_intersect', {
      entityIdA: 'ent-1',
      entityIdB: 'ent-2',
    });
    expect(result.success).toBe(true);
    expect(store.csgIntersect).toHaveBeenCalledWith('ent-1', 'ent-2', true, undefined, expect.any(String));
  });
});

// ===========================================================================
// spawn_terrain
// ===========================================================================

describe('spawn_terrain', () => {
  it('spawns terrain with empty args using defaults', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'spawn_terrain', {});
    expect(result.success).toBe(true);
    expect(store.spawnTerrain).toHaveBeenCalledTimes(1);
    const data = result.result as { message: string };
    expect(data.message).toBe('Terrain spawned');
  });

  it('passes all terrain parameters to spawnTerrain', async () => {
    const params = {
      noiseType: 'perlin',
      octaves: 6,
      frequency: 0.01,
      amplitude: 1.0,
      heightScale: 20,
      seed: 42,
      resolution: 128,
      size: 100.0,
    };
    const { store } = await invokeHandler(physicsJointHandlers, 'spawn_terrain', params);
    const [terrainArgs] = (store.spawnTerrain as ReturnType<typeof vi.fn>).mock.calls[0] as [Record<string, unknown>];
    expect(terrainArgs).toMatchObject(params);
  });

  it('rejects invalid noiseType', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'spawn_terrain', {
      noiseType: 'fractal',
    });
    expect(result.success).toBe(false);
  });

  it('returns the spawned entityId so follow-up commands can target it', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'spawn_terrain', {});
    const data = result.result as { entityId: string };
    expect(data.entityId).toBe('terrain-1');
  });

  it('reports failure when the engine is not ready instead of claiming success', async () => {
    // `spawnTerrain` returns undefined when nothing was dispatched. Reporting
    // success there tells the model a terrain exists when none does, and it
    // then aims sculpt/update commands at an id that names nothing.
    const { result } = await invokeHandler(
      physicsJointHandlers,
      'spawn_terrain',
      {},
      { spawnTerrain: vi.fn(() => undefined) }
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('not ready');
  });
});

// ===========================================================================
// update_terrain
// ===========================================================================

describe('update_terrain', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'update_terrain', {
      heightScale: 10,
    });
    expect(result.success).toBe(false);
  });

  it('returns error when entity is not a terrain', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'update_terrain', {
      entityId: 'ent-1',
      heightScale: 10,
    }, { terrainData: {} });
    expect(result.success).toBe(false);
    expect(result.error).toBe('Entity is not a terrain');
  });

  it('merges provided fields with existing terrain data', async () => {
    const existingTerrain = {
      noiseType: 'perlin',
      octaves: 4,
      frequency: 0.02,
      amplitude: 1.0,
      heightScale: 10,
      seed: 0,
      resolution: 64,
      size: 50.0,
    };
    const { result, store } = await invokeHandler(physicsJointHandlers, 'update_terrain', {
      entityId: 'ent-1',
      heightScale: 25,
    }, { terrainData: { 'ent-1': existingTerrain } });
    expect(result.success).toBe(true);
    const [entityId, updated] = (store.updateTerrain as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { heightScale: number; octaves: number }];
    expect(entityId).toBe('ent-1');
    expect(updated.heightScale).toBe(25);
    expect(updated.octaves).toBe(4); // preserved
  });

  it('rejects inherited terrain data without dispatching an update, while accepting an own record', async () => {
    const terrain = {
      noiseType: 'perlin', octaves: 4, frequency: 0.02, amplitude: 1,
      heightScale: 10, seed: 0, resolution: 64, size: 50,
    };
    const inherited = Object.create({ ghost: terrain }) as Record<string, typeof terrain>;
    const missing = await invokeHandler(physicsJointHandlers, 'update_terrain', {
      entityId: 'ghost', heightScale: 25,
    }, { terrainData: inherited });
    expect(missing.result).toEqual({ success: false, error: 'Entity is not a terrain' });
    expect(missing.store.updateTerrain).not.toHaveBeenCalled();
    expect(missing.dispatchCommand).not.toHaveBeenCalled();

    const own = await invokeHandler(physicsJointHandlers, 'update_terrain', {
      entityId: 'ghost', heightScale: 25,
    }, { terrainData: { ghost: terrain } });
    expect(own.result.success).toBe(true);
    expect(own.store.updateTerrain).toHaveBeenCalledWith('ghost', { ...terrain, heightScale: 25 });
  });
});

// ===========================================================================
// sculpt_terrain
// ===========================================================================

describe('sculpt_terrain', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'sculpt_terrain', {
      position: [0, 0],
      radius: 5,
      strength: 1,
    });
    expect(result.success).toBe(false);
  });

  it('calls store.sculptTerrain with correct args', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'sculpt_terrain', {
      entityId: 'ent-1',
      position: [10, 20],
      radius: 5,
      strength: 0.5,
    });
    expect(result.success).toBe(true);
    expect(store.sculptTerrain).toHaveBeenCalledWith('ent-1', [10, 20], 5, 0.5);
  });
});

// ===========================================================================
// get_terrain
// ===========================================================================

describe('get_terrain', () => {
  it('returns error when entity is not a terrain', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'get_terrain', {
      entityId: 'ent-1',
    }, { terrainData: {} });
    expect(result.success).toBe(false);
    expect(result.error).toBe('Entity is not a terrain');
  });

  it('returns terrain data when entity is a terrain', async () => {
    const terrainData = { noiseType: 'simplex', heightScale: 15 };
    const { result } = await invokeHandler(physicsJointHandlers, 'get_terrain', {
      entityId: 'ent-1',
    }, { terrainData: { 'ent-1': terrainData } });
    expect(result.success).toBe(true);
    const data = result.result as { terrainData: unknown };
    expect(data.terrainData).toEqual(terrainData);
  });

  it('does not return inherited terrain data, but returns the same own-key control', async () => {
    const terrainData = { noiseType: 'simplex', heightScale: 15 };
    const inherited = await invokeHandler(physicsJointHandlers, 'get_terrain', {
      entityId: 'constructor',
    }, { terrainData: Object.create({ constructor: terrainData }) });
    expect(inherited.result).toEqual({ success: false, error: 'Entity is not a terrain' });
    expect(inherited.dispatchCommand).not.toHaveBeenCalled();

    const own = await invokeHandler(physicsJointHandlers, 'get_terrain', {
      entityId: 'constructor',
    }, { terrainData: { constructor: terrainData } });
    expect(own.result).toEqual({ success: true, result: { terrainData } });
  });
});

// ===========================================================================
// extrude_shape
// ===========================================================================

describe('extrude_shape', () => {
  it('returns error when shape is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'extrude_shape', {});
    expect(result.success).toBe(false);
  });

  it('rejects invalid shape', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'extrude_shape', {
      shape: 'triangle',
    });
    expect(result.success).toBe(false);
  });

  it('accepts all valid shapes', async () => {
    const shapes = ['circle', 'square', 'hexagon', 'star'];
    for (const shape of shapes) {
      const { result } = await invokeHandler(physicsJointHandlers, 'extrude_shape', { shape });
      expect(result.success).toBe(true);
    }
  });

  it('calls store.extrudeShape with shape and opts', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'extrude_shape', {
      shape: 'circle',
      radius: 2.0,
      length: 5.0,
    });
    expect(result.success).toBe(true);
    const [shape, opts] = (store.extrudeShape as ReturnType<typeof vi.fn>).mock.calls[0] as [string, Record<string, unknown>];
    expect(shape).toBe('circle');
    expect(opts.radius).toBe(2.0);
    expect(opts.length).toBe(5.0);
  });

  it('result message includes shape name', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'extrude_shape', {
      shape: 'hexagon',
    });
    const data = result.result as { message: string };
    expect(data.message).toContain('hexagon');
  });
});

// ===========================================================================
// lathe_shape
// ===========================================================================

describe('lathe_shape', () => {
  it('returns error when profile is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'lathe_shape', {});
    expect(result.success).toBe(false);
  });

  it('returns error when profile has fewer than 2 points', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'lathe_shape', {
      profile: [[0, 0]],
    });
    expect(result.success).toBe(false);
  });

  it('calls store.latheShape with profile and options', async () => {
    const profile = [[0, 0], [1, 0], [1, 2], [0, 2]];
    const { result, store } = await invokeHandler(physicsJointHandlers, 'lathe_shape', {
      profile,
      segments: 16,
      name: 'Vase',
    });
    expect(result.success).toBe(true);
    const [lProfile, opts] = (store.latheShape as ReturnType<typeof vi.fn>).mock.calls[0] as [unknown[], Record<string, unknown>];
    expect(lProfile).toEqual(profile);
    expect(opts.segments).toBe(16);
    expect(opts.name).toBe('Vase');
  });
});

// ===========================================================================
// array_entity
// ===========================================================================

describe('array_entity', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'array_entity', {
      pattern: 'grid',
    });
    expect(result.success).toBe(false);
  });

  it('returns error when pattern is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'array_entity', {
      entityId: 'ent-1',
    });
    expect(result.success).toBe(false);
  });

  it('rejects invalid pattern', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'array_entity', {
      entityId: 'ent-1',
      pattern: 'spiral',
    });
    expect(result.success).toBe(false);
  });

  it('calls store.arrayEntity with pattern and opts', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'array_entity', {
      entityId: 'ent-1',
      pattern: 'grid',
      countX: 3,
      countY: 2,
      spacingX: 2.0,
    });
    expect(result.success).toBe(true);
    const [entityId, opts] = (store.arrayEntity as ReturnType<typeof vi.fn>).mock.calls[0] as [string, Record<string, unknown>];
    expect(entityId).toBe('ent-1');
    expect(opts.pattern).toBe('grid');
    expect(opts.countX).toBe(3);
  });

  it('accepts circle pattern', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'array_entity', {
      entityId: 'ent-1',
      pattern: 'circle',
      circleCount: 8,
      circleRadius: 5.0,
    });
    expect(result.success).toBe(true);
    const data = result.result as { message: string };
    expect(data.message).toContain('circle');
  });
});

// Through the real store and its dispatcher (#10762).
describe('a shape that the engine refuses', () => {
  it.each([
    ['extrude_shape', { shape: 'circle' }],
    ['lathe_shape', { profile: [[0, 0], [1, 0]] }],
    ['array_entity', { entityId: 'ent-1', pattern: 'grid' }],
  ])('%s says that nothing was made, and why', async (tool, args) => {
    const dispatch = vi.fn();
    const run = () => physicsJointHandlers[tool](args, { store: useEditorStore.getState(), dispatchCommand: dispatch });
    setCommandDispatcher(dispatch);
    dispatch.mockReturnValue({ success: false, error: 'missing field `segments`' });
    expect(await run()).toEqual({ success: false, error: 'Nothing was made. missing field `segments`' });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(tool, args);

    dispatch.mockReturnValue({ success: true });
    expect(await run()).toMatchObject({ success: true });
  });
});

// ===========================================================================
// combine_meshes
// ===========================================================================

describe('combine_meshes', () => {
  it('returns error when entityIds is missing', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'combine_meshes', {});
    expect(result.success).toBe(false);
  });

  it('returns error when entityIds has fewer than 2 items', async () => {
    const { result } = await invokeHandler(physicsJointHandlers, 'combine_meshes', {
      entityIds: ['ent-1'],
    });
    expect(result.success).toBe(false);
  });

  it('calls store.combineMeshes with correct args', async () => {
    const { result, store } = await invokeHandler(physicsJointHandlers, 'combine_meshes', {
      entityIds: ['ent-1', 'ent-2', 'ent-3'],
      deleteSources: true,
      name: 'Combined',
    });
    expect(result.success).toBe(true);
    expect(store.combineMeshes).toHaveBeenCalledWith(
      ['ent-1', 'ent-2', 'ent-3'],
      true,
      'Combined',
      expect.any(String),
    );
  });

  // #10635: the assistant said "Combining 2 meshes" whatever the engine then did.
  const tools = [
    ['csg_union', 'csgUnion', { entityIdA: 'a', entityIdB: 'b' }],
    ['csg_subtract', 'csgSubtract', { entityIdA: 'a', entityIdB: 'b' }],
    ['csg_intersect', 'csgIntersect', { entityIdA: 'a', entityIdB: 'b' }],
    ['combine_meshes', 'combineMeshes', { entityIds: ['a', 'b'] }],
  ] as const;

  it.each(tools)('%s gives the reason when the engine refuses', async (tool, action, args) => {
    const refuse = vi.fn((...sent: unknown[]) => {
      answerMeshOperation(sent.at(-1) as string, { status: 'refused', reason: '"Lamp" has no shape of its own.' });
      return { success: true };
    });
    const { result } = await invokeHandler(physicsJointHandlers, tool, args, { [action]: refuse });
    expect(result).toEqual({ success: false, error: expect.stringContaining('did nothing. "Lamp" has no shape of its own.') });
  });

  it.each(tools)('%s says that the engine did not take the command', async (tool, action, args) => {
    const { result } = await invokeHandler(physicsJointHandlers, tool, args, { [action]: vi.fn(() => ({ success: false })) });
    expect(result).toEqual({ success: false, error: expect.stringContaining('did not accept') });
    const told = await invokeHandler(physicsJointHandlers, tool, args, { [action]: vi.fn(() => ({ success: false, error: 'Stop the game first.' })) });
    expect(told.result).toEqual({ success: false, error: expect.stringContaining('did nothing. Stop the game first.') });
  });

  it('names what was left out', async () => {
    const combineMeshes = vi.fn((...sent: unknown[]) => {
      answerMeshOperation(sent.at(-1) as string, { status: 'done', name: 'T'.repeat(500), entityId: 't', leftOut: 'Lamp, Robot', gone: 1 });
      return { success: true };
    });
    const { result } = await invokeHandler(physicsJointHandlers, 'combine_meshes', { entityIds: ['a', 'b', 'c', 'd'] }, { combineMeshes });
    expect(result).toEqual({
      success: true,
      result: {
        entityId: 't',
        message: `Combine made "${'T'.repeat(60)}…". Left out, because they have no shape of their own: Lamp, Robot. They are still in the scene. 1 of the ids name no object in the scene.`,
      },
    });
  });

  it('does not claim a result that the engine has not confirmed', async () => {
    vi.useFakeTimers();
    try {
      const pending = invokeHandler(physicsJointHandlers, 'combine_meshes', { entityIds: ['a', 'b'] }, { combineMeshes: vi.fn(() => ({ success: true })) });
      await vi.advanceTimersByTimeAsync(MESH_OPERATION_TIMEOUT_MS);
      expect((await pending).result).toMatchObject({ result: { message: expect.stringContaining('not confirmed') } });
    } finally {
      vi.useRealTimers();
    }
  });
});
