/**
 * Physics, joint, CSG, terrain, and procedural mesh handlers for MCP commands.
 */

import { z } from 'zod';
import { askAbout, changeObject, changeResult } from './objectTools';
import { ownEntry, zEntityId, zF32, zVec3, zVec2, parseArgs } from './types';
import type { ExecutionResult, ToolHandler } from './types';
import { askEngine } from '@/lib/engine/engineAnswers';
import { runMeshOperation, type MeshOperationSent } from '@/lib/engine/meshOperations';
import { readObject } from '@/lib/engine/objectState';
import { boundDisplayName } from '@/lib/text/boundDisplayName';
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

const zLatheProfile = z.array(zVec2).min(2);

/** Send a merge or a cut and tell the assistant what the engine did, or why it did nothing. */
async function meshOperation(label: string, send: (requestId: string) => MeshOperationSent): Promise<ExecutionResult> {
  const answer = await runMeshOperation(send);
  switch (answer.status) {
    case 'done': {
      const { name, entityId, leftOut, gone } = answer;
      const rest = leftOut ? ` Left out, because they have no shape of their own: ${leftOut}. They are still in the scene.` : '';
      const unknown = gone > 0 ? ` ${gone} of the ids name no object in the scene.` : '';
      return { success: true, result: { message: `${label} made "${boundDisplayName(name)}".${rest}${unknown}`, entityId } };
    }
    case 'refused':
      return { success: false, error: `${label} did nothing. ${answer.reason}` };
    case 'not-sent':
      return { success: false, error: `${label} did nothing. ${answer.reason ?? 'The engine did not accept the command.'}` };
    case 'unanswered':
      return { success: true, result: { message: `${label} was sent, but the engine has not confirmed it yet. Check the scene before you go on.` } };
  }
}

// ===== Handlers =====

