/**
 * UI Builder handlers for MCP commands.
 * Manages UI screens and widgets via useUIBuilderStore.
 */

import { z } from 'zod';
import { omitUndefinedValues } from '@/lib/utils/omitUndefined';
import type { ToolCallContext, ToolHandler } from './types';
import { parseArgs } from './types';
import type { UIScreen, WidgetConstraints } from '@/stores/uiBuilderStore';

const zScreenPreset = z.enum(['blank', 'hud', 'main_menu', 'pause_menu', 'game_over', 'inventory', 'dialog']);
const zWidgetType = z.enum(['text', 'image', 'button', 'progress_bar', 'panel', 'grid', 'scroll_view', 'slider', 'toggle', 'minimap']);

/**
 * Responsive layout constraints (ui.FR-1.OP-01). Mirrors the manual property
 * panel so the in-app AI path writes the SAME validated data contract: pixel
 * offsets from the anchor and non-negative pixel size bounds. A `min > max`
 * pair is accepted, exactly as the manual panel accepts it with a non-blocking
 * warning — the documented "min wins at render" resolution (widgetRenderer's
 * `clampSize`) then resolves it, so a state a human can author by hand is also
 * reachable through AI rather than hard-rejected on one path only.
 */
const zBound = z.number().min(0, 'size bounds must be >= 0 px').nullable().optional();
const zTransition = z.object({
  type: z.enum(['none', 'fade', 'slide_left', 'slide_right', 'slide_up', 'slide_down', 'scale']),
  durationMs: z.number().nonnegative(),
  easing: z.enum(['linear', 'ease_in', 'ease_out', 'ease_in_out']),
});

const zConstraints = z.object({
  offsetX: z.number().optional(),
  offsetY: z.number().optional(),
  minWidth: zBound,
  maxWidth: zBound,
  minHeight: zBound,
  maxHeight: zBound,
});

const EMPTY_CONSTRAINTS: WidgetConstraints = {
  offsetX: 0,
  offsetY: 0,
  minWidth: null,
  maxWidth: null,
  minHeight: null,
  maxHeight: null,
};

/**
 * Merge a partial constraints payload onto the widget's CURRENT constraints
 * (or the empty default when it has none), mirroring the manual property
 * panel's `{ ...existing, [field]: value }` write. Fields the caller omits are
 * PRESERVED rather than reset to 0/null — so an AI nudge that touches only an
 * offset never silently wipes a previously-set min/max touch-target bound. A
 * bound passed as explicit `null` still clears it (parity with a blank field in
 * the manual panel).
 */
function mergeConstraints(
  existing: WidgetConstraints | null | undefined,
  partial: z.infer<typeof zConstraints>
): WidgetConstraints {
  const base = existing ?? EMPTY_CONSTRAINTS;
  return {
    offsetX: partial.offsetX ?? base.offsetX,
    offsetY: partial.offsetY ?? base.offsetY,
    minWidth: partial.minWidth !== undefined ? partial.minWidth : base.minWidth,
    maxWidth: partial.maxWidth !== undefined ? partial.maxWidth : base.maxWidth,
    minHeight: partial.minHeight !== undefined ? partial.minHeight : base.minHeight,
    maxHeight: partial.maxHeight !== undefined ? partial.maxHeight : base.maxHeight,
  };
}

/** The scenes a screen shows in: `"all"`, or names or ids. */
const zShowIn = z.union([z.literal('all'), z.array(z.string().min(1)).min(1)]);

/** The scene ids for `scenes`, or the first one that names no scene. */
function readShowIn(scenes: z.infer<typeof zShowIn>, ctx: ToolCallContext): { sceneIds: string[] | null } | { error: string } {
  if (scenes === 'all') return { sceneIds: null };
  const known = ctx.store.scenes ?? [];
  const ids: string[] = [];
  for (const wanted of scenes) {
    const scene = known.find(({ id }) => id === wanted) ?? known.find(({ name }) => name === wanted);
    if (!scene) {
      return { error: `Scene not found: ${wanted}. The scenes are: ${known.map(({ name }) => name).join(', ') || 'none yet'}. Nothing was changed.` };
    }
    ids.push(scene.id);
  }
  return { sceneIds: [...new Set(ids)] };
}

/** Where a screen shows, for the model. */
const describeShowIn = ({ sceneIds }: Pick<UIScreen, 'sceneIds'>, ctx: ToolCallContext) => (sceneIds === null
  ? 'all'
  : (ctx.store.scenes ?? []).filter(({ id }) => sceneIds.includes(id)).map(({ name }) => name));

