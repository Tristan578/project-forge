/**
 * UI Builder handlers for MCP commands.
 * Manages UI screens and widgets via useUIBuilderStore.
 */

import { z } from 'zod';
import { omitUndefinedValues } from '@/lib/utils/omitUndefined';
import type { ToolCallContext, ToolHandler } from './types';
import { parseArgs } from './types';
import type { UIScreen, WidgetConstraints } from '@/stores/uiBuilderStore';
import type { WidgetType } from '@/stores/uiBuilderTypes';

const zScreenPreset = z.enum(['blank', 'hud', 'main_menu', 'pause_menu', 'victory', 'game_over', 'inventory', 'dialog']);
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

/** The setting that each type of widget follows a value with. The names that people and models use for it lead there too. */
const BOUND_SETTING: Partial<Record<WidgetType, string>> = {
  progress_bar: 'valueBinding', slider: 'valueBinding', toggle: 'valueBinding', text: 'binding', grid: 'itemBinding',
};
type Named = { id: string; name: string };
/** Tools name a screen or widget by its id or its name. A name that several have is none. */
const named = <T extends Named>(items: readonly T[], target: string): T | undefined => {
  const withName = items.filter(({ name }) => name === target);
  return items.find(({ id }) => id === target) ?? (withName.length === 1 ? withName[0] : undefined);
};
const notFound = (kind: 'Screen' | 'Widget') => (items: readonly Named[], target: string) => {
  const same = items.filter(({ name }) => name === target);
  const error = same.length > 1
    ? `${same.length} ${kind.toLowerCase()}s are named "${target}". Use the id of the one you mean: ${same.map(({ id }) => id).join(', ')}.`
    : `${kind} not found: ${target}.`;
  return { success: false as const, error: `${error} Nothing was changed.` };
};
const screenNotFound = notFound('Screen');
const widgetNotFound = notFound('Widget');
const OTHER_NAMES = ['value', 'text', 'binding', 'valueBinding', 'items', 'itemBinding', 'data', 'content', 'checked', 'enabled'];

function findPlace(screens: UIScreen[], { screenId, widgetId, property }: { screenId: string; widgetId: string; property: string }) {
  const screen = named(screens, screenId);
  const widget = screen && named(screen.widgets, widgetId);
  if (!screen) return { error: screenNotFound(screens, screenId).error };
  if (!widget) return { error: widgetNotFound(screen.widgets, widgetId).error };
  if (widget.type === 'button' && ['label', ...OTHER_NAMES].includes(property)) return { screenId: screen.id, widgetId: widget.id, property: 'label', isControl: false };
  const setting = BOUND_SETTING[widget.type];
  if (!setting || !OTHER_NAMES.includes(property)) {
    return { error: `A ${widget.type} cannot follow a value with "${property}". Use "value" for a progress_bar, slider, toggle or text, "items" for a grid, and "label" for a button.` };
  }
  return { screenId: screen.id, widgetId: widget.id, property: setting, isControl: widget.type === 'slider' || widget.type === 'toggle' };
}

