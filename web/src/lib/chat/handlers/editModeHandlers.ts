/**
 * MCP handlers for edit mode (polygon modeling).
 */

import { z } from 'zod';
import type { ExecutionResult, ToolCallContext, ToolHandler } from './types';
import { zEntityId, zVec3, parseArgs } from './types';
import { askEngine, engineCaughtUp } from '@/lib/engine/engineAnswers';
import { useEditorStore } from '@/stores/editorStore';
import { elementsFor } from '@/stores/slices/editModeSlice';

const NOT_EDITING = 'No object is being edited, so nothing changed. Call enter_edit_mode with its entityId first.';
const NO_ANSWER = 'The engine did not answer, so it is not known whether anything was selected.';

/** A detailed mesh has more elements than the assistant can read. The counts are always complete. */
const MAX_LISTED = 200;

/**
 * Change the mesh that is being edited. The answer is the engine's: it refuses an operation
 * that it does not have, and it is not asked at all when no object is being edited (#10707).
 */
function changeMesh(
  ctx: ToolCallContext,
  change: () => ReturnType<ToolCallContext['store']['performMeshOperation']>,
  done: string,
): ExecutionResult {
  if (!ctx.store.editModeEntityId) {
    return { success: false, error: NOT_EDITING };
  }
  const response = change();
  if (response && !response.success) return { success: false, error: response.error ?? 'The engine refused the change.' };
  return { success: true, result: done };
}