export const physicsJointHandlers: Record<string, ToolHandler> = {
  update_physics: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        bodyType: z.enum(['dynamic', 'fixed', 'kinematic_position', 'kinematic_velocity']).optional(),
        colliderShape: z.enum(['cuboid', 'ball', 'cylinder', 'capsule', 'auto']).optional(),
        restitution: zF32.optional(),
        friction: zF32.optional(),
        density: zF32.optional(),
        gravityScale: zF32.optional(),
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
    //
    // The engine drops the patch without a word when the object has no physics, also when
    // `toggle_physics` was sent in the same frame. So ask first: the answer comes after
    // everything that was sent before. No answer, as in a hidden tab, is no refusal.
    const object = await readObject(ctx.dispatchCommand, entityId);
    if (object?.found && object.physics === null) {
      return { success: false, error: `${object.name ?? entityId} has no physics, so nothing changed. Turn it on with toggle_physics first.` };
    }
    return changeResult(await changeObject(ctx, 'update_physics', entityId, buildPhysicsPatch(entityId, physInput)));
  },

  toggle_physics: async (args, ctx) => {
    const p = parseArgs(
      z.object({ entityId: zEntityId, enabled: z.boolean() }),
      args,
    );
    if (p.error) return p.error;
    ctx.store.togglePhysics(p.data.entityId, p.data.enabled);
    return { success: true, result: {
      message: p.data.enabled
        ? 'Physics enabled. Turned on for the first time, a Plane or a wide flat box stays in place as ground, and anything else falls. update_physics with bodyType changes that.'
        : 'Physics disabled',
    } };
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
        limits: z.object({ min: zF32, max: zF32 }).nullable().optional(),
        motor: z.object({ targetVelocity: zF32, maxForce: zF32 }).nullable().optional(),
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
        limits: z.object({ min: zF32, max: zF32 }).nullable().optional(),
        motor: z.object({ targetVelocity: zF32, maxForce: zF32 }).nullable().optional(),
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
    const { entityIdA, entityIdB, deleteSources = true, name } = p.data;
    return meshOperation('Union', (requestId) => ctx.store.csgUnion(entityIdA, entityIdB, deleteSources, name, requestId));
  },

  csg_subtract: async (args, ctx) => {
    const p = parseArgs(zCsgPair, args);
    if (p.error) return p.error;
    const { entityIdA, entityIdB, deleteSources = true, name } = p.data;
    return meshOperation('Subtract', (requestId) => ctx.store.csgSubtract(entityIdA, entityIdB, deleteSources, name, requestId));
  },

  csg_intersect: async (args, ctx) => {
    const p = parseArgs(zCsgPair, args);
    if (p.error) return p.error;
    const { entityIdA, entityIdB, deleteSources = true, name } = p.data;
    return meshOperation('Intersect', (requestId) => ctx.store.csgIntersect(entityIdA, entityIdB, deleteSources, name, requestId));
  },

  spawn_terrain: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        name: z.string().min(1).optional(),
        position: zVec3.optional(),
        noiseType: zNoiseType.optional(),
        octaves: z.number().int().positive().optional(),
        frequency: zF32.optional(),
        amplitude: zF32.optional(),
        heightScale: zF32.optional(),
        seed: z.number().int().optional(),
        resolution: z.number().int().positive().optional(),
        size: zF32.pipe(z.number().positive()).optional(),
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
        frequency: zF32.optional(),
        amplitude: zF32.optional(),
        heightScale: zF32.optional(),
        seed: z.number().int().optional(),
        resolution: z.number().int().positive().optional(),
        size: zF32.pipe(z.number().positive()).optional(),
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
        radius: zF32,
        strength: zF32,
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
        radius: zF32.pipe(z.number().positive()).optional(),
        length: zF32.pipe(z.number().positive()).optional(),
        segments: z.number().int().positive().optional(),
        innerRadius: zF32.pipe(z.number().positive()).optional(),
        starPoints: z.number().int().min(3).optional(),
        size: zF32.pipe(z.number().positive()).optional(),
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
        spacingX: zF32.optional(),
        spacingY: zF32.optional(),
        spacingZ: zF32.optional(),
        circleCount: z.number().int().positive().optional(),
        circleRadius: zF32.pipe(z.number().positive()).optional(),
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

    const { entityIds, deleteSources, name } = p.data;
    return meshOperation('Combine', (requestId) => ctx.store.combineMeshes(entityIds, deleteSources, name, requestId));
  },


  raycast_query: async (args, ctx) => {
    const p = parseArgs(z.object({ origin: zVec3, direction: zVec3, maxDistance: z.number().positive().optional() }), args);
    if (p.error) return p.error;
    // Colliders exist only while the game runs, so every ray in the editor would miss.
    if (ctx.store.engineMode === 'edit') {
      return { success: false, error: 'Objects can only be hit by a ray while the game is playing. Start Play first.' };
    }
    const { origin, direction, maxDistance = 100 } = p.data;
    // The engine measures in lengths of the direction.
    const length = Math.hypot(...direction);
    if (length === 0) return { success: false, error: 'The direction has no length, so the ray goes nowhere.' };
    const requestId = `ray-${crypto.randomUUID()}`;
    const answer = await askEngine(
      () => {
        const sent = ctx.dispatchCommand('raycast_query', { origin, direction: direction.map((d) => d / length), maxDistance, requestId });
        return sent?.success !== false;
      },
      (type, payload) => {
        if (type !== 'RAYCAST_RESULT') return undefined;
        const ray = payload as { requestId: string; hitEntity: string | null; point: [number, number, number]; distance: number };
        return ray.requestId === requestId ? ray : undefined;
      },
      'stop',
    );
    if (!answer) return { success: false, error: 'The engine did not answer the raycast. It only works while the editor tab is visible.' };
    const { hitEntity: entityId, point, distance } = answer;
    return { success: true, result: entityId === null ? { hit: false } : { hit: true, entityId, point, distance } };
  },
};
