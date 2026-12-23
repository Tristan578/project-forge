/**
 * PF-679: Unit tests for previously untested chat handlers.
 *
 * Covers: assetHandlers, materialHandlers, performanceHandlers.
 * Each handler is tested for:
 * - Argument validation (missing required fields)
 * - Successful dispatch / store mutation
 * - Return value shape
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

beforeEach(() => {
  vi.resetModules();
});
import { invokeHandler, createMockStore } from './handlerTestUtils';
import { assetHandlers } from '../assetHandlers';
import { materialHandlers } from '../materialHandlers';
import { performanceHandlers } from '../performanceHandlers';
import { RAW_BASE64_REFUSAL } from '@/lib/engine/textureFormatGuard';
import type { ToolCallContext } from '../types';

// ---------------------------------------------------------------------------
// performanceStore must be mocked before performanceHandlers is loaded
// ---------------------------------------------------------------------------

vi.mock('@/stores/performanceStore', () => {
  const mockSetBudget = vi.fn();
  const mockStats = {
    fps: 60,
    frameTime: 16.7,
    triangleCount: 0,
    drawCalls: 0,
    entityCount: 0,
    memoryUsage: 0,
    wasmHeapSize: 0,
    gpuMemory: 0,
  };
  return {
    usePerformanceStore: {
      getState: () => ({
        setBudget: mockSetBudget,
        stats: mockStats,
      }),
    },
  };
});

vi.mock('@/lib/materialPresets', () => ({
  getPresetById: (id: string) => {
    if (id === 'metal_rough') {
      return {
        id: 'metal_rough',
        data: {
          baseColor: [0.8, 0.8, 0.8, 1],
          metallic: 1,
          perceptualRoughness: 0.4,
        },
      };
    }
    return null;
  },
}));

// parseHandlerArgs and validators are pure functions — no mocking needed.

// ---------------------------------------------------------------------------
// assetHandlers
// ---------------------------------------------------------------------------

describe('assetHandlers — import_gltf', () => {
  it('returns error when dataBase64 is missing', async () => {
    const { result } = await invokeHandler(assetHandlers, 'import_gltf', { name: 'model.glb' });
    expect(result.success).toBe(false);
  });

  it('returns error when name is missing', async () => {
    const { result } = await invokeHandler(assetHandlers, 'import_gltf', { dataBase64: 'abc123' });
    expect(result.success).toBe(false);
  });

  it('calls store.importGltf with correct args', async () => {
    const { result, store } = await invokeHandler(assetHandlers, 'import_gltf', {
      dataBase64: 'abc123base64data',
      name: 'mymodel.glb',
    });
    expect(result.success).toBe(true);
    // Optional targetEntityId omitted → forwarded as undefined (new-root spawn path).
    expect(vi.mocked(store.importGltf)).toHaveBeenCalledWith('abc123base64data', 'mymodel.glb', undefined);
  });

  it('returns success message containing the asset name', async () => {
    const { result } = await invokeHandler(assetHandlers, 'import_gltf', {
      dataBase64: 'abc123',
      name: 'robot.glb',
    });
    expect(result.success).toBe(true);
    const data = result.result as { message: string };
    expect(data.message).toContain('robot.glb');
  });
});

describe('assetHandlers — load_texture', () => {
  // A raw body (no `data:` header) is typed by its first bytes before the
  // store is touched (#10396). 'iVBORw0KGgo=' is the PNG signature, so the
  // missing-field tests below can fail only for the field they name.
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(assetHandlers, 'load_texture', {
      dataBase64: 'iVBORw0KGgo=',
      name: 'tex.png',
      slot: 'base_color',
    });
    expect(result.success).toBe(false);
  });

  it('returns error when slot is missing', async () => {
    const { result } = await invokeHandler(assetHandlers, 'load_texture', {
      dataBase64: 'iVBORw0KGgo=',
      name: 'tex.png',
      entityId: 'ent-1',
    });
    expect(result.success).toBe(false);
  });

  it('calls store.loadTexture with all four args', async () => {
    const { result, store } = await invokeHandler(assetHandlers, 'load_texture', {
      dataBase64: 'iVBORw0KGgo=',
      name: 'albedo.png',
      entityId: 'ent-1',
      slot: 'base_color',
    });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.loadTexture)).toHaveBeenCalledWith('iVBORw0KGgo=', 'albedo.png', 'ent-1', 'base_color');
  });

  it("refuses a raw body that is neither PNG nor JPEG in the engine's sentence, before the store is touched", async () => {
    // 'texdata' is the body this suite used to send and report success for.
    // Its first bytes are neither signature, so the tool must not say
    // "Loading texture" for it, and the model needs the reason to act on.
    const { result, store } = await invokeHandler(assetHandlers, 'load_texture', {
      dataBase64: 'texdata',
      name: 'albedo.png',
      entityId: 'ent-1',
      slot: 'base_color',
    });
    expect(result).toEqual({ success: false, error: RAW_BASE64_REFUSAL });
    expect(vi.mocked(store.loadTexture)).not.toHaveBeenCalled();
  });
});

describe('assetHandlers — remove_texture', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(assetHandlers, 'remove_texture', { slot: 'base_color' });
    expect(result.success).toBe(false);
  });

  it('calls store.removeTexture with entity and slot', async () => {
    const { result, store } = await invokeHandler(assetHandlers, 'remove_texture', {
      entityId: 'ent-2',
      slot: 'normal_map',
    });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.removeTexture)).toHaveBeenCalledWith('ent-2', 'normal_map');
  });
});

describe('assetHandlers — place_asset', () => {
  it('returns error when assetId is missing', async () => {
    const { result } = await invokeHandler(assetHandlers, 'place_asset', {});
    expect(result.success).toBe(false);
  });

  it('calls store.placeAsset with the assetId', async () => {
    const { result, store } = await invokeHandler(assetHandlers, 'place_asset', { assetId: 'asset-abc' });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.placeAsset)).toHaveBeenCalledWith('asset-abc');
  });
});

describe('assetHandlers — delete_asset', () => {
  it('returns error when assetId is missing', async () => {
    const { result } = await invokeHandler(assetHandlers, 'delete_asset', {});
    expect(result.success).toBe(false);
  });

  it('calls store.deleteAsset', async () => {
    const { result, store } = await invokeHandler(assetHandlers, 'delete_asset', { assetId: 'asset-xyz' });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.deleteAsset)).toHaveBeenCalledWith('asset-xyz');
  });
});

describe('assetHandlers — list_assets', () => {
  it('returns empty list when assetRegistry is empty', async () => {
    const { result } = await invokeHandler(assetHandlers, 'list_assets', {}, { assetRegistry: {} });
    expect(result.success).toBe(true);
    const data = result.result as { assets: unknown[]; count: number };
    expect(data.assets).toEqual([]);
    expect(data.count).toBe(0);
  });

  it('returns all assets with id, name, kind, fileSize', async () => {
    const registry = {
      'asset-1': { id: 'asset-1', name: 'Tree.glb', kind: 'gltf', fileSize: 12000 },
      'asset-2': { id: 'asset-2', name: 'Grass.png', kind: 'texture', fileSize: 4096 },
    };
    const { result } = await invokeHandler(assetHandlers, 'list_assets', {}, { assetRegistry: registry });
    expect(result.success).toBe(true);
    const data = result.result as { assets: Array<{ id: string; name: string }>; count: number };
    expect(data.count).toBe(2);
    expect(data.assets).toHaveLength(2);
    expect(data.assets.map((a) => a.id).sort()).toEqual(['asset-1', 'asset-2']);
  });

  it('asset summaries include required fields', async () => {
    const registry = {
      'asset-1': { id: 'asset-1', name: 'Rock.glb', kind: 'gltf', fileSize: 8000, extraField: 'ignored' },
    };
    const { result } = await invokeHandler(assetHandlers, 'list_assets', {}, { assetRegistry: registry });
    const data = result.result as { assets: Array<Record<string, unknown>> };
    expect(data.assets[0]).toHaveProperty('id');
    expect(data.assets[0]).toHaveProperty('name');
    expect(data.assets[0]).toHaveProperty('kind');
    expect(data.assets[0]).toHaveProperty('fileSize');
  });
});

describe('assetHandlers — import_audio', () => {
  it('returns error when dataBase64 is missing', async () => {
    const { result } = await invokeHandler(assetHandlers, 'import_audio', { name: 'bgm.mp3' });
    expect(result.success).toBe(false);
  });

  it('calls store.importAudio with correct args', async () => {
    const { result, store } = await invokeHandler(assetHandlers, 'import_audio', {
      dataBase64: 'audiodata',
      name: 'bgm.mp3',
    });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.importAudio)).toHaveBeenCalledWith('audiodata', 'bgm.mp3');
  });
});

// ---------------------------------------------------------------------------
// materialHandlers
// ---------------------------------------------------------------------------

describe('materialHandlers — update_material', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(materialHandlers, 'update_material', {
      baseColor: [1, 0, 0, 1],
    });
    expect(result.success).toBe(false);
  });

  it('calls store.updateMaterial with merged material data', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'update_material', {
      entityId: 'ent-1',
      metallic: 0.8,
      perceptualRoughness: 0.2,
    });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.updateMaterial)).toHaveBeenCalledWith(
      'ent-1',
      expect.objectContaining({ metallic: 0.8, perceptualRoughness: 0.2 })
    );
  });

  it('uses existing primaryMaterial as base when available', async () => {
    const existingMat = {
      baseColor: [0.5, 0.5, 0.5, 1],
      metallic: 0.3,
      perceptualRoughness: 0.7,
      reflectance: 0.5,
      emissive: [0, 0, 0, 1],
      emissiveExposureWeight: 1,
      alphaMode: 'opaque',
      alphaCutoff: 0.5,
      doubleSided: false,
      unlit: false,
      uvOffset: [0, 0],
      uvScale: [1, 1],
      uvRotation: 0,
      parallaxDepthScale: 0.1,
      parallaxMappingMethod: 'occlusion',
      maxParallaxLayerCount: 16,
      parallaxReliefMaxSteps: 5,
      clearcoat: 0,
      clearcoatPerceptualRoughness: 0.5,
      specularTransmission: 0,
      diffuseTransmission: 0,
      ior: 1.5,
      thickness: 0,
      attenuationDistance: null,
      attenuationColor: [1, 1, 1],
    };
    const { store } = await invokeHandler(
      materialHandlers,
      'update_material',
      { entityId: 'ent-1', metallic: 1.0 },
      { primaryMaterial: existingMat }
    );
    const call = vi.mocked(store.updateMaterial).mock.calls[0];
    // base color preserved from existing material
    expect(call[1]).toMatchObject({ baseColor: [0.5, 0.5, 0.5, 1] });
    // override applied
    expect(call[1]).toMatchObject({ metallic: 1.0 });
  });

  it('does not copy a prototype-key material field into the merged store payload', async () => {
    const args = JSON.parse('{"entityId":"ent-1","metallic":0.4,"__proto__":{"polluted":true}}');
    const { result, store } = await invokeHandler(materialHandlers, 'update_material', args);
    const material = vi.mocked(store.updateMaterial).mock.calls[0][1] as object;

    expect(result.success).toBe(true);
    expect(Object.getPrototypeOf(material)).toBe(Object.prototype);
    expect((material as Record<string, unknown>).polluted).toBeUndefined();
    expect((material as Record<string, unknown>).metallic).toBe(0.4);
  });
});

describe('materialHandlers — apply_material_preset', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(materialHandlers, 'apply_material_preset', {
      presetId: 'metal_rough',
    });
    expect(result.success).toBe(false);
  });

  it('returns error when presetId is missing', async () => {
    const { result } = await invokeHandler(materialHandlers, 'apply_material_preset', {
      entityId: 'ent-1',
    });
    expect(result.success).toBe(false);
  });

  it('returns error for unknown preset id', async () => {
    const { result } = await invokeHandler(materialHandlers, 'apply_material_preset', {
      entityId: 'ent-1',
      presetId: 'does_not_exist_preset',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Unknown material preset');
  });

  it('calls store.updateMaterial with preset data for known preset', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'apply_material_preset', {
      entityId: 'ent-2',
      presetId: 'metal_rough',
    });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.updateMaterial)).toHaveBeenCalledWith(
      'ent-2',
      expect.objectContaining({ metallic: 1 })
    );
  });
});

describe('materialHandlers — set_custom_shader', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(materialHandlers, 'set_custom_shader', {
      shaderType: 'dissolve',
    });
    expect(result.success).toBe(false);
  });

  it('returns error when shaderType is missing', async () => {
    const { result } = await invokeHandler(materialHandlers, 'set_custom_shader', {
      entityId: 'ent-1',
    });
    expect(result.success).toBe(false);
  });

  it('calls store.updateShaderEffect with shaderType and extra params', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'set_custom_shader', {
      entityId: 'ent-3',
      shaderType: 'hologram',
      intensity: 0.8,
    });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.updateShaderEffect)).toHaveBeenCalledWith(
      'ent-3',
      expect.objectContaining({ shaderType: 'hologram' })
    );
  });
});

describe('materialHandlers — remove_custom_shader', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(materialHandlers, 'remove_custom_shader', {});
    expect(result.success).toBe(false);
  });

  it('calls store.removeShaderEffect', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'remove_custom_shader', {
      entityId: 'ent-4',
    });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.removeShaderEffect)).toHaveBeenCalledWith('ent-4');
  });
});

describe('materialHandlers — list_shaders', () => {
  it('returns a list of shaders with type, name, description', async () => {
    const { result } = await invokeHandler(materialHandlers, 'list_shaders', {});
    expect(result.success).toBe(true);
    const data = result.result as { shaders: Array<{ type: string; name: string; description: string }>; count: number };
    expect(data.count).toBeGreaterThan(0);
    expect(data.shaders).toHaveLength(data.count);
    // Each entry must have the required fields
    for (const shader of data.shaders) {
      expect(shader.type).toBeDefined();
      expect(shader.name).toBeDefined();
      expect(shader.description).toBeDefined();
    }
  });

  it('includes known shader types (dissolve, hologram, toon)', async () => {
    const { result } = await invokeHandler(materialHandlers, 'list_shaders', {});
    const data = result.result as { shaders: Array<{ type: string }> };
    const types = data.shaders.map((s) => s.type);
    expect(types).toContain('dissolve');
    expect(types).toContain('hologram');
    expect(types).toContain('toon');
  });
});

describe('materialHandlers — update_light', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(materialHandlers, 'update_light', { intensity: 500 });
    expect(result.success).toBe(false);
  });

  it('calls store.updateLight with merged light data', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'update_light', {
      entityId: 'ent-5',
      intensity: 1200,
      lightType: 'directional',
    });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.updateLight)).toHaveBeenCalledWith(
      'ent-5',
      expect.objectContaining({ intensity: 1200, lightType: 'directional' })
    );
  });

  it('only merges known keys from lightInput into base', async () => {
    const { store } = await invokeHandler(materialHandlers, 'update_light', {
      entityId: 'ent-5',
      intensity: 900,
      unknownKey: 'should_be_ignored',
    });
    const call = vi.mocked(store.updateLight).mock.calls[0];
    // unknownKey is not a key of LightData, so it should be excluded
    expect(call[1]).not.toHaveProperty('unknownKey');
  });
});

describe('materialHandlers — update_ambient_light', () => {
  it('calls store.updateAmbientLight with no args (all optional)', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'update_ambient_light', {});
    expect(result.success).toBe(true);
    // Partial with no keys (all optional)
    expect(vi.mocked(store.updateAmbientLight)).toHaveBeenCalledWith({});
  });

  it('passes color when provided', async () => {
    const { store } = await invokeHandler(materialHandlers, 'update_ambient_light', {
      color: [0.2, 0.2, 0.2],
    });
    expect(vi.mocked(store.updateAmbientLight)).toHaveBeenCalledWith(
      expect.objectContaining({ color: [0.2, 0.2, 0.2] })
    );
  });

  it('passes brightness when provided', async () => {
    const { store } = await invokeHandler(materialHandlers, 'update_ambient_light', {
      brightness: 0.5,
    });
    expect(vi.mocked(store.updateAmbientLight)).toHaveBeenCalledWith(
      expect.objectContaining({ brightness: 0.5 })
    );
  });
});

describe('materialHandlers — set_skybox', () => {
  it('calls store.setSkybox when preset is provided', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'set_skybox', { preset: 'sunset' });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.setSkybox)).toHaveBeenCalledWith('sunset');
  });

  it('changes the light of the sky without a preset', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'set_skybox', { brightness: 2000, rotation: 90 });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.setSkybox)).not.toHaveBeenCalled();
    expect(vi.mocked(store.updateSkybox)).toHaveBeenCalledWith({ brightness: 2000, rotation: 90 });
  });
});

describe('materialHandlers — remove_skybox', () => {
  it('calls store.removeSkybox', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'remove_skybox', {});
    expect(result.success).toBe(true);
    expect(vi.mocked(store.removeSkybox)).toHaveBeenCalled();
  });
});

describe('materialHandlers — get_post_processing', () => {
  it('returns null when no post-processing is configured', async () => {
    const { result } = await invokeHandler(materialHandlers, 'get_post_processing', {}, {
      postProcessing: null,
    });
    expect(result.success).toBe(true);
    expect(result.result).toBeNull();
  });

  it('returns post-processing settings when configured', async () => {
    const ppSettings = { bloom: { enabled: true, intensity: 0.5 } };
    const { result } = await invokeHandler(materialHandlers, 'get_post_processing', {}, {
      postProcessing: ppSettings,
    });
    expect(result.success).toBe(true);
    expect(result.result).toEqual(ppSettings);
  });
});

// ---------------------------------------------------------------------------
// performanceHandlers
// ---------------------------------------------------------------------------

describe('performanceHandlers — set_entity_lod', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(performanceHandlers, 'set_entity_lod', {});
    expect(result.success).toBe(false);
  });

  it('dispatches set_lod with default distances when none provided', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['set_entity_lod'](
      { entityId: 'ent-1' },
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(true);
    expect(dispatchCommand).toHaveBeenCalledWith('set_lod', expect.objectContaining({
      entityId: 'ent-1',
      lodDistances: [20, 50, 100],
      autoGenerate: false,
      lodRatios: [0.5, 0.25, 0.1],
    }));
  });

  it('dispatches set_lod with provided lodDistances', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    await performanceHandlers['set_entity_lod'](
      { entityId: 'ent-1', lodDistances: [10, 30, 80], autoGenerate: true },
      { store, dispatchCommand } as ToolCallContext
    );
    expect(dispatchCommand).toHaveBeenCalledWith('set_lod', expect.objectContaining({
      lodDistances: [10, 30, 80],
      autoGenerate: true,
    }));
  });
});

describe('performanceHandlers — generate_lods', () => {
  it('returns error when entityId is missing', async () => {
    const { result } = await invokeHandler(performanceHandlers, 'generate_lods', {});
    expect(result.success).toBe(false);
  });

  it('dispatches generate_lods with entityId', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['generate_lods'](
      { entityId: 'ent-2' },
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(true);
    expect(dispatchCommand).toHaveBeenCalledWith('generate_lods', { entityId: 'ent-2' });
  });
});

describe('performanceHandlers — set_performance_budget', () => {
  it('succeeds with no args (all optional, uses defaults)', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['set_performance_budget'](
      {},
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(true);
    const data = result.result as { budget: { targetFps: number; maxTriangles: number } };
    expect(data.budget.targetFps).toBe(60);
    expect(data.budget.maxTriangles).toBe(500_000);
  });

  it('uses provided values, not defaults', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['set_performance_budget'](
      { maxTriangles: 200_000, targetFps: 30 },
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(true);
    const data = result.result as { budget: { maxTriangles: number; targetFps: number } };
    expect(data.budget.maxTriangles).toBe(200_000);
    expect(data.budget.targetFps).toBe(30);
    expect(dispatchCommand).toHaveBeenCalledWith('set_performance_budget', expect.objectContaining({
      maxTriangles: 200_000,
      targetFps: 30,
    }));
  });

  it('calls performanceStore.setBudget', async () => {
    const { usePerformanceStore } = await import('@/stores/performanceStore');
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    await performanceHandlers['set_performance_budget'](
      { targetFps: 45 },
      { store, dispatchCommand } as ToolCallContext
    );
    expect(usePerformanceStore.getState().setBudget).toHaveBeenCalled();
  });
});

describe('performanceHandlers — get_performance_stats', () => {
  it('dispatches get_performance_stats command', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['get_performance_stats'](
      {},
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(true);
    expect(dispatchCommand).toHaveBeenCalledWith('get_performance_stats', {});
  });

  it('returns stats from performanceStore', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['get_performance_stats'](
      {},
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(true);
    const data = result.result as { stats: { fps: number } };
    expect(data.stats.fps).toBe(60);
  });
});

describe('performanceHandlers — optimize_scene', () => {
  it('dispatches optimize_scene command', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['optimize_scene'](
      {},
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(true);
    expect(dispatchCommand).toHaveBeenCalledWith('optimize_scene', {});
  });
});

describe('performanceHandlers — set_lod_distances', () => {
  it('dispatches with default distances when none provided', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    await performanceHandlers['set_lod_distances'](
      {},
      { store, dispatchCommand } as ToolCallContext
    );
    expect(dispatchCommand).toHaveBeenCalledWith('set_lod_distances', {
      distances: [20, 50, 100],
    });
  });

  it('dispatches with provided distances', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    await performanceHandlers['set_lod_distances'](
      { distances: [5, 15, 40] },
      { store, dispatchCommand } as ToolCallContext
    );
    expect(dispatchCommand).toHaveBeenCalledWith('set_lod_distances', {
      distances: [5, 15, 40],
    });
  });
});

describe('performanceHandlers — set_simplification_backend', () => {
  it('returns error when backend field is missing', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['set_simplification_backend'](
      {},
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(false);
  });

  it('returns error for invalid backend value', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['set_simplification_backend'](
      { backend: 'invalid' },
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(false);
  });

  it('dispatches set_simplification_backend with qem backend', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    const result = await performanceHandlers['set_simplification_backend'](
      { backend: 'qem' },
      { store, dispatchCommand } as ToolCallContext
    );
    expect(result.success).toBe(true);
    expect(dispatchCommand).toHaveBeenCalledWith('set_simplification_backend', { backend: 'qem' });
  });

  it('dispatches set_simplification_backend with fast backend', async () => {
    const store = createMockStore();
    const dispatchCommand = vi.fn();
    await performanceHandlers['set_simplification_backend'](
      { backend: 'fast' },
      { store, dispatchCommand } as ToolCallContext
    );
    expect(dispatchCommand).toHaveBeenCalledWith('set_simplification_backend', { backend: 'fast' });
  });
});

// Partial engine snapshots must not restrict the declared field vocabulary.
describe('materialHandlers — partial snapshot updates', () => {

  it('adds material fields missing from a partial engine snapshot', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'update_material',
      { entityId: 'ent-1', clearcoat: 0.7, attenuationDistance: null, uvScale: [2, 3] },
      { primaryMaterial: { metallic: 0.2 } });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.updateMaterial)).toHaveBeenCalledWith('ent-1',
      { metallic: 0.2, clearcoat: 0.7, attenuationDistance: null, uvScale: [2, 3] });
  });

  it('adds optional textures absent from the material defaults', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'update_material',
      { entityId: 'ent-1', baseColorTexture: 'base.png', clearcoatNormalTexture: 'coat.png' });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.updateMaterial).mock.calls[0][1]).toMatchObject(
      { baseColorTexture: 'base.png', clearcoatNormalTexture: 'coat.png' });
  });

  it('adds light fields missing from a partial engine snapshot', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'update_light',
      { entityId: 'ent-1', intensity: 900, shadowsEnabled: true },
      { primaryLight: { lightType: 'point' } });
    expect(result.success).toBe(true);
    expect(vi.mocked(store.updateLight)).toHaveBeenCalledWith('ent-1',
      { lightType: 'point', intensity: 900, shadowsEnabled: true });
  });

  it.each(['update_material', 'update_light'])('rejects prototype and unknown update keys for %s', async (handler) => {
    const args = JSON.parse('{"entityId":"ent-1","__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","unknownField":"bad"}');
    const { result, store } = await invokeHandler(materialHandlers, handler, args);
    const update = handler === 'update_material' ? store.updateMaterial : store.updateLight;
    const payload = vi.mocked(update).mock.calls[0][1];
    expect(result.success).toBe(true);
    expect(Object.getPrototypeOf(payload)).toBe(Object.prototype);
    for (const key of ['__proto__', 'constructor', 'prototype', 'unknownField']) {
      expect(Object.hasOwn(payload, key)).toBe(false);
    }
    expect((payload as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });

});

// #10267: the engine refuses an attenuationDistance it would not store as
// written (is_valid_attenuation_distance: finite and >= 0 after f32
// narrowing; infinity is null) and drops the WHOLE update. The handler must
// refuse it first, or the store writes it optimistically and the assistant
// reports a success the engine never applied.
describe('materialHandlers — update_material attenuationDistance', () => {
  const refusal = (shown: string) =>
    `attenuationDistance must be a finite number >= 0, got ${shown}; send null for infinity`;

  it.each([
    [-1, '-1'],
    [-0.5, '-0.5'],
    [Number.NaN, 'NaN'],
    [Number.POSITIVE_INFINITY, 'Infinity'],
    [Number.NEGATIVE_INFINITY, '-Infinity'],
    // Finite in JS, `inf` once the engine narrows it to f32.
    [1e300, '1e+300'],
    [3.5e38, '3.5e+38'],
    ['10', '"10"'],
    [true, 'true'],
    [[1], '[1]'],
    [{}, '{}'],
  ])('refuses %s before touching the store', async (value, shown) => {
    const { result, store } = await invokeHandler(materialHandlers, 'update_material', {
      entityId: 'ent-1',
      metallic: 0.9,
      attenuationDistance: value,
    });
    expect(result).toEqual({ success: false, error: refusal(shown) });
    expect(vi.mocked(store.updateMaterial)).not.toHaveBeenCalled();
  });

  it('bounds a long refused value in the error text', async () => {
    const { result, store } = await invokeHandler(materialHandlers, 'update_material', {
      entityId: 'ent-1',
      attenuationDistance: 'x'.repeat(500),
    });
    expect(result).toEqual({ success: false, error: refusal(`"${'x'.repeat(63)}…`) });
    expect(vi.mocked(store.updateMaterial)).not.toHaveBeenCalled();
  });

  it.each([
    [0],
    [2.5],
    // f32::MAX: the largest number the engine keeps as written.
    [3.4028234663852886e38],
  ])('forwards the finite number %s', async (value) => {
    const { result, store } = await invokeHandler(materialHandlers, 'update_material', {
      entityId: 'ent-1',
      metallic: 0.9,
      attenuationDistance: value,
    });
    expect(result).toEqual({ success: true });
    expect(vi.mocked(store.updateMaterial)).toHaveBeenCalledWith(
      'ent-1',
      expect.objectContaining({ metallic: 0.9, attenuationDistance: value }),
    );
  });

  it('forwards null (infinity) over a finite current value', async () => {
    const { result, store } = await invokeHandler(
      materialHandlers,
      'update_material',
      { entityId: 'ent-1', attenuationDistance: null },
      { primaryMaterial: { attenuationDistance: 4 } },
    );
    expect(result).toEqual({ success: true });
    expect(vi.mocked(store.updateMaterial)).toHaveBeenCalledWith('ent-1', { attenuationDistance: null });
  });

  it('keeps the current value when the key is absent', async () => {
    const { result, store } = await invokeHandler(
      materialHandlers,
      'update_material',
      { entityId: 'ent-1', metallic: 0.9 },
      { primaryMaterial: { attenuationDistance: 4 } },
    );
    expect(result).toEqual({ success: true });
    expect(vi.mocked(store.updateMaterial)).toHaveBeenCalledWith('ent-1', { attenuationDistance: 4, metallic: 0.9 });
  });
});
