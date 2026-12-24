/**
 * Physics, joint, CSG, terrain, and procedural mesh handlers for MCP commands.
 */

import { z } from 'zod';
import { askAbout } from './objectTools';
import { ownEntry, zEntityId, zVec3, zVec2, parseArgs } from './types';
import type { ToolHandler } from './types';
import { buildPhysicsPatch } from '@/lib/physics/updatePhysicsPayload';
import type { JointData } from '@/stores/editorStore';

// ===== Shared Schemas =====

const zJointType = z.enum(['fixed', 'revolute', 'spherical', 'prismatic', 'rope', 'spring']);

const zNoiseType = z.enum(['perlin', 'simplex', 'value']);

const zExtrudeShape = z.enum(['circle', 'square', 'hexagon', 'star']);

const zArrayPattern = z.enum(['grid', 'circle']);

const zCsgPair = z.object({
  entityIdA: zEntityId,
  entityIdB: zEntityId,
  deleteSources: z.boolean().optional(),
  name: z.string().min(1).optional(),
});

/** What the engine reads for all three CSG commands; it names an unnamed result itself. */
function csgPayload({ entityIdA, entityIdB, deleteSources, name }: z.infer<typeof zCsgPair>) {
  return { entityIdA, entityIdB, deleteSources: deleteSources ?? true, ...(name !== undefined && { name }) };
}

const zLatheProfile = z.array(zVec2).min(2);

// ===== Handlers =====

