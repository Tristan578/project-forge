/**
 * Entity query and runtime mode handlers — scene graph queries, selection queries,
 * camera state, and play/pause/stop/resume commands.
 *
 * Transform mutation handlers (despawn, delete, duplicate, update_transform, etc.)
 * are in transformHandlers.ts to avoid double-registration.
 */

import { ownEntry, type ToolHandler, type ExecutionResult } from './types';
import { validateWinnability, formatWinnabilityMessage } from '@/lib/playMode/winnabilityValidator';

export const entityHandlers: Record<string, ToolHandler> = {
  get_scene_graph: async (_args, ctx): Promise<ExecutionResult> => {
    const { sceneGraph } = ctx.store;
    const summary = Object.values(sceneGraph.nodes).map((n) => ({
      id: n.entityId,
      name: n.name,
      parent: n.parentId,
      children: n.children,
      visible: n.visible,
    }));
    return { success: true, result: { entities: summary, count: summary.length } };
  },

  get_entity_details: async (args, ctx): Promise<ExecutionResult> => {
    const entityId = args['entityId'];
    if (typeof entityId !== 'string' || !entityId) {
      return { success: false, error: 'Missing required parameter: entityId' };
    }
    const node = ownEntry(ctx.store.sceneGraph.nodes, entityId);
    if (!node) return { success: false, error: `Entity not found: ${entityId}` };
    return {
      success: true,
      result: {
        name: node.name,
        components: node.components,
        visible: node.visible,
        children: node.children,
      },
    };
  },

  get_selection: async (_args, ctx): Promise<ExecutionResult> => {
    return {
      success: true,
      result: { selectedIds: [...ctx.store.selectedIds], primaryId: ctx.store.primaryId },
    };
  },

  get_camera_state: async (_args, ctx): Promise<ExecutionResult> => {
    return { success: true, result: { preset: ctx.store.currentCameraPreset } };
  },

  play: async (_args, ctx): Promise<ExecutionResult> => {
    if (ctx.store.engineMode !== 'edit') return { success: false, error: 'Already in play mode' };
    // Play always starts, as with the button (#10668). A game that cannot be won says so in
    // the result, so that the assistant can offer to change that. Checked before `play()`,
    // because a running game removes what is collected.
    const report = validateWinnability(
      ctx.store.sceneGraph,
      ctx.store.allGameComponents,
      ctx.store.sceneGraph.completionMode,
    );
    if (ctx.store.play() === false) return { success: false, error: 'The game engine is still loading. Try again in a moment.' };
    return {
      success: true,
      result: {
        message: ['Entered play mode', formatWinnabilityMessage(report)].filter(Boolean).join('. '),
        winnable: report.winnable,
      },
    };
  },

  stop: async (_args, ctx): Promise<ExecutionResult> => {
    if (ctx.store.engineMode === 'edit') return { success: false, error: 'Already in edit mode' };
    ctx.store.stop();
    return { success: true, result: { message: 'Stopped play mode' } };
  },

  pause: async (_args, ctx): Promise<ExecutionResult> => {
    if (ctx.store.engineMode !== 'play') return { success: false, error: 'Not in play mode' };
    ctx.store.pause();
    return { success: true, result: { message: 'Paused' } };
  },

  resume: async (_args, ctx): Promise<ExecutionResult> => {
    if (ctx.store.engineMode !== 'paused') return { success: false, error: 'Not paused' };
    ctx.store.resume();
    return { success: true, result: { message: 'Resumed' } };
  },

  get_mode: async (_args, ctx): Promise<ExecutionResult> => {
    return { success: true, result: { mode: ctx.store.engineMode } };
  },
};
