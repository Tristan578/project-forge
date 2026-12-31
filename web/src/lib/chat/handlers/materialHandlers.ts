/**
 * Material, lighting, shader, and environment handlers.
 */

import { z } from 'zod';
import type { ToolHandler } from './types';
import { zEntityId, zF32, zVec2, zVec3, zVec4, parseArgs } from './types';
import { changeObject, changeResult } from './objectTools';
import { omitUndefinedValues } from '@/lib/utils/omitUndefined';
import { parseHandlerArgs } from '@/lib/validation/parseArgs';
import { entityId, boundedString } from '@/lib/validation/validators';
import { getPresetById } from '@/lib/materialPresets';

/** `z.strictObject`: a misspelled value inside an effect is named, not dropped. */
const zBloom = z.strictObject({
  enabled: z.boolean().optional(),
  intensity: zF32.optional(),
  lowFrequencyBoost: zF32.optional(),
  lowFrequencyBoostCurvature: zF32.optional(),
  highPassFrequency: zF32.optional(),
  prefilterThreshold: zF32.optional(),
  prefilterThresholdSoftness: zF32.optional(),
  compositeMode: z.enum(['energy_conserving', 'additive']).optional(),
  maxMipDimension: z.number().int().positive().max(8192).optional(),
});
const zGradingSection = z.strictObject({
  saturation: zF32.optional(),
  contrast: zF32.optional(),
  gamma: zF32.optional(),
  gain: zF32.optional(),
  lift: zF32.optional(),
});
const zPostProcessing = z.object({
  bloom: zBloom.optional(),
  chromaticAberration: z.strictObject({
    enabled: z.boolean().optional(),
    intensity: zF32.optional(),
    maxSamples: z.number().int().min(1).max(64).optional(),
  }).optional(),
  colorGrading: z.strictObject({
    enabled: z.boolean().optional(),
    global: z.strictObject({
      exposure: zF32.optional(),
      temperature: zF32.optional(),
      tint: zF32.optional(),
      hue: zF32.optional(),
      postSaturation: zF32.optional(),
    }).optional(),
    shadows: zGradingSection.optional(),
    midtones: zGradingSection.optional(),
    highlights: zGradingSection.optional(),
  }).optional(),
  sharpening: z.strictObject({
    enabled: z.boolean().optional(),
    sharpeningStrength: zF32.optional(),
    denoise: z.boolean().optional(),
  }).optional(),
  ssao: z.strictObject({ quality: z.enum(['low', 'medium', 'high', 'ultra']).optional() }).nullable().optional(),
  depthOfField: z.strictObject({
    mode: z.enum(['gaussian', 'bokeh']).optional(),
    focalDistance: zF32.optional(),
    apertureFStops: zF32.optional(),
    sensorHeight: zF32.optional(),
    maxCircleOfConfusionDiameter: zF32.optional(),
    maxDepth: zF32.optional(),
  }).nullable().optional(),
  motionBlur: z.strictObject({
    shutterAngle: zF32.optional(),
    samples: z.number().int().min(1).max(64).optional(),
  }).nullable().optional(),
});

/** Longest slice of a refused value echoed back in the error text. */
const MAX_ECHOED_VALUE_CHARS = 64;

/**
 * The engine's `update_material` keeps an explicit `attenuationDistance`
 * number only when it is finite and >= 0 AFTER narrowing to f32
 * (`is_valid_attenuation_distance`, engine/src/core/material.rs); infinity is
 * spelled `null`. It refuses anything else, and refuses the WHOLE update, so a
 * value the engine will drop has to be caught here, before
 * `store.updateMaterial` writes the material optimistically and the assistant
 * reports a success the engine never applied (#10267). `Math.fround` performs
 * the same round-to-nearest narrowing as serde's f64 -> f32 cast, so `1e300`
 * (finite in JS, `inf` in the engine) is refused here as it is there.
 */
function attenuationDistanceError(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value === 'number' && value >= 0 && Number.isFinite(Math.fround(value))) {
    return null;
  }
  let shown: string;
  if (typeof value === 'number') {
    shown = String(value);
  } else {
    try {
      shown = JSON.stringify(value) ?? String(value);
    } catch {
      shown = typeof value;
    }
  }
  if (shown.length > MAX_ECHOED_VALUE_CHARS) {
    shown = `${shown.slice(0, MAX_ECHOED_VALUE_CHARS)}…`;
  }
  return `attenuationDistance must be a finite number >= 0, got ${shown}; send null for infinity`;
}