export const uiBuilderHandlers: Record<string, ToolHandler> = {
  create_ui_screen: async (args, ctx) => {
    const p = parseArgs(z.object({
      name: z.string().min(1),
      preset: zScreenPreset.optional(),
      showOnStart: z.boolean().optional(),
      showOnKey: z.string().optional(),
      backgroundColor: z.string().optional(),
      blockInput: z.boolean().optional(),
      pausesGame: z.boolean().optional(),
      showOnWin: z.boolean().optional(),
      showOnNoHealth: z.boolean().optional(),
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
    for (const flag of ['pausesGame', 'showOnWin', 'showOnNoHealth'] as const) {
      if (p.data[flag] !== undefined) uiStore.updateScreen(screenId, { [flag]: p.data[flag] });
    }
    return { success: true, result: { screenId, message: `Created UI screen "${p.data.name}". It belongs to the project and shows in ${showIn?.sceneIds ? 'the chosen scenes' : 'every scene'}.` } };
  },

  delete_ui_screen: async (args, _ctx) => {
    const p = parseArgs(z.object({ screenId: z.string().min(1) }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const screen = named(useUIBuilderStore.getState().screens, p.data.screenId);
    if (!screen) return screenNotFound(useUIBuilderStore.getState().screens, p.data.screenId);
    useUIBuilderStore.getState().deleteScreen(screen.id);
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
    const { screens } = useUIBuilderStore.getState();
    const screen = named(screens, p.data.screenId);
    if (!screen) return screenNotFound(screens, p.data.screenId);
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
      pausesGame: z.boolean().optional(),
      showOnWin: z.boolean().optional(),
      showOnNoHealth: z.boolean().optional(),
      scenes: zShowIn.optional(),
      transition: z.union([zTransition.shape.type.transform((type) => ({ type })), zTransition.partial().strict()]).optional(),
      zIndex: z.number().optional(),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const screen = named(useUIBuilderStore.getState().screens, p.data.screenId);
    if (!screen) return screenNotFound(useUIBuilderStore.getState().screens, p.data.screenId);
    const updates: Record<string, unknown> = {};
    if (p.data.scenes !== undefined) {
      const showIn = readShowIn(p.data.scenes, ctx);
      if ('error' in showIn) return { success: false, error: showIn.error };
      updates.sceneIds = showIn.sceneIds;
    }
    for (const key of ['name', 'showOnStart', 'showOnKey', 'backgroundColor', 'blockInput', 'pausesGame', 'showOnWin', 'showOnNoHealth', 'zIndex'] as const) {
      if (p.data[key] !== undefined) updates[key] = p.data[key];
    }
    if (p.data.transition) {
      // A screen from an older project may lack some of it.
      const current: Partial<UIScreen['transition']> | undefined = screen.transition;
      updates.transition = { type: 'none', durationMs: 300, easing: 'ease_out', ...current, ...omitUndefinedValues(p.data.transition) };
    }
    useUIBuilderStore.getState().updateScreen(screen.id, updates);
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
    const target = named(useUIBuilderStore.getState().screens, p.data.screenId);
    if (!target) return screenNotFound(useUIBuilderStore.getState().screens, p.data.screenId);
    const widgetId = useUIBuilderStore.getState().addWidget(
      target.id,
      p.data.type,
      p.data.x !== undefined && p.data.y !== undefined ? { x: p.data.x, y: p.data.y } : undefined
    );
    if (widgetId === '') return { success: false, error: 'The screen has 200 widgets already. Nothing was added.' };
    const uiStore = useUIBuilderStore.getState();
    const updates: Record<string, unknown> = {};
    if (p.data.name) updates.name = p.data.name;
    if (p.data.width) updates.width = p.data.width;
    if (p.data.height) updates.height = p.data.height;
    if (p.data.anchor) updates.anchor = p.data.anchor;
    if (p.data.constraints) {
      const screen = uiStore.screens.find(
        (s) => s.id === target.id
      );
      const widget = screen?.widgets.find((w) => w.id === widgetId);
      updates.constraints = mergeConstraints(widget?.constraints, p.data.constraints);
    }
    if (p.data.parentWidgetId) updates.parentWidgetId = p.data.parentWidgetId;
    // What it does not name keeps the default of a new widget.
    if (p.data.config) {
      const added = uiStore.screens.find((s) => s.id === target.id)?.widgets.find((w) => w.id === widgetId);
      updates.config = { ...added?.config, ...p.data.config };
    }
    if (p.data.style) uiStore.updateWidgetStyle(target.id, widgetId, p.data.style as Record<string, unknown>);
    if (Object.keys(updates).length > 0) uiStore.updateWidget(target.id, widgetId, updates);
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
    const screen = named(uiStore.screens, p.data.screenId);
    if (!screen) return screenNotFound(useUIBuilderStore.getState().screens, p.data.screenId);
    const widget = named(screen.widgets, p.data.widgetId);
    if (!widget) return widgetNotFound(screen.widgets, p.data.widgetId);
    const updates: Record<string, unknown> = {};
    for (const key of ['name', 'x', 'y', 'width', 'height', 'anchor', 'visible'] as const) {
      if (p.data[key] !== undefined) updates[key] = p.data[key];
    }
    if (p.data.config) updates.config = { ...widget.config, ...p.data.config };
    // `constraints: null` clears them (back to pure percentage/anchor); an object
    // is merged onto the widget's CURRENT constraints so omitted fields are
    // preserved rather than reset — matching the manual property panel.
    if (p.data.constraints !== undefined) {
      if (p.data.constraints === null) {
        updates.constraints = null;
      } else {
        updates.constraints = mergeConstraints(widget.constraints, p.data.constraints);
      }
    }
    if (Object.keys(updates).length > 0) uiStore.updateWidget(screen.id, widget.id, updates);
    if (p.data.style) uiStore.updateWidgetStyle(screen.id, widget.id, p.data.style as Record<string, unknown>);
    return { success: true };
  },

  remove_ui_widget: async (args, _ctx) => {
    const p = parseArgs(z.object({ screenId: z.string().min(1), widgetId: z.string().min(1) }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const screen = named(useUIBuilderStore.getState().screens, p.data.screenId);
    if (!screen) return screenNotFound(useUIBuilderStore.getState().screens, p.data.screenId);
    const widget = named(screen.widgets, p.data.widgetId);
    if (!widget) return widgetNotFound(screen.widgets, p.data.widgetId);
    useUIBuilderStore.getState().removeWidget(screen.id, widget.id);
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
    const place = findPlace(useUIBuilderStore.getState().screens, p.data);
    if ('error' in place) return { success: false, error: place.error };
    const binding = {
      stateKey: p.data.stateKey,
      // A slider or switch that only reads cannot be used.
      direction: p.data.direction ?? (place.isControl ? 'read_write' : 'read'),
      transform: (p.data.transform ?? null) as Parameters<ReturnType<typeof useUIBuilderStore.getState>['setBinding']>[3]['transform'],
    };
    useUIBuilderStore.getState().setBinding(place.screenId, place.widgetId, place.property, binding);
    return { success: true, result: { property: place.property, message: `The widget now follows forge.state "${binding.stateKey}".` } };
  },

  remove_ui_binding: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      widgetId: z.string().min(1),
      property: z.string().min(1),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const place = findPlace(useUIBuilderStore.getState().screens, p.data);
    if ('error' in place) return { success: false, error: place.error };
    useUIBuilderStore.getState().removeBinding(place.screenId, place.widgetId, place.property);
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
    useUIBuilderStore.getState().applyTheme(p.data as Parameters<ReturnType<typeof useUIBuilderStore.getState>['applyTheme']>[0]);
    return { success: true };
  },

  duplicate_ui_screen: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      newName: z.string().optional(),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const screen = named(useUIBuilderStore.getState().screens, p.data.screenId);
    if (!screen) return screenNotFound(useUIBuilderStore.getState().screens, p.data.screenId);
    const newId = useUIBuilderStore.getState().duplicateScreen(screen.id);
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
    const screen = named(useUIBuilderStore.getState().screens, p.data.screenId);
    if (!screen) return screenNotFound(useUIBuilderStore.getState().screens, p.data.screenId);
    const widget = named(screen.widgets, p.data.widgetId);
    if (!widget) return widgetNotFound(screen.widgets, p.data.widgetId);
    const newId = useUIBuilderStore.getState().duplicateWidget(screen.id, widget.id);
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
    const screen = named(useUIBuilderStore.getState().screens, p.data.screenId);
    if (!screen) return screenNotFound(useUIBuilderStore.getState().screens, p.data.screenId);
    const widget = named(screen.widgets, p.data.widgetId);
    if (!widget) return widgetNotFound(screen.widgets, p.data.widgetId);
    useUIBuilderStore.getState().reorderWidget(screen.id, widget.id, p.data.direction);
    return { success: true };
  },

  get_ui_widget: async (args, _ctx) => {
    const p = parseArgs(z.object({
      screenId: z.string().min(1),
      widgetId: z.string().min(1),
    }), args);
    if (p.error) return p.error;
    const { useUIBuilderStore } = await import('@/stores/uiBuilderStore');
    const { screens } = useUIBuilderStore.getState();
    const screen = named(screens, p.data.screenId);
    if (!screen) return screenNotFound(screens, p.data.screenId);
    const widget = named(screen.widgets, p.data.widgetId);
    if (!widget) return widgetNotFound(screen.widgets, p.data.widgetId);
    return { success: true, result: widget };
  },
};
