/**
 * Transform, selection, and scene manipulation handlers.
 */

import { z } from 'zod';
import { askToMove } from '@/lib/engine/reparentResults';
import type { ToolHandler } from './types';
import { ownEntry, toRadians, zEntityId, zVec3, zSelectionMode, zGizmoMode, zCameraPreset, parseArgs } from './types';
import { parseHandlerArgs } from '@/lib/validation/parseArgs';
import { entityId, enumValue, boundedString, vec3 } from '@/lib/validation/validators';
import { omitUndefinedValues } from '@/lib/utils/omitUndefined';
import { SPAWNABLE_ENTITY_TYPES } from '@/stores/slices/sceneGraphSlice';

// The accepted entity types for `spawn_entity` are derived from the single source of
// truth — SPAWNABLE_ENTITY_TYPES — so this tool's schema can never drift from what the
// engine's `apply_spawn_requests` actually spawns. JS-only union members like
// icosphere/empty/gltf_model are created through other pipelines and hit a `continue`
// arm in the engine, so accepting them here would report a phantom success for an
// entity that was never created (#8748).
const SPAWNABLE_TYPES = [...SPAWNABLE_ENTITY_TYPES];

export const transformHandlers: Record<string, ToolHandler> = {
  // Uses shared validation framework (parseHandlerArgs) instead of Zod
  spawn_entity: async (args, { store }) => {
    const p = parseHandlerArgs(args, {
      entityType: { validate: enumValue(SPAWNABLE_TYPES) },
      name: { validate: boundedString(1, 128), optional: true },
      // `position` has been in the manifest — and honored by the engine — since
      // spawn_entity existed, but the handler used to parse only entityType/name.
      // "Spawn a cube at 5, 0, 3" therefore reported success and put the cube at
      // the origin, with nothing to indicate the coordinates were discarded
      // (PF-1112). A malformed position is REJECTED rather than dropped: dropping
      // it reproduces the same lie in a narrower case.
      position: { validate: vec3(), optional: true },
    });
    if (p.error) return p.error;
    // The view of a 2D project draws no 3D shapes, so the object would never be seen.
    if (store.projectType === '2d' && !p.data.entityType.endsWith('_light')) {
      return {
        success: false,
        error: `This is a 2D project, whose view does not draw a ${p.data.entityType}. Use create_sprite instead.`,
      };
    }
    const newId = store.spawnEntity(p.data.entityType, p.data.name, p.data.position);
    if (!newId) {
      // The schema already rejects non-spawnable types, so a falsy id here means the
      // engine has not finished loading (no dispatcher yet). Surface a real failure
      // rather than a phantom success with an undefined entityId that follow-up
      // commands would target in vain (#8748).
      return { success: false, error: `Cannot spawn '${p.data.entityType}': the engine is not ready yet` };
    }
    return { success: true, result: { message: `Spawned ${p.data.entityType}`, entityId: newId } };
  },

  // One name for each of the two delete tools, the documented one. The approval
  // card names what is deleted from that parameter, so a second accepted spelling
  // could delete objects that the card did not show.
  despawn_entity: async (args, { store }) => {
    const p = parseArgs(z.object({ entityId: zEntityId }), args);
    if (p.error) return p.error;
    store.setSelection([p.data.entityId], p.data.entityId, null);
    store.deleteSelectedEntities();
    return { success: true, result: { deleted: 1 } };
  },

  delete_entities: async (args, { store }) => {
    const p = parseArgs(z.object({ entityIds: z.array(zEntityId) }), args);
    if (p.error) return p.error;
    const ids = p.data.entityIds;
    if (ids.length > 0) {
      store.setSelection(ids, ids[0], null);
      store.deleteSelectedEntities();
    }
    return { success: true, result: { deleted: ids.length } };
  },

  duplicate_entity: async (args, { store }) => {
    const p = parseArgs(z.object({ entityId: zEntityId }), args);
    if (p.error) return p.error;
    store.selectEntity(p.data.entityId, 'replace');
    store.duplicateSelectedEntity();
    return { success: true, result: { message: `Duplicated entity` } };
  },

  // The shapes and units of the manifest: `[x, y, z]`, and degrees. This handler used to ask
  // for `{ x, y, z }`, so every documented call was refused, and handed the angles on as
  // the radians that the store and the engine use.
  update_transform: async (args, { store }) => {
    const p = parseArgs(z.object({ entityId: zEntityId, position: zVec3.optional(), rotation: zVec3.optional(), scale: zVec3.optional() }), args);
    if (p.error) return p.error;
    const { entityId, position, rotation, scale } = p.data;
    if (position) store.updateTransform(entityId, 'position', position);
    if (rotation) {
      store.updateTransform(entityId, 'rotation', toRadians(rotation));
    }
    if (scale) store.updateTransform(entityId, 'scale', scale);
    return { success: true };
  },

  // Uses shared validation framework (parseHandlerArgs) instead of Zod
  rename_entity: async (args, { store }) => {
    const p = parseHandlerArgs(args, {
      entityId: { validate: entityId() },
      name: { validate: boundedString(1, 128) },
    });
    if (p.error) return p.error;
    store.renameEntity(p.data.entityId, p.data.name);
    return { success: true };
  },

  reparent_entity: async (args, { store }) => {
    const p = parseArgs(z.object({ entityId: zEntityId, newParentId: z.string().nullable(), insertIndex: z.number().int().nonnegative().optional() }), args);
    if (p.error) return p.error;
    const { entityId, newParentId } = p.data;
    if (store.engineMode !== 'edit') {
      store.reparentEntity(entityId, newParentId, p.data.insertIndex);
      return { success: true, result: { message: `The game is running. ${entityId} moves when it stops.` } };
    }
    // The engine checks the move in its next frame, so the call itself says nothing.
    const outcome = await askToMove((requestId) => store.reparentEntity(entityId, newParentId, p.data.insertIndex, requestId));
    if (outcome.state === 'moved') return { success: true, result: { message: `Moved ${entityId}` } };
    if (outcome.state === 'refused') return { success: false, error: `${entityId} was not moved. ${outcome.reason}.` };
    return {
      success: true,
      result: { message: `The engine took the move of ${entityId} and has not confirmed it yet. It pauses while the tab is hidden. Check get_scene_graph before you send it again.` },
    };
  },

  set_visibility: async (args, { store }) => {
    const p = parseArgs(z.object({ entityId: zEntityId, visible: z.boolean() }), args);
    if (p.error) return p.error;
    const { entityId, visible } = p.data;
    // Idempotent set — only toggle if current state differs from requested
    const node = store.sceneGraph?.nodes ? ownEntry(store.sceneGraph.nodes, entityId) : undefined;
    const currentVisible = node?.visible ?? true;
    if (currentVisible !== visible) {
      store.toggleVisibility(entityId);
    }
    return { success: true, result: { message: `Set visibility for ${entityId} to ${visible}` } };
  },

  select_entity: async (args, { store }) => {
    const p = parseArgs(z.object({ entityId: zEntityId, mode: zSelectionMode.optional() }), args);
    if (p.error) return p.error;
    store.selectEntity(p.data.entityId, p.data.mode ?? 'replace');
    return { success: true };
  },

  select_entities: async (args, ctx) => {
    const { store } = ctx;
    const p = parseArgs(z.object({ entityIds: z.array(zEntityId).min(1), mode: z.enum(['replace', 'add']).optional() }), args);
    if (p.error) return p.error;
    const { entityIds, mode } = p.data;
    // Adding keeps the primary object, so the inspector stays where it was.
    const kept = mode === 'add' ? [...store.selectedIds] : [];
    const primary = kept.length > 0 && store.primaryId ? store.primaryId : entityIds[0];
    store.setSelection([...new Set([...kept, ...entityIds])], primary, null);
    // The store action tells nobody; without this the viewport shows the old selection.
    ctx.dispatchCommand('select_entities', { entityIds, mode: mode ?? 'replace' });
    return { success: true };
  },

  clear_selection: async (_args, { store }) => {
    store.clearSelection();
    return { success: true };
  },

  set_gizmo_mode: async (args, { store }) => {
    const p = parseArgs(z.object({ mode: zGizmoMode }), args);
    if (p.error) return p.error;
    store.setGizmoMode(p.data.mode);
    return { success: true };
  },

  set_coordinate_mode: async (args, { store }) => {
    const p = parseArgs(z.object({ mode: z.enum(['local', 'world']) }), args);
    if (p.error) return p.error;
    if (store.coordinateMode !== p.data.mode) store.toggleCoordinateMode();
    return { success: true };
  },

  toggle_grid: async (_args, { store }) => {
    store.toggleGrid();
    return { success: true };
  },

  set_snap_settings: async (args, { store }) => {
    const p = parseArgs(z.object({
      translationSnap: z.number().optional(),
      rotationSnapDegrees: z.number().optional(),
      scaleSnap: z.number().optional(),
      gridVisible: z.boolean().optional(),
      gridSize: z.number().optional(),
      gridExtent: z.number().int().nonnegative().optional(),
    }), args);
    if (p.error) return p.error;
    store.setSnapSettings(omitUndefinedValues(p.data));
    return { success: true };
  },

  set_camera_preset: async (args, { store }) => {
    const p = parseArgs(z.object({ preset: zCameraPreset }), args);
    if (p.error) return p.error;
    store.setCameraPreset(p.data.preset);
    return { success: true };
  },

  focus_camera: async (args, { store }) => {
    const p = parseArgs(z.object({ entityId: zEntityId }), args);
    if (p.error) return p.error;
    store.selectEntity(p.data.entityId, 'replace');
    return { success: true, result: { message: 'Entity selected. User can press F to focus camera.' } };
  },

  undo: async (args, { store }) => {
    const p = parseArgs(z.object({ scope: z.enum(['engine', 'completion_mode']).optional() }), args);
    if (p.error) return p.error;
    if (p.data.scope === 'completion_mode') {
      if (!store.undoCompletionMode()) return { success: false, error: 'No completion-mode change to undo.' };
      return { success: true, result: { scope: 'completion_mode' } };
    }
    store.undo();
    return { success: true };
  },

  redo: async (args, { store }) => {
    const p = parseArgs(z.object({ scope: z.enum(['engine', 'completion_mode']).optional() }), args);
    if (p.error) return p.error;
    if (p.data.scope === 'completion_mode') {
      if (!store.redoCompletionMode()) return { success: false, error: 'No completion-mode change to redo.' };
      return { success: true, result: { scope: 'completion_mode' } };
    }
    store.redo();
    return { success: true };
  },
};