export const editModeHandlers: Record<string, ToolHandler> = {
  enter_edit_mode: async (args, ctx) => {
    const p = parseArgs(z.object({ entityId: zEntityId }), args);
    if (p.error) return p.error;
    ctx.store.enterEditMode(p.data.entityId);
    return { success: true, result: `Entered edit mode for entity ${p.data.entityId}` };
  },

  exit_edit_mode: async (_args, ctx) => {
    ctx.store.exitEditMode();
    return { success: true, result: 'Exited edit mode' };
  },

  set_selection_mode: async (args, ctx) => {
    const p = parseArgs(z.object({ mode: z.enum(['vertex', 'edge', 'face']) }), args);
    if (p.error) return p.error;
    ctx.store.setSelectionMode(p.data.mode);
    return { success: true, result: `Selection mode set to ${p.data.mode}` };
  },

  select_elements: async (args, ctx) => {
    const p = parseArgs(z.object({
      indices: z.array(z.number().int().nonnegative()).optional(),
      which: z.enum(['all', 'none', 'invert']).optional(),
    }), args);
    if (p.error) return p.error;
    if (!ctx.store.editModeEntityId) return { success: false, error: NOT_EDITING };
    // An object that was opened just now is counted in the next frame, or refused.
    if (!(await engineCaughtUp(ctx.dispatchCommand, 'stop'))) return { success: false, error: NO_ANSWER };
    const store = useEditorStore.getState();
    const entityId = store.editModeEntityId;
    if (!entityId) return { success: false, error: NOT_EDITING };

    const indices = p.data.indices ?? (p.data.which && elementsFor(p.data.which, store));
    if (indices) {
      const wanted = JSON.stringify([...new Set(indices)].sort((a, b) => a - b));
      let refusal: string | undefined = NO_ANSWER;
      await askEngine<true>(
        () => {
          const response = store.selectElements(indices);
          if (response && !response.success) refusal = response.error ?? 'The engine refused the change.';
          return !response || response.success;
        },
        (type, payload) => {
          const event = payload as { entityId?: string; message?: string; indices?: number[] } | null;
          if (event?.entityId !== entityId) return undefined;
          if (type === 'edit_mode_refused') refusal = event.message;
          else if (type === 'edit_mode_selection_changed' && JSON.stringify(event.indices) === wanted) refusal = undefined;
          else return undefined;
          return true;
        },
        'stop',
      );
      if (refusal) return { success: false, error: refusal };
    }

    const { selectionMode, selectedIndices, vertexCount, edgeCount, faceCount } = useEditorStore.getState();
    return {
      success: true,
      result: {
        entityId, selectionMode, selectedCount: selectedIndices.length,
        selectedIndices: selectedIndices.slice(0, MAX_LISTED), vertexCount, edgeCount, faceCount,
      },
    };
  },

  mesh_extrude: async (args, ctx) => {
    const p = parseArgs(z.object({
      indices: z.array(z.number().int().nonnegative()).optional(),
      distance: z.number().optional(),
      direction: zVec3.optional(),
    }), args);
    if (p.error) return p.error;
    const indices = p.data.indices ?? [];
    const distance = p.data.distance ?? 1.0;
    const direction = p.data.direction ?? [0, 1, 0];

    return changeMesh(
      ctx,
      () => ctx.store.performMeshOperation('extrude', { indices, distance, direction }),
      `Extruded ${indices.length} elements`,
    );
  },

  mesh_inset: async (args, ctx) => {
    const p = parseArgs(z.object({
      indices: z.array(z.number().int().nonnegative()).optional(),
      amount: z.number().optional(),
    }), args);
    if (p.error) return p.error;
    const indices = p.data.indices ?? [];
    return changeMesh(
      ctx,
      () => ctx.store.performMeshOperation('inset', { indices, amount: p.data.amount ?? 0.1 }),
      `Inset ${indices.length} faces`,
    );
  },

  mesh_bevel: async (args, ctx) => {
    const p = parseArgs(z.object({
      indices: z.array(z.number().int().nonnegative()).optional(),
      width: z.number().optional(),
      segments: z.number().int().positive().optional(),
    }), args);
    if (p.error) return p.error;
    const indices = p.data.indices ?? [];
    return changeMesh(
      ctx,
      () => ctx.store.performMeshOperation('bevel', {
        indices,
        width: p.data.width ?? 0.1,
        segments: p.data.segments ?? 1,
      }),
      'Beveled edges',
    );
  },

  mesh_loop_cut: async (args, ctx) => {
    const p = parseArgs(z.object({
      edgeIndex: z.number().int().nonnegative(),
      cuts: z.number().int().positive().optional(),
    }), args);
    if (p.error) return p.error;
    const cuts = p.data.cuts ?? 1;
    return changeMesh(
      ctx,
      () => ctx.store.performMeshOperation('loop_cut', { edgeIndex: p.data.edgeIndex, cuts }),
      `Added ${cuts} loop cut(s)`,
    );
  },

  mesh_subdivide: async (args, ctx) => {
    const p = parseArgs(z.object({
      indices: z.array(z.number().int().nonnegative()).optional(),
      level: z.number().int().positive().optional(),
    }), args);
    if (p.error) return p.error;
    return changeMesh(
      ctx,
      () => ctx.store.performMeshOperation('subdivide', {
        indices: p.data.indices ?? [],
        level: p.data.level ?? 1,
      }),
      'Subdivided mesh',
    );
  },

  mesh_delete: async (args, ctx) => {
    const p = parseArgs(z.object({
      indices: z.array(z.number().int().nonnegative()).optional(),
      mode: z.string().optional(),
    }), args);
    if (p.error) return p.error;
    const indices = p.data.indices ?? [];
    return changeMesh(
      ctx,
      () => ctx.store.performMeshOperation('delete', {
        indices,
        mode: p.data.mode ?? 'face',
      }),
      `Deleted ${indices.length} elements`,
    );
  },

  recalc_normals: async (args, ctx) => {
    const p = parseArgs(z.object({ smooth: z.boolean().optional() }), args);
    if (p.error) return p.error;
    const smooth = p.data.smooth ?? true;
    return changeMesh(
      ctx,
      () => ctx.store.recalcNormals(smooth),
      `Recalculated normals (${smooth ? 'smooth' : 'flat'})`,
    );
  },
};
