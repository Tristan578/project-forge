/**
 * Gameplay handlers for MCP commands.
 * Covers game components, game cameras, prefabs, export, and material library.
 */

import { z } from 'zod';
import type { ToolHandler } from './types';
import { askAbout } from './objectTools';
import { ownEntry, toRadians, zEntityId, zF32, zVec2, zVec3, parseArgs } from './types';
import type { GameCameraData, EntityType } from '@/stores/editorStore';
import { MATERIAL_PRESETS, getPresetsByCategory, saveCustomMaterial, deleteCustomMaterial, loadCustomMaterials } from '@/lib/materialPresets';
import {
  buildStoreComponentWithReport,
  mergeStoreComponentPropsWithReport,
  toStoreComponentType,
  ENGINE_COMPONENT_TYPES,
  ENGINE_COMPONENT_CATALOG,
} from '@/lib/engine/gameComponentWire';
import { withCorrectionSummary, type GameComponentFieldCorrection } from '@/lib/engine/gameComponentCorrections';
import {
  buildSetGameCameraPayload,
  ENGINE_CAMERA_DEFAULTS,
  NUMERIC_CAMERA_FIELDS,
  parseGameCameraWire,
} from '@/lib/game/gameCameraPayload';
import { omitUndefinedValues } from '@/lib/utils/omitUndefined';
import { SPAWNABLE_ENTITY_TYPES } from '@/stores/slices/sceneGraphSlice';

// Derived, not hand-listed: the hand-written list had silently fallen one type
// behind the engine (it omitted `dialogue_trigger`), so the AI was told that type
// was invalid and could never add one.
const VALID_COMPONENT_TYPES = ENGINE_COMPONENT_TYPES.join(', ');

// Zod schema for the properties bag passed to game components — any shape is
// accepted here; individual fields are coerced inside `buildStoreComponent`.
const zPropertiesBag = z.record(z.string(), z.unknown()).optional();

/** `[min, max]`; the engine refuses a camera whose range is the wrong way round. */
const zRange = zVec2.refine(([min, max]) => min <= max, { message: 'the first number must not be greater than the second' });

/**
 * What a linked instance has of its own. The engine checks the values and refuses all of it
 * when one is wrong. No script: that takes the approval of `set_script`, on the placed object.
 */
const zPrefabOverrides = z.strictObject({
  name: z.string().min(1).optional(),
  transform: z.strictObject({ position: zVec3.optional(), rotation: zVec3.transform(toRadians).optional(), scale: zVec3.optional() }).optional(),
  material: z.record(z.string(), z.unknown()).optional(),
  light: z.record(z.string(), z.unknown()).optional(),
  physics: z.record(z.string(), z.unknown()).optional(),
  audio: z.record(z.string(), z.unknown()).optional(),
  particle: z.record(z.string(), z.unknown()).optional(),
}).optional();

// Game camera mode enum
const zGameCameraMode = z.enum(['thirdPersonFollow', 'firstPerson', 'sideScroller', 'topDown', 'fixed', 'orbital']);

/**
 * A component tool's result: what it did, and every value it did not apply as
 * asked (PF-1148).
 *
 * `corrections` is always present, empty when nothing was adjusted, so an MCP
 * client can read it without probing for the key. The chat card renders it
 * from the structured list; `message` says the same thing in sentences for any
 * reader that only has text.
 */
function correctionResult(
  action: string,
  corrections: readonly GameComponentFieldCorrection[],
): { message: string; corrections: readonly GameComponentFieldCorrection[] } {
  return { message: withCorrectionSummary(action, corrections), corrections };
}