export const physicsJointHandlers: Record<string, ToolHandler> = {
  update_physics: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        bodyType: z.enum(['dynamic', 'fixed', 'kinematic_position', 'kinematic_velocity']).optional(),
        colliderShape: z.enum(['cuboid', 'ball', 'cylinder', 'capsule', 'auto']).optional(),
        restitution: z.number().finite().optional(),
        friction: z.number().finite().optional(),
        density: z.number().finite().optional(),
        gravityScale: z.number().finite().optional(),
        lockTranslationX: z.boolean().optional(),
        lockTranslationY: z.boolean().optional(),
        lockTranslationZ: z.boolean().optional(),
        lockRotationX: z.boolean().optional(),
        lockRotationY: z.boolean().optional(),
        lockRotationZ: z.boolean().optional(),
        isSensor: z.boolean().optional(),
      }),
      args,
    );
    if (p.error) return p.error;

    const { entityId, ...physInput } = p.data;

    // Dispatch the validated PARTIAL straight through. The engine deserializes
    // `update_physics` into `PhysicsPatch` (every field `Option`), so the ten
    // fields this tool call did not name keep their live engine-side values.
    //
    // The previous code reconstructed a full 13-field `PhysicsData` from
    // `ctx.store.primaryPhysics`, which is a CROSS-ENTITY leak: `primaryPhysics`
    // holds the SELECTED entity's config, not `entityId`'s. "Make the ground
    // bouncier" while a dynamic sensor cube was selected copied that cube's
    // `bodyType: 'dynamic'` and `isSensor: true` onto the ground platform and the
    // player fell through the level. With no selection it was just as wrong,
    // stamping invented defaults over whatever the entity actually had.
    //
    // Going through `ctx.store.updatePhysics` is also what wrote the global
    // `primaryPhysics` for an arbitrary entity, desyncing the inspector from the
    // real selection. Nothing needs writing here: the engine echoes
    // `PHYSICS_CHANGED` for the selected entity and `physicsEvents.ts` feeds
    // `setPrimaryPhysics` from that.
    ctx.dispatchCommand('update_physics', buildPhysicsPatch(entityId, physInput));
    return { success: true };
  },

  toggle_physics: async (args, ctx) => {
    const p = parseArgs(
      z.object({ entityId: zEntityId, enabled: z.boolean() }),
      args,
    );
    if (p.error) return p.error;
    ctx.store.togglePhysics(p.data.entityId, p.data.enabled);
    return { success: true, result: { message: `Physics ${p.data.enabled ? 'enabled' : 'disabled'}` } };
  },

  toggle_debug_physics: async (_args, ctx) => {
    ctx.store.toggleDebugPhysics();
    return { success: true, result: { message: 'Toggled debug physics' } };
  },

  get_physics: async (args, ctx) => {
    const p = parseArgs(z.object({ entityId: zEntityId.optional() }), args);
    if (p.error) return p.error;
    const { object, error } = await askAbout(ctx, p.data.entityId);
    if (error) return error;
    return {
      success: true,
      result: {
        physics: object.physics,
        enabled: object.physicsEnabled,
      },
    };
  },

  apply_force: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        force: zVec3.optional(),
        impulse: zVec3.optional(),
        torque: zVec3.optional(),
      }),
      args,
    );
    if (p.error) return p.error;
    const { entityId, force, impulse, torque } = p.data;
    if (!force && !impulse && !torque) {
      return { success: false, error: 'Nothing to apply: give a force, an impulse or a torque.' };
    }
    // The engine drops forces outside Play, so a success here would be untrue.
    if (ctx.store.engineMode !== 'play') {
      return { success: false, error: 'Forces only act while the game is playing. Start Play first, or apply the force from a script.' };
    }
    const { object, error } = await askAbout(ctx, entityId);
    if (error) return error;
    if (!object.physicsEnabled) return { success: false, error: `${object.name ?? entityId} has no physics, so a force does nothing to it.` };
    if (force || torque) {
      ctx.dispatchCommand('apply_force', { entityId, ...(force && { force }), ...(torque && { torque }) });
    }
    if (impulse) ctx.dispatchCommand('apply_force', { entityId, force: impulse, isImpulse: true });
    const lasts = force || torque ? ' A force or torque goes on until Play stops; use an impulse for a single push.' : '';
    return { success: true, result: { message: `Applied to ${entityId}.${lasts}` } };
  },

  create_joint: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        jointType: zJointType.optional(),
        connectedEntityId: z.string().optional(),
        anchorSelf: zVec3.optional(),
        anchorOther: zVec3.optional(),
        axis: zVec3.optional(),
        limits: z.object({ min: z.number().finite(), max: z.number().finite() }).nullable().optional(),
        motor: z.object({ targetVelocity: z.number().finite(), maxForce: z.number().finite() }).nullable().optional(),
      }),
      args,
    );
    if (p.error) return p.error;

    const { entityId, jointType, connectedEntityId, anchorSelf, anchorOther, axis, limits, motor } = p.data;
    const jointData: JointData = {
      jointType: jointType ?? 'revolute',
      connectedEntityId: connectedEntityId ?? '',
      anchorSelf: anchorSelf ?? [0, 0, 0],
      anchorOther: anchorOther ?? [0, 0, 0],
      axis: axis ?? [0, 1, 0],
      limits: limits ?? null,
      motor: motor ?? null,
    };
    ctx.store.createJoint(entityId, jointData);
    return { success: true, result: { message: `Created ${jointData.jointType} joint on ${entityId}` } };
  },

  update_joint: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        jointType: zJointType.optional(),
        connectedEntityId: z.string().optional(),
        anchorSelf: zVec3.optional(),
        anchorOther: zVec3.optional(),
        axis: zVec3.optional(),
        limits: z.object({ min: z.number().finite(), max: z.number().finite() }).nullable().optional(),
        motor: z.object({ targetVelocity: z.number().finite(), maxForce: z.number().finite() }).nullable().optional(),
      }),
      args,
    );
    if (p.error) return p.error;

    const { entityId, ...rest } = p.data;
    const updates: Partial<JointData> = {};
    if (rest.jointType !== undefined) updates.jointType = rest.jointType;
    if (rest.connectedEntityId !== undefined) updates.connectedEntityId = rest.connectedEntityId;
    if (rest.anchorSelf !== undefined) updates.anchorSelf = rest.anchorSelf;
    if (rest.anchorOther !== undefined) updates.anchorOther = rest.anchorOther;
    if (rest.axis !== undefined) updates.axis = rest.axis;
    if (rest.limits !== undefined) updates.limits = rest.limits;
    if (rest.motor !== undefined) updates.motor = rest.motor;

    ctx.store.updateJoint(entityId, updates);
    return { success: true, result: { message: `Updated joint on ${entityId}` } };
  },

  remove_joint: async (args, ctx) => {
    const p = parseArgs(z.object({ entityId: zEntityId }), args);
    if (p.error) return p.error;
    ctx.store.removeJoint(p.data.entityId);
    return { success: true, result: { message: `Removed joint from ${p.data.entityId}` } };
  },

  get_joint: async (args, ctx) => {
    const p = parseArgs(z.object({ entityId: zEntityId.optional() }), args);
    if (p.error) return p.error;
    const { object, error } = await askAbout(ctx, p.data.entityId);
    if (error) return error;
    return { success: true, result: { joint: object.joint } };
  },

  csg_union: async (args, ctx) => {
    const p = parseArgs(zCsgPair, args);
    if (p.error) return p.error;
    ctx.dispatchCommand('csg_union', csgPayload(p.data));
    return { success: true, result: { message: 'CSG union queued' } };
  },

  csg_subtract: async (args, ctx) => {
    const p = parseArgs(zCsgPair, args);
    if (p.error) return p.error;
    ctx.dispatchCommand('csg_subtract', csgPayload(p.data));
    return { success: true, result: { message: 'CSG subtract queued' } };
  },

  csg_intersect: async (args, ctx) => {
    const p = parseArgs(zCsgPair, args);
    if (p.error) return p.error;
    ctx.dispatchCommand('csg_intersect', csgPayload(p.data));
    return { success: true, result: { message: 'CSG intersect queued' } };
  },

  spawn_terrain: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        name: z.string().min(1).optional(),
        position: zVec3.optional(),
        noiseType: zNoiseType.optional(),
        octaves: z.number().int().positive().optional(),
        frequency: z.number().finite().optional(),
        amplitude: z.number().finite().optional(),
        heightScale: z.number().finite().optional(),
        seed: z.number().int().optional(),
        resolution: z.number().int().positive().optional(),
        size: z.number().finite().positive().optional(),
      }),
      args,
    );
    if (p.error) return p.error;
    const { name, ...terrain } = p.data;
    const entityId = ctx.store.spawnTerrain(terrain, name);
    if (!entityId) {
      // `spawnTerrain` returns undefined only when the engine has not finished
      // loading and nothing was dispatched. Reporting success there tells the
      // model a terrain exists when none does, and it then targets follow-up
      // sculpt/reparent commands at nothing. Same contract as `spawn_entity`
      // in `transformHandlers` (#8748).
      return { success: false, error: 'Cannot spawn terrain: the engine is not ready yet' };
    }
    // `entityId` must be returned, not just used internally: a chat-driven
    // "make a terrain and then sculpt it" sequence has nothing to chain on
    // otherwise, and `update_terrain` / `sculpt_terrain` both require an id.
    return { success: true, result: { message: 'Terrain spawned', entityId } };
  },

  update_terrain: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        noiseType: zNoiseType.optional(),
        octaves: z.number().int().positive().optional(),
        frequency: z.number().finite().optional(),
        amplitude: z.number().finite().optional(),
        heightScale: z.number().finite().optional(),
        seed: z.number().int().optional(),
        resolution: z.number().int().positive().optional(),
        size: z.number().finite().positive().optional(),
      }),
      args,
    );
    if (p.error) return p.error;

    const { entityId, ...fields } = p.data;
    const terrainData = ownEntry(ctx.store.terrainData, entityId);
    if (!terrainData) return { success: false, error: 'Entity is not a terrain' };

    const updated = {
      noiseType: fields.noiseType ?? terrainData.noiseType,
      octaves: fields.octaves ?? terrainData.octaves,
      frequency: fields.frequency ?? terrainData.frequency,
      amplitude: fields.amplitude ?? terrainData.amplitude,
      heightScale: fields.heightScale ?? terrainData.heightScale,
      seed: fields.seed ?? terrainData.seed,
      resolution: fields.resolution ?? terrainData.resolution,
      size: fields.size ?? terrainData.size,
    };

    ctx.store.updateTerrain(entityId, updated);
    return { success: true, result: { message: 'Terrain updated' } };
  },

  sculpt_terrain: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        position: zVec2,
        radius: z.number().finite(),
        strength: z.number().finite(),
      }),
      args,
    );
    if (p.error) return p.error;
    ctx.store.sculptTerrain(p.data.entityId, p.data.position, p.data.radius, p.data.strength);
    return { success: true, result: { message: 'Terrain sculpted' } };
  },

  get_terrain: async (args, ctx) => {
    const p = parseArgs(z.object({ entityId: zEntityId }), args);
    if (p.error) return p.error;
    const terrainData = ownEntry(ctx.store.terrainData, p.data.entityId);
    if (!terrainData) return { success: false, error: 'Entity is not a terrain' };
    return { success: true, result: { terrainData } };
  },

  extrude_shape: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        shape: zExtrudeShape,
        radius: z.number().finite().positive().optional(),
        length: z.number().finite().positive().optional(),
        segments: z.number().int().positive().optional(),
        innerRadius: z.number().finite().positive().optional(),
        starPoints: z.number().int().min(3).optional(),
        size: z.number().finite().positive().optional(),
        name: z.string().optional(),
        position: zVec3.optional(),
      }),
      args,
    );
    if (p.error) return p.error;

    const { shape, ...opts } = p.data;
    ctx.store.extrudeShape(shape, opts);
    return { success: true, result: { message: `Extruding ${shape} shape` } };
  },

  lathe_shape: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        profile: zLatheProfile,
        segments: z.number().int().positive().optional(),
        name: z.string().optional(),
        position: zVec3.optional(),
      }),
      args,
    );
    if (p.error) return p.error;

    const { profile, ...opts } = p.data;
    ctx.store.latheShape(profile, opts);
    return { success: true, result: { message: 'Lathing profile' } };
  },

  array_entity: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        pattern: zArrayPattern,
        countX: z.number().int().positive().optional(),
        countY: z.number().int().positive().optional(),
        countZ: z.number().int().positive().optional(),
        spacingX: z.number().finite().optional(),
        spacingY: z.number().finite().optional(),
        spacingZ: z.number().finite().optional(),
        circleCount: z.number().int().positive().optional(),
        circleRadius: z.number().finite().positive().optional(),
      }),
      args,
    );
    if (p.error) return p.error;

    const { entityId, pattern, ...opts } = p.data;
    ctx.store.arrayEntity(entityId, { pattern, ...opts });
    return { success: true, result: { message: `Creating ${pattern} array` } };
  },

  combine_meshes: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        entityIds: z.array(zEntityId).min(2),
        deleteSources: z.boolean().optional(),
        name: z.string().optional(),
      }),
      args,
    );
    if (p.error) return p.error;

    ctx.store.combineMeshes(p.data.entityIds, p.data.deleteSources, p.data.name);
    return { success: true, result: { message: `Combining ${p.data.entityIds.length} meshes` } };
  },


  raycast_query: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        origin: zVec3,
        direction: zVec3,
        maxDistance: z.number().optional(),
        requestId: z.string().optional(),
      }),
      args,
    );
    if (p.error) return p.error;
    ctx.dispatchCommand('raycast_query', {
      origin: p.data.origin,
      direction: p.data.direction,
      maxDistance: p.data.maxDistance ?? 100,
      requestId: p.data.requestId,
    });
    return { success: true, result: { message: 'Raycast dispatched. Results arrive asynchronously via RAYCAST_RESULT event.' } };
  },
};