/** The engine keeps the strength of the light from the sky and does not draw it yet (#9835). */
function skyLightAnswer(iblIntensity: number | undefined) {
  if (iblIntensity === undefined) return { success: true };
  return { success: true, result: { message: 'iblIntensity is saved, but does not light the scene yet.' } };
}

export const materialHandlers: Record<string, ToolHandler> = {
  update_material: async (args, ctx) => {
    const p = parseArgs(z.object({
      entityId: zEntityId,
      baseColor: zVec4.optional(),
      metallic: zF32.optional(),
      perceptualRoughness: zF32.optional(),
      reflectance: zF32.optional(),
      emissive: zVec4.optional(),
      emissiveExposureWeight: zF32.optional(),
      alphaMode: z.enum(['opaque', 'blend', 'mask']).optional(),
      alphaCutoff: zF32.optional(),
      doubleSided: z.boolean().optional(),
      unlit: z.boolean().optional(),
      uvOffset: zVec2.optional(),
      uvScale: zVec2.optional(),
      uvRotation: zF32.optional(),
      parallaxDepthScale: zF32.optional(),
      parallaxMappingMethod: z.enum(['occlusion', 'relief']).optional(),
      maxParallaxLayerCount: zF32.optional(),
      parallaxReliefMaxSteps: z.number().int().min(0).max(64).optional(),
      clearcoat: zF32.optional(),
      clearcoatPerceptualRoughness: zF32.optional(),
      specularTransmission: zF32.optional(),
      diffuseTransmission: zF32.optional(),
      ior: zF32.optional(),
      thickness: zF32.optional(),
      // Checked below, with the engine's own rule and its text.
      attenuationDistance: z.unknown().optional(),
      attenuationColor: zVec3.optional(),
    }), args);
    if (p.error) return p.error;
    const { entityId, ...fields } = p.data;
    if (fields.attenuationDistance !== undefined) {
      const error = attenuationDistanceError(fields.attenuationDistance);
      if (error) return { success: false, error };
    }
    // Only the given values: the engine keeps the others of this object. A material
    // completed here would carry the values of whatever is selected (#10661).
    return changeResult(await changeObject(ctx, 'update_material', entityId, omitUndefinedValues(fields), 'material'));
  },

  // Uses shared validation framework (parseHandlerArgs) instead of Zod
  apply_material_preset: async (args, { store }) => {
    const p = parseHandlerArgs(args, {
      entityId: { validate: entityId() },
      presetId: { validate: boundedString(1, 128) },
    });
    if (p.error) return p.error;
    const preset = getPresetById(p.data.presetId);
    if (!preset) {
      return { success: false, error: `Unknown material preset: ${p.data.presetId}` };
    }
    store.updateMaterial(p.data.entityId, preset.data);
    return { success: true };
  },

  set_custom_shader: async (args, { store }) => {
    const p = parseArgs(z.object({
      entityId: zEntityId,
      shaderType: z.string().min(1),
      customColor: zVec4.optional(),
      noiseScale: zF32.optional(),
      emissionStrength: zF32.optional(),
      dissolveThreshold: zF32.optional(),
      dissolveEdgeWidth: zF32.optional(),
      scanLineFrequency: zF32.optional(),
      scanLineSpeed: zF32.optional(),
      scrollSpeed: zVec2.optional(),
      distortionStrength: zF32.optional(),
      toonBands: z.number().int().positive().optional(),
      fresnelPower: zF32.optional(),
    }), args);
    if (p.error) return p.error;
    const { entityId: _entityId, ...params } = p.data;
    store.updateShaderEffect(p.data.entityId, omitUndefinedValues(params));
    return { success: true, result: { message: `Applied ${p.data.shaderType} shader to ${p.data.entityId}` } };
  },

  remove_custom_shader: async (args, { store }) => {
    const p = parseArgs(z.object({ entityId: zEntityId }), args);
    if (p.error) return p.error;
    store.removeShaderEffect(p.data.entityId);
    return { success: true, result: { message: `Removed custom shader from ${p.data.entityId}` } };
  },

  list_shaders: async (_args, _ctx) => {
    const shaders = [
      { type: 'dissolve', name: 'Dissolve', description: 'Dissolve / burn away effect with glowing edges' },
      { type: 'hologram', name: 'Hologram', description: 'Holographic scan lines with transparency' },
      { type: 'force_field', name: 'Force Field', description: 'Energy shield with Fresnel glow and noise' },
      { type: 'lava_flow', name: 'Lava / Flow', description: 'Flowing liquid with scrolling UVs and distortion' },
      { type: 'toon', name: 'Toon', description: 'Cel-shaded cartoon bands' },
      { type: 'fresnel_glow', name: 'Fresnel Glow', description: 'Rim lighting glow effect' },
    ];
    return { success: true, result: { shaders, count: shaders.length } };
  },

  update_light: async (args, ctx) => {
    const p = parseArgs(z.object({
      entityId: zEntityId,
      color: zVec3.optional(),
      intensity: zF32.optional(),
      shadowsEnabled: z.boolean().optional(),
      shadowDepthBias: zF32.optional(),
      shadowNormalBias: zF32.optional(),
      range: zF32.optional(),
      radius: zF32.optional(),
      innerAngle: zF32.optional(),
      outerAngle: zF32.optional(),
    }), args);
    if (p.error) return p.error;
    const { entityId, ...fields } = p.data;
    const change = await changeObject(ctx, 'update_light', entityId, omitUndefinedValues(fields), 'light');
    // The engine changes a light in Edit mode only, and keeps the change until then.
    return changeResult(change, ctx.store.engineMode === 'edit' ? undefined : { message: 'The game is running. The light changes when it stops.' });
  },

  update_ambient_light: async (args, { store }) => {
    const p = parseArgs(z.object({ color: zVec3.optional(), brightness: zF32.optional() }), args);
    if (p.error) return p.error;
    const partial: Record<string, unknown> = {};
    if (p.data.color !== undefined) partial.color = p.data.color;
    if (p.data.brightness !== undefined) partial.brightness = p.data.brightness;
    store.updateAmbientLight(partial);
    return { success: true };
  },

  update_environment: async (args, { store }) => {
    const p = parseArgs(z.object({
      clearColor: zVec3.optional(),
      fogEnabled: z.boolean().optional(),
      fogColor: zVec3.optional(),
      fogStart: zF32.optional(),
      fogEnd: zF32.optional(),
      skyboxBrightness: zF32.optional(),
      iblIntensity: zF32.optional(),
      iblRotationDegrees: zF32.optional(),
    }), args);
    if (p.error) return p.error;
    store.updateEnvironment(omitUndefinedValues(p.data));
    return skyLightAnswer(p.data.iblIntensity);
  },

  set_skybox: async (args, { store }) => {
    const p = parseArgs(z.object({
      preset: z.string().min(1).optional(),
      brightness: zF32.optional(),
      iblIntensity: zF32.optional(),
      rotation: zF32.optional(),
    }), args);
    if (p.error) return p.error;
    const { preset, brightness, iblIntensity, rotation } = p.data;
    const changes = omitUndefinedValues({ brightness, iblIntensity, rotation });
    const hasChanges = Object.keys(changes).length > 0;
    if (!preset && !hasChanges) {
      return { success: false, error: 'Nothing to change: give a preset, brightness, iblIntensity or rotation.' };
    }
    if (preset) store.setSkybox(preset);
    if (hasChanges) store.updateSkybox(changes);
    return skyLightAnswer(iblIntensity);
  },

  remove_skybox: async (_args, { store }) => {
    store.removeSkybox();
    return { success: true };
  },

  update_skybox: async (args, { store }) => {
    const p = parseArgs(z.object({ brightness: zF32.optional(), iblIntensity: zF32.optional(), rotation: zF32.optional() }), args);
    if (p.error) return p.error;
    store.updateSkybox(p.data);
    return skyLightAnswer(p.data.iblIntensity);
  },

  set_custom_skybox: async (args, { store }) => {
    const p = parseArgs(z.object({ assetId: z.string().min(1), dataBase64: z.string().min(1) }), args);
    if (p.error) return p.error;
    store.setCustomSkybox(p.data.assetId, p.data.dataBase64);
    return { success: true };
  },

  update_post_processing: async (args, ctx) => {
    const p = parseArgs(zPostProcessing, args);
    if (p.error) return p.error;
    // The engine keeps the values that are not given, and answers with an event.
    const response = ctx.dispatchCommand('update_post_processing', p.data);
    if (response && !response.success) return { success: false, error: response.error ?? 'The engine refused the change.' };
    return { success: true };
  },

  get_post_processing: async (_args, { store }) => {
    return { success: true, result: store.postProcessing };
  },
};