export const gameplayHandlers: Record<string, ToolHandler> = {
  add_game_component: async (args, ctx) => {
    const p = parseArgs(z.object({
      entityId: zEntityId,
      componentType: z.string().min(1),
      properties: zPropertiesBag,
    }), args);
    if (p.error) return p.error;

    const props = p.data.properties ?? {};
    // The report is taken HERE, at the first coercion: the store normalizes
    // again, but by then it is handed a valid component and has nothing left
    // to report (PF-1148).
    const built = buildStoreComponentWithReport(p.data.componentType, props);
    if (!built) {
      return { success: false, error: `Unknown component type: ${p.data.componentType}. Valid types: ${VALID_COMPONENT_TYPES}` };
    }
    ctx.store.addGameComponent(p.data.entityId, built.component, built);
    return { success: true, result: correctionResult(`Added ${p.data.componentType}`, built.corrections) };
  },

  update_game_component: async (args, ctx) => {
    const p = parseArgs(z.object({
      entityId: zEntityId,
      componentType: z.string().min(1),
      properties: zPropertiesBag,
    }), args);
    if (p.error) return p.error;

    const storeType = toStoreComponentType(p.data.componentType);
    if (storeType === null) {
      return { success: false, error: `Unknown component type: ${p.data.componentType}. Valid types: ${VALID_COMPONENT_TYPES}` };
    }
    // A PARTIAL update: fields the caller does not name keep their current
    // values. Building from the properties alone filled every unnamed field
    // with its default and replaced the stored component with that, so "make
    // the platform faster" also threw away its route (#10144).
    const existing = (ownEntry(ctx.store.allGameComponents, p.data.entityId) ?? []).find((c) => c.type === storeType);
    if (!existing) {
      return {
        success: false,
        error: `Entity ${p.data.entityId} has no ${p.data.componentType} component to update. Use add_game_component to add one.`,
      };
    }
    // The report is taken HERE, at the first coercion, as for add (PF-1148):
    // it names the fields the caller wrote and what the engine's limits did to
    // them; the carried fields are neither.
    const built = mergeStoreComponentPropsWithReport(existing, p.data.properties ?? {});
    if (!built) {
      return { success: false, error: `Unknown component type: ${p.data.componentType}. Valid types: ${VALID_COMPONENT_TYPES}` };
    }
    ctx.store.updateGameComponent(p.data.entityId, built.component, built);
    return { success: true, result: correctionResult(`Updated ${p.data.componentType}`, built.corrections) };
  },

  remove_game_component: async (args, ctx) => {
    const p = parseArgs(z.object({
      entityId: zEntityId,
      componentName: z.string().min(1),
    }), args);
    if (p.error) return p.error;
    ctx.store.removeGameComponent(p.data.entityId, p.data.componentName);
    return { success: true };
  },

  get_game_components: async (args, ctx) => {
    const p = parseArgs(z.object({ entityId: zEntityId }), args);
    if (p.error) return p.error;
    const components = ownEntry(ctx.store.allGameComponents, p.data.entityId) ?? [];
    return { success: true, result: { components, count: components.length } };
  },

  // Derived from the same table `add_game_component` validates against, so the
  // catalogue the AI is shown can never drift from what the engine accepts. The
  // hand-written list this replaced had gone stale exactly that way — it never
  // mentioned `dialogue_trigger`, so the AI had no reason to ever add one.
  list_game_component_types: async (_args, _ctx) => {
    return { success: true, result: { types: ENGINE_COMPONENT_CATALOG } };
  },

  // The parameters carry the engine's own names, because those are what the
  // manifest teaches the assistant. This handler used to read the inspector's names
  // (`followDistance`, `topDownHeight`), so every documented camera value was
  // dropped while the call reported success (#10647). `parseGameCameraWire` turns
  // the engine's names into the inspector's, so there is still one translation.
  set_game_camera: async (args, ctx) => {
    const p = parseArgs(z.object({
      entityId: zEntityId,
      mode: zGameCameraMode,
      // `zEntityId` (min 1), not a bare string: `parseGameCameraWire` normalizes
      // `''` back to `null` on the way in precisely because an empty id is
      // truthy-but-unresolvable to every consumer, so it must not be storable
      // on the way out either.
      targetEntity: zEntityId.optional(),
      offset: zVec3.optional(),
      // `.nonnegative()`, so the model gets a validation error naming the field
      // instead of a silently dropped rate: the engine HARD-REJECTS a negative
      // follow rate, and `set_game_camera` is full-replace, so one bad value
      // takes mode, targetEntity and offset down with it (PF-1166).
      damping: zF32.pipe(z.number().nonnegative()).optional(),
      minDistance: zF32.optional(),
      maxDistance: zF32.optional(),
      lookAtTarget: z.boolean().optional(),
      collisionAvoidance: z.boolean().optional(),
      eyeHeight: zF32.optional(),
      mouseSensitivity: zF32.optional(),
      fov: zF32.optional(),
      pitchClamp: zRange.optional(),
      zOffset: zF32.optional(),
      followY: z.boolean().optional(),
      yBounds: zRange.optional(),
      height: zF32.optional(),
      followRotation: z.boolean().optional(),
      lookAt: zVec3.optional(),
      radius: zF32.optional(),
      autoRotate: z.boolean().optional(),
      autoRotateSpeed: zF32.optional(),
    }), args);
    if (p.error) return p.error;

    const { entityId, mode, targetEntity, ...params } = p.data;

    // Carry the EXISTING camera forward before applying this call's arguments. This
    // is an UPDATE verb, but it replaces the whole `GameCameraData`, so every field
    // the caller left out would come back as the engine's default: "raise the
    // camera" would lose the smoothing the user tuned a turn ago, and even the
    // target, which leaves a motionless camera.
    //
    // `NUMERIC_CAMERA_FIELDS` rather than a spread: the store's copy can come from a
    // loaded scene file, and the translator owns which of its fields hold a number.
    const carried: Partial<GameCameraData> = {};
    const existing = ownEntry(ctx.store.allGameCameras, entityId);
    if (existing) {
      for (const key of NUMERIC_CAMERA_FIELDS) {
        const value = existing[key];
        if (typeof value === 'number' && Number.isFinite(value)) carried[key] = value;
      }
      if (existing.targetEntity) carried.targetEntity = existing.targetEntity;
      if (existing.engineParams) carried.engineParams = existing.engineParams;
    }

    const wire = {
      ...buildSetGameCameraPayload(entityId, { ...carried, mode }),
      ...omitUndefinedValues(params),
      ...(targetEntity !== undefined && { targetEntity }),
    };
    // The store has no on/off field for the orbit: speed 0 is off. Turning a stopped
    // camera on again therefore needs a speed.
    if (params.autoRotate && !wire.autoRotateSpeed) {
      wire.autoRotateSpeed = ENGINE_CAMERA_DEFAULTS.orbitalAutoRotateSpeed;
    }
    if (mode === 'thirdPersonFollow') {
      const min = wire.minDistance ?? 2;
      const max = wire.maxDistance ?? 10;
      // The engine refuses the whole command for this, without telling anyone.
      if (min > max) return { success: false, error: `minDistance (${min}) must not be greater than maxDistance (${max}).` };
    }

    const parsed = parseGameCameraWire(wire);
    if (!parsed) return { success: false, error: `Unknown camera mode: ${mode}` };
    ctx.store.setGameCamera(entityId, { ...carried, ...parsed });
    return { success: true, result: { message: `Game camera set to ${mode} on entity ${entityId}` } };
  },

  set_active_game_camera: async (args, ctx) => {
    const p = parseArgs(z.object({ entityId: zEntityId.nullable() }), args);
    if (p.error) return p.error;
    const { entityId } = p.data;
    ctx.store.setActiveGameCamera(entityId);
    return { success: true, result: { message: entityId === null ? 'No game camera is active' : `Active game camera set to ${entityId}` } };
  },

  camera_shake: async (args, ctx) => {
    const p = parseArgs(z.object({
      entityId: zEntityId,
      intensity: zF32,
      duration: zF32.pipe(z.number().nonnegative()),
    }), args);
    if (p.error) return p.error;
    ctx.store.cameraShake(p.data.entityId, p.data.intensity, p.data.duration);
    return { success: true, result: { message: `Camera shake triggered: intensity=${p.data.intensity}, duration=${p.data.duration}s` } };
  },

  get_game_camera: async (args, ctx) => {
    const p = parseArgs(z.object({ entityId: zEntityId }), args);
    if (p.error) return p.error;
    // `Object.hasOwn` guard: `entityId` is LLM-chosen, and a bare read of
    // `toString`/`constructor` walks the prototype chain and would report an
    // inherited function as this entity's camera.
    const camera = Object.hasOwn(ctx.store.allGameCameras, p.data.entityId)
      ? ownEntry(ctx.store.allGameCameras, p.data.entityId)
      : undefined;
    const isActive = ctx.store.activeGameCameraId === p.data.entityId;
    return { success: true, result: { camera: camera ?? null, isActive } };
  },

  save_as_prefab: async (args, ctx) => {
    const { savePrefab } = await import('@/lib/prefabs/prefabStore');
    const { snapshotOf } = await import('@/lib/prefabs/prefabScene');
    const p = parseArgs(z.object({
      entityId: zEntityId,
      name: z.string().min(1),
      category: z.string().optional(),
      description: z.string().optional(),
    }), args);
    if (p.error) return p.error;

    const { entityId, name, category = 'uncategorized', description = '' } = p.data;
    const { object, error } = await askAbout(ctx, entityId);
    if (error) return error;
    // The others need a mesh, a picture or a grid that a prefab does not hold.
    if (!object.entityType || !SPAWNABLE_ENTITY_TYPES.has(object.entityType)) {
      return { success: false, error: `"${object.name ?? entityId}" cannot be a prefab: only basic shapes and lights can, and it is ${object.entityType ?? 'of an unknown type'}.` };
    }
    const snapshot = { ...snapshotOf(object), name };
    const prefab = savePrefab(name, category, description, snapshot);
    return { success: true, result: { prefabId: prefab.id, message: `Saved "${name}" as prefab` } };
  },

  instantiate_prefab: async (args, ctx) => {
    const { getPrefab } = await import('@/lib/prefabs/prefabStore');
    const p = parseArgs(z.object({
      prefabId: z.string().min(1),
      position: zVec3.optional(),
      name: z.string().optional(),
    }), args);
    if (p.error) return p.error;

    const prefab = getPrefab(p.data.prefabId);
    if (!prefab) return { success: false, error: `Prefab not found: ${p.data.prefabId}` };

    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank spawned-entity name is unset; falls back to the prefab's default name
    const entityId = ctx.store.spawnEntity(prefab.snapshot.entityType as EntityType, p.data.name || prefab.snapshot.name);
    if (!entityId) {
      // spawnEntity returns undefined for a non-spawnable entityType (imported prefabs
      // carry an unvalidated `entityType: string`) or when the engine isn't loaded yet.
      // Report a real failure rather than a phantom success that claims the prefab was
      // instantiated while no entity was created and no material/transform applied (#8748).
      return {
        success: false,
        error: `Cannot instantiate prefab "${prefab.name}": '${prefab.snapshot.entityType}' is not a spawnable type or the engine is not ready`,
      };
    }

    if (prefab.snapshot.material) {
      ctx.store.updateMaterial(entityId, prefab.snapshot.material);
    }

    if (p.data.position) {
      ctx.store.updateTransform(entityId, 'position', p.data.position);
    }

    return { success: true, result: { message: `Instantiated prefab "${prefab.name}"`, entityId } };
  },

  list_prefabs: async (args, _ctx) => {
    const { listAllPrefabs, getPrefabsByCategory } = await import('@/lib/prefabs/prefabStore');
    const p = parseArgs(z.object({ category: z.string().optional() }), args);
    if (p.error) return p.error;
    const prefabs = p.data.category ? getPrefabsByCategory(p.data.category) : listAllPrefabs();
    return { success: true, result: { prefabs: prefabs.map(pref => ({ id: pref.id, name: pref.name, category: pref.category, description: pref.description })) } };
  },

  delete_prefab: async (args, _ctx) => {
    const { deletePrefab } = await import('@/lib/prefabs/prefabStore');
    const p = parseArgs(z.object({ prefabId: z.string().min(1) }), args);
    if (p.error) return p.error;
    const deleted = deletePrefab(p.data.prefabId);
    return deleted ? { success: true, result: { message: 'Prefab deleted' } } : { success: false, error: 'Prefab not found' };
  },

  get_prefab: async (args, _ctx) => {
    const { getPrefab } = await import('@/lib/prefabs/prefabStore');
    const p = parseArgs(z.object({ prefabId: z.string().min(1) }), args);
    if (p.error) return p.error;
    const prefab = getPrefab(p.data.prefabId);
    return prefab ? { success: true, result: prefab } : { success: false, error: 'Prefab not found' };
  },

  // The Prefabs panel calls the same four functions.
  create_prefab_instance: async (args, ctx) => {
    const { placePrefabInstance } = await import('@/lib/prefabs/prefabScene');
    const p = parseArgs(z.object({ prefabId: z.string().min(1), position: zVec3.optional(), overrides: zPrefabOverrides }), args);
    if (p.error) return p.error;
    const { prefabId, position, overrides } = p.data;
    const placed = await placePrefabInstance(ctx, prefabId, { position, overrides: omitUndefinedValues(overrides ?? {}) });
    if (!placed.ok) return { success: false, error: placed.error };
    const { entityId, instanceId } = placed.value;
    return { success: true, result: { entityId, instanceId, message: 'Placed a linked instance. It follows the prefab, except where it is changed.' } };
  },

  nest_prefab: async (args, _ctx) => {
    const { addNestedPrefab } = await import('@/lib/prefabs/prefabStore');
    const p = parseArgs(z.object({ parentPrefabId: z.string().min(1), childPrefabId: z.string().min(1), overrides: zPrefabOverrides }), args);
    if (p.error) return p.error;
    const { parentPrefabId, childPrefabId, overrides } = p.data;
    const nested = addNestedPrefab(parentPrefabId, childPrefabId, omitUndefinedValues(overrides ?? {}));
    if (!nested.ok) return { success: false, error: nested.error, ...(nested.cycle && { result: { cycle: nested.cycle } }) };
    return { success: true, result: { prefabId: nested.value.id, message: 'Nested. Instances that are in the scene get it with apply_prefab_to_instances.' } };
  },

  apply_prefab_to_instances: async (args, ctx) => {
    const { applyPrefab } = await import('@/lib/prefabs/prefabScene');
    const p = parseArgs(z.object({ prefabId: z.string().min(1), fromEntityId: zEntityId.optional() }), args);
    if (p.error) return p.error;
    const applied = await applyPrefab(ctx, p.data.prefabId, p.data.fromEntityId);
    return applied.ok ? { success: true, result: applied.value } : { success: false, error: applied.error };
  },

  list_prefab_instances: async (args, ctx) => {
    const { getPrefab } = await import('@/lib/prefabs/prefabStore');
    const { placedInstances } = await import('@/lib/prefabs/prefabScene');
    const p = parseArgs(z.object({ prefabId: z.string().min(1) }), args);
    if (p.error) return p.error;
    // A missing source is no prefab without instances.
    const source = getPrefab(p.data.prefabId);
    if (!source) return { success: false, error: `Prefab not found: ${p.data.prefabId}` };
    const placed = await placedInstances(ctx, source.id);
    if (!placed) return { success: false, error: 'The engine did not answer. Try again when the editor has loaded and its tab is visible.' };
    return { success: true, result: { instances: placed.map(({ link, now, overridden }) => ({
      instanceId: link.instanceId, prefabId: link.prefabId, entityId: link.entityId, name: now.name, overriddenFields: overridden,
    })) } };
  },

  export_game: async (args, ctx) => {
    const { exportGame, downloadBlob } = await import('@/lib/export/exportEngine');
    const p = parseArgs(z.object({
      title: z.string().optional(),
      mode: z.enum(['single-html', 'zip']).optional(),
      resolution: z.string().optional(),
    }), args);
    if (p.error) return p.error;

    ctx.store.setExporting(true);
    try {
      const resolutionInput = p.data.resolution ?? 'responsive';
      let resolution: 'responsive' | '1920x1080' | '1280x720' = 'responsive';
      if (resolutionInput === '1920x1080' || resolutionInput === '1280x720') {
        resolution = resolutionInput;
      }

      const title = p.data.title ?? ctx.store.sceneName;
      const mode = p.data.mode ?? 'single-html';
      const blob = await exportGame({
        title,
        mode,
        resolution,
        bgColor: '#18181b',
        includeDebug: false,
      });

      // In zip mode exportGame returns a zip archive; naming it .html made the
      // download open as a broken page. Same rule as ExportDialog.
      const extension = mode === 'single-html' ? 'html' : 'zip';
      const filename = `${title.replace(/[^a-z0-9_-]/gi, '_')}.${extension}`;
      downloadBlob(blob, filename);

      return { success: true, result: { message: 'Game exported successfully', filename } };
    } finally {
      ctx.store.setExporting(false);
    }
  },

  get_export_status: async (_args, ctx) => {
    return {
      success: true,
      result: { isExporting: ctx.store.isExporting, engineMode: ctx.store.engineMode },
    };
  },

  list_material_presets: async (args, _ctx) => {
    const p = parseArgs(z.object({ category: z.string().optional() }), args);
    if (p.error) return p.error;
    const presets = p.data.category
      ? getPresetsByCategory(p.data.category)
      : MATERIAL_PRESETS;
    return {
      success: true,
      result: presets.map((preset) => ({ id: preset.id, name: preset.name, category: preset.category, description: preset.description })),
    };
  },

  save_material_to_library: async (args, ctx) => {
    const p = parseArgs(z.object({
      name: z.string().min(1),
    }), args);
    if (p.error) return p.error;
    if (!ctx.store.primaryId) return { success: false, error: 'No entity selected' };
    const { object, error } = await askAbout(ctx, undefined);
    if (error) return error;
    const mat = object.material;
    if (!mat) return { success: false, error: 'Selected entity has no material' };
    const saved = saveCustomMaterial(p.data.name, mat);
    return { success: true, result: { id: saved.id, name: saved.name } };
  },

  delete_library_material: async (args, _ctx) => {
    const p = parseArgs(z.object({ materialId: z.string().min(1) }), args);
    if (p.error) return p.error;
    deleteCustomMaterial(p.data.materialId);
    return { success: true, result: `Deleted custom material ${p.data.materialId}` };
  },

  list_custom_materials: async (_args, _ctx) => {
    const customs = loadCustomMaterials();
    return {
      success: true,
      result: customs.map((m) => ({ id: m.id, name: m.name })),
    };
  },
};
