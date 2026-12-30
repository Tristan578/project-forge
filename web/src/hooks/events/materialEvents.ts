/**
 * Event handlers for materials, environment, post-processing, shaders, skybox.
 */

import { useEditorStore, type MaterialData, type EnvironmentData, type PostProcessingData } from '@/stores/editorStore';
import { castPayload, type SetFn, type GetFn } from './types';
import { applyWhenPrimary } from './primaryGate';
import { settlePlacement } from '@/lib/engine/placement';
import { modelUnusable } from '@/lib/assets/projectAssets';
import { dismissToast, showInfo, showLoading, showPersistentError } from '@/lib/toast';
import { modelLoadFailureMessage, textureApplyFailureMessage } from '@/lib/engine/textureFormatGuard';
import { boundDisplayName } from '@/lib/text/boundDisplayName';

const MODELS_LOADING_TOAST = 'models-loading';

export function handleMaterialEvent(
  type: string,
  data: Record<string, unknown>,
  _set: SetFn,
  _get: GetFn
): boolean {
  switch (type) {
    /**
     * Gated on the entity: `setPrimaryMaterial` writes the inspector's editing
     * buffer, and the resync drain now emits MATERIAL_CHANGED for entities that
     * are not selected (an undo on another entity, or every component of an
     * entity being restored from a snapshot). See `applyWhenPrimary`.
     */
    case 'MATERIAL_CHANGED': {
      const payload = castPayload<MaterialData & { entityId: string }>(data);
      const { entityId: matId, ...matData } = payload;
      applyWhenPrimary(matId, () => {
        useEditorStore.getState().setPrimaryMaterial(matData as MaterialData);
      });
      return true;
    }

    case 'LIGHT_CHANGED': {
      const payload = castPayload<import('@/stores/editorStore').LightData & { entityId: string }>(data);
      const { entityId: lightId, ...lightData } = payload;
      applyWhenPrimary(lightId, () => {
        useEditorStore.getState().setPrimaryLight(lightData as import('@/stores/editorStore').LightData);
      });
      return true;
    }

    case 'AMBIENT_LIGHT_CHANGED': {
      const payload = castPayload<import('@/stores/editorStore').AmbientLightData>(data);
      useEditorStore.getState().setAmbientLight(payload);
      useEditorStore.getState().setSceneLightAmbient(payload.color, payload.brightness);
      return true;
    }

    case 'ENVIRONMENT_CHANGED': {
      const payload = castPayload<EnvironmentData>(data);
      useEditorStore.getState().setEnvironment(payload);
      return true;
    }

    case 'POST_PROCESSING_CHANGED': {
      const payload = castPayload<PostProcessingData>(data);
      useEditorStore.getState().setPostProcessing(payload);
      return true;
    }

    case 'SHADER_CHANGED': {
      const payload = castPayload<{ entityId: string; data: import('@/stores/editorStore').ShaderEffectData | null }>(data);
      applyWhenPrimary(payload.entityId, () => {
        useEditorStore.getState().setPrimaryShaderEffect(payload.data ?? null);
      });
      return true;
    }

    case 'CSG_COMPLETED': {
      const payload = castPayload<{ entityId: string; name: string; operation: string }>(data);
      console.log(`CSG ${payload.operation} completed: ${payload.name} (${payload.entityId})`);
      return true;
    }

    case 'TEXTURE_LOAD_ERROR': {
      // The engine accepted the texture, then could not apply it a frame
      // later (#10399). Shown, not only logged, so the person knows the
      // texture did not take; persistent like a refusal, deduped per file.
      const payload = castPayload<{ assetId: string | null; name: string; entityId: string; slot: string; reason: string }>(data);
      showPersistentError(textureApplyFailureMessage(payload.name, payload.reason), {
        id: `load_texture-failed:${payload.name}`,
      });
      if (payload.assetId) settlePlacement(payload.assetId, payload.reason);
      return true;
    }

    case 'MODEL_LOAD_FAILED': {
      // For an import and for a stored model alike. Every object that uses the model
      // reports it, and each import has its own id, so the notice is keyed by the name.
      const payload = castPayload<{ assetId: string; name: string; reason: string }>(data);
      showPersistentError(modelLoadFailureMessage(payload.name, payload.reason), {
        id: `model-load-failed:${payload.name}`,
      });
      modelUnusable(payload.assetId, payload.reason, payload.name);
      settlePlacement(payload.assetId, payload.reason);
      return true;
    }

    case 'MODEL_SHOWN': {
      settlePlacement(castPayload<{ assetId: string }>(data).assetId);
      return true;
    }

    // Decoding stops the page, so the engine says this first, and again after each model (#10682).
    case 'MODELS_LOADING': {
      const { left } = castPayload<{ left: number }>(data);
      if (left === 0) dismissToast(MODELS_LOADING_TOAST);
      else showLoading(`Loading ${left === 1 ? '1 model' : `${left} models`}. The editor can stand still for some seconds.`, { id: MODELS_LOADING_TOAST });
      return true;
    }

    case 'MODEL_CAMERAS_LEFT_OUT': {
      const payload = castPayload<{ name: string }>(data);
      showInfo(`The cameras in "${boundDisplayName(payload.name)}" were left out. Add a camera in the editor instead.`);
      return true;
    }

    case 'SPRITE_SHEET_LEFT_WHOLE': {
      const { name } = castPayload<{ name: string }>(data);
      showPersistentError(
        `The sprite sheet of "${boundDisplayName(name)}" was not cut into frames, because it or the scene has too many. Use fewer rows and columns.`,
        { id: `sprite-sheet-left-whole:${name}` },
      );
      return true;
    }

    case 'CSG_ERROR': {
      const payload = castPayload<{ message: string }>(data);
      console.error(`CSG error: ${payload.message}`);
      return true;
    }

    case 'PROCEDURAL_MESH_CREATED': {
      const payload = castPayload<{ entityId: string; name: string; operation: string }>(data);
      console.log(`Procedural mesh ${payload.operation} completed: ${payload.name} (${payload.entityId})`);
      return true;
    }

    case 'PROCEDURAL_MESH_ERROR': {
      const payload = castPayload<{ message: string }>(data);
      console.error(`Procedural mesh error: ${payload.message}`);
      return true;
    }

    case 'ARRAY_COMPLETED': {
      const payload = castPayload<{ count: number }>(data);
      console.log(`Array completed: ${payload.count} entities created`);
      return true;
    }

    case 'TERRAIN_CHANGED': {
      const payload = castPayload<{ entityId: string; terrainData: import('@/stores/editorStore').TerrainDataState }>(data);
      useEditorStore.getState().setTerrainData(payload.entityId, payload.terrainData);
      return true;
    }

    case 'QUALITY_CHANGED': {
      const payload = castPayload<{
        preset: string;
        msaaSamples: number;
        shadowsEnabled: boolean;
        shadowsDirectionalOnly: boolean;
        bloomEnabled: boolean;
        chromaticAberrationEnabled: boolean;
        sharpeningEnabled: boolean;
        particleDensityScale: number;
      }>(data);
      useEditorStore.getState().setQualityFromEngine(payload);
      return true;
    }

    case 'SKYBOX_UPDATED': {
      // Placeholder for skybox events (handled via environment_updated)
      return true;
    }

    case 'CUSTOM_WGSL_SOURCE_CHANGED': {
      const payload = castPayload<import('@/stores/slices/types').CustomWgslSource>(data);
      useEditorStore.getState().setCustomWgslSource(payload);
      return true;
    }

    default:
      return false;
  }
}