export const uiBuilderHandlers: Record<string, ToolHandler> = {
  create_ui_screen: async (args, ctx) => {
    const p = parseArgs(z.object({
      name: z.string().min(1),
      preset: zScreenPreset.optional(),
      showOnStart: z.boolean().optional(),
      showOnKey: z.string().optional(),
      backgroundColor: z.string().optional(),
      blockInput: z.boolean().optional(),
      scenes: zShowIn.optional(),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const uiStore = useUIBuilderStore.getState();
    const showIn = p.data.scenes === undefined ? null : readShowIn(p.data.scenes, ctx);
    if (showIn && 'error' in showIn) return { success: false, error: showIn.error };
    const screenId = uiStore.createScreen(p.data.name, p.data.preset);
    if (showIn) uiStore.updateScreen(screenId, showIn);
    if (p.data.showOnStart !== undefined) uiStore.updateScreen(screenId, { showOnStart: p.data.showOnStart });
    if (p.data.showOnKey !== undefined) uiStore.updateScreen(screenId, { showOnKey: p.data.showOnKey });
    if (p.data.backgroundColor !== undefined) uiStore.updateScreen(screenId, { backgroundColor: p.data.backgroundColor });
    if (p.data.blockInput !== undefined) uiStore.updateScreen(screenId, { blockInput: p.data.blockInput });
    return { success: true, result: { screenId, message: `Created UI screen "${p.data.name}". It belongs to the project and shows in ${showIn?.sceneIds ? 'the chosen scenes' : 'every scene'}.` } };
  },

  delete_ui_screen: async (args, _ctx) => {
    const p = parseArgs(z.object({ screenId: z.string().min(1) }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    useUIBuilderStore.getState().deleteScreen(p.data.screenId);
    return { success: true };
  },

  list_ui_screens: async (_args, ctx) => {
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const screens = useUIBuilderStore.getState().screens.map(s => ({
      id: s.id, name: s.name, widgetCount: s.widgets.length,
      showOnStart: s.showOnStart, showOnKey: s.showOnKey, scenes: describeShowIn(s, ctx),
    }));
    return { success: true, result: { screens, count: screens.length } };
  },

  get_ui_screen: async (args, _ctx) => {
    const p = parseArgs(z.object({ screenId: z.string().min(1) }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const screen = useUIBuilderStore.getState().screens.find(
      s => s.id === p.data.screenId || s.name === p.data.screenId
    );
    if (!screen) return { success: false, error: `Screen not found: ${p.data.screenId}` };
    return { success: true, result: screen };
  },

  update_ui_screen: async (args, ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      name: z.string().optional(),
      showOnStart: z.boolean().optional(),
      showOnKey: z.string().optional(),
      backgroundColor: z.string().optional(),
      blockInput: z.boolean().optional(),
      scenes: zShowIn.optional(),
      transition: z.union([zTransition.shape.type.transform((type) => ({ type })), zTransition.partial().strict()]).optional(),
      zIndex: z.number().optional(),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const updates: Record<string, unknown> = {};
    if (p.data.scenes !== undefined) {
      const showIn = readShowIn(p.data.scenes, ctx);
      if ('error' in showIn) return { success: false, error: showIn.error };
      updates.sceneIds = showIn.sceneIds;
    }
    for (const key of ['name', 'showOnStart', 'showOnKey', 'backgroundColor', 'blockInput', 'zIndex'] as const) {
      if (p.data[key] !== undefined) updates[key] = p.data[key];
    }
    if (p.data.transition) {
      const current = useUIBuilderStore.getState().screens.find((s) => s.id === p.data.screenId)?.transition;
      updates.transition = { type: 'none', durationMs: 300, easing: 'ease_out', ...current, ...omitUndefinedValues(p.data.transition) };
    }
    useUIBuilderStore.getState().updateScreen(p.data.screenId, updates);
    return { success: true };
  },

  add_ui_widget: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      type: zWidgetType,
      x: z.number().optional(),
      y: z.number().optional(),
      name: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      anchor: z.string().optional(),
      constraints: zConstraints.optional(),
      parentWidgetId: z.string().optional(),
      config: z.record(z.string(), z.unknown()).optional(),
      style: z.record(z.string(), z.unknown()).optional(),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const widgetId = useUIBuilderStore.getState().addWidget(
      p.data.screenId,
      p.data.type,
      p.data.x !== undefined && p.data.y !== undefined ? { x: p.data.x, y: p.data.y } : undefined
    );
    const uiStore = useUIBuilderStore.getState();
    const updates: Record<string, unknown> = {};
    if (p.data.name) updates.name = p.data.name;
    if (p.data.width) updates.width = p.data.width;
    if (p.data.height) updates.height = p.data.height;
    if (p.data.anchor) updates.anchor = p.data.anchor;
    if (p.data.constraints) {
      const screen = uiStore.screens.find(
        (s) => s.id === p.data.screenId || s.name === p.data.screenId
      );
      const widget = screen?.widgets.find((w) => w.id === widgetId);
      updates.constraints = mergeConstraints(widget?.constraints, p.data.constraints);
    }
    if (p.data.parentWidgetId) updates.parentWidgetId = p.data.parentWidgetId;
    if (p.data.config) updates.config = p.data.config;
    if (p.data.style) uiStore.updateWidgetStyle(p.data.screenId, widgetId, p.data.style as Record<string, unknown>);
    if (Object.keys(updates).length > 0) uiStore.updateWidget(p.data.screenId, widgetId, updates);
    return { success: true, result: { widgetId, message: `Added ${p.data.type} widget` } };
  },

  update_ui_widget: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      widgetId: z.string().min(1),
      name: z.string().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      anchor: z.string().optional(),
      constraints: zConstraints.nullable().optional(),
      visible: z.boolean().optional(),
      config: z.record(z.string(), z.unknown()).optional(),
      style: z.record(z.string(), z.unknown()).optional(),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const uiStore = useUIBuilderStore.getState();
    const updates: Record<string, unknown> = {};
    for (const key of ['name', 'x', 'y', 'width', 'height', 'anchor', 'visible', 'config'] as const) {
      if (p.data[key] !== undefined) updates[key] = p.data[key];
    }
    // `constraints: null` clears them (back to pure percentage/anchor); an object
    // is merged onto the widget's CURRENT constraints so omitted fields are
    // preserved rather than reset — matching the manual property panel.
    if (p.data.constraints !== undefined) {
      if (p.data.constraints === null) {
        updates.constraints = null;
      } else {
        const screen = uiStore.screens.find(
          (s) => s.id === p.data.screenId || s.name === p.data.screenId
        );
        const widget = screen?.widgets.find(
          (w) => w.id === p.data.widgetId || w.name === p.data.widgetId
        );
        updates.constraints = mergeConstraints(widget?.constraints, p.data.constraints);
      }
    }
    if (Object.keys(updates).length > 0) uiStore.updateWidget(p.data.screenId, p.data.widgetId, updates);
    if (p.data.style) uiStore.updateWidgetStyle(p.data.screenId, p.data.widgetId, p.data.style as Record<string, unknown>);
    return { success: true };
  },

  remove_ui_widget: async (args, _ctx) => {
    const p = parseArgs(z.object({ screenId: z.string().min(1), widgetId: z.string().min(1) }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    useUIBuilderStore.getState().removeWidget(p.data.screenId, p.data.widgetId);
    return { success: true };
  },

  set_ui_binding: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      widgetId: z.string().min(1),
      property: z.string().min(1),
      stateKey: z.string().min(1),
      direction: z.enum(['read', 'write', 'read_write']).optional(),
      transform: z.unknown().optional(),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const binding = {
      stateKey: p.data.stateKey,
      direction: p.data.direction ?? 'read',
      transform: (p.data.transform ?? null) as Parameters<ReturnType<typeof useUIBuilderStore.getState>['setBinding']>[3]['transform'],
    };
    useUIBuilderStore.getState().setBinding(p.data.screenId, p.data.widgetId, p.data.property, binding);
    return { success: true };
  },

  remove_ui_binding: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      widgetId: z.string().min(1),
      property: z.string().min(1),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    useUIBuilderStore.getState().removeBinding(p.data.screenId, p.data.widgetId, p.data.property);
    return { success: true };
  },

  set_ui_theme: async (args, _ctx) => {
    const p = parseArgs(z.object({
      primaryColor: z.string().optional(),
      secondaryColor: z.string().optional(),
      backgroundColor: z.string().optional(),
      textColor: z.string().optional(),
      fontFamily: z.string().optional(),
      fontSize: z.number().optional(),
      borderRadius: z.number().optional(),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    useUIBuilderStore.getState().applyTheme(omitUndefinedValues(p.data));
    if (p.data.primaryColor === undefined && p.data.backgroundColor === undefined) return { success: true };
    return { success: true, result: { note: 'primaryColor and backgroundColor are kept in the theme, but no widget uses them. '
      + 'secondaryColor is the background of buttons and panels, textColor the text of every widget. '
      + 'update_ui_screen sets the background of a screen, and update_ui_widget the style of one widget.' } };
  },

  duplicate_ui_screen: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      newName: z.string().optional(),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const newId = useUIBuilderStore.getState().duplicateScreen(p.data.screenId);
    if (p.data.newName) useUIBuilderStore.getState().renameScreen(newId, p.data.newName);
    return { success: true, result: { screenId: newId } };
  },

  duplicate_ui_widget: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      widgetId: z.string().min(1),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const newId = useUIBuilderStore.getState().duplicateWidget(p.data.screenId, p.data.widgetId);
    return { success: true, result: { widgetId: newId } };
  },

  reorder_ui_widget: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      widgetId: z.string().min(1),
      direction: z.enum(['up', 'down']),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    useUIBuilderStore.getState().reorderWidget(p.data.screenId, p.data.widgetId, p.data.direction);
    return { success: true };
  },

  get_ui_widget: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      widgetId: z.string().min(1),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const screen = useUIBuilderStore.getState().screens.find(
      s => s.id === p.data.screenId || s.name === p.data.screenId
    );
    if (!screen) return { success: false, error: 'Screen not found' };
    const widget = screen.widgets.find(w => w.id === p.data.widgetId || w.name === p.data.widgetId);
    if (!widget) return { success: false, error: 'Widget not found' };
    return { success: true, result: widget };
  },
};
