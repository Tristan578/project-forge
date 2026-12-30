/**
 * Event handlers for materials, environment, post-processing, shaders, skybox.
 */

import { useEditorStore, type MaterialData, type EnvironmentData, type PostProcessingData } from '@/stores/editorStore';
import { castPayload, type SetFn, type GetFn } from './types';
import { applyWhenPrimary } from './primaryGate';
import { dismissToast, showPersistentError, showPersistentWarning, showWorking } from '@/lib/toast';
import { answerMeshOperation, nameSome } from '@/lib/engine/meshOperations';
import { textureApplyFailureMessage } from '@/lib/engine/textureFormatGuard';

/** One toast for the last refusal. It stays, because it says what to do. */
const MESH_REFUSAL_TOAST = 'mesh-operation-refused';
/** Up while a cut blocks the tab (#10760). */
const MESH_WORK_TOAST = 'mesh-operation-works';

/** A child of an original moved to the result and could not keep its exact shape (#10631). */
function warnReshaped(names: string): void {
  if (!names) return;
  showPersistentWarning(
    `Changed shape: ${names}. An uneven scale above had skewed it, and that cannot be kept under the new object. Undo brings the old shape back.`,
    { id: 'mesh-reshaped' },
  );
}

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

    // The engine waits a moment after this, so that the message is on the screen before a cut
    // that blocks the tab.
    case 'CSG_STARTED': {
      const payload = castPayload<{ message: string }>(data);
      console.log(`CSG started: ${payload.message}`);
      dismissToast(MESH_REFUSAL_TOAST);
      showWorking(payload.message, { id: MESH_WORK_TOAST });
      return true;
    }

    case 'CSG_COMPLETED': {
      const payload = castPayload<{ entityId: string; name: string; operation: string; reshaped?: string[]; reshapedCount?: number; requestId?: string | null }>(data);
      console.log(`CSG ${payload.operation} completed: ${payload.name} (${payload.entityId})`);
      const reshaped = nameSome(payload.reshaped ?? [], payload.reshapedCount);
      answerMeshOperation(payload.requestId, { status: 'done', name: payload.name, entityId: payload.entityId, leftOut: '', gone: 0, reshaped });
      dismissToast(MESH_REFUSAL_TOAST);
      dismissToast(MESH_WORK_TOAST);
      warnReshaped(reshaped);
      return true;
    }

    case 'TEXTURE_LOAD_ERROR': {
      // The engine accepted the texture, then could not apply it a frame
      // later (#10399). Shown, not only logged, so the person knows the
      // texture did not take; persistent like a refusal, deduped per file.
      const payload = castPayload<{ name: string; entityId: string; slot: string; reason: string }>(data);
      showPersistentError(textureApplyFailureMessage(payload.name, payload.reason), {
        id: `load_texture-failed:${payload.name}`,
      });
      return true;
    }

    case 'CSG_ERROR': {
      const payload = castPayload<{ message: string; requestId?: string | null }>(data);
      console.warn(`CSG refused: ${payload.message}`, payload.requestId ?? '');
      dismissToast(MESH_WORK_TOAST);
      // The author pressed a button and nothing changed, so say why (#10635).
      showPersistentError(payload.message, { id: MESH_REFUSAL_TOAST });
      answerMeshOperation(payload.requestId, { status: 'refused', reason: payload.message });
      return true;
    }

    case 'PROCEDURAL_MESH_CREATED': {
      const payload = castPayload<{ entityId: string; name: string; operation: string; leftOut?: string[]; leftOutCount?: number; goneCount?: number; reshaped?: string[]; reshapedCount?: number; requestId?: string | null }>(data);
      console.log(`Procedural mesh ${payload.operation} completed: ${payload.name} (${payload.entityId})`);
      const leftOut = nameSome(payload.leftOut ?? [], payload.leftOutCount);
      const reshaped = nameSome(payload.reshaped ?? [], payload.reshapedCount);
      answerMeshOperation(payload.requestId, {
        status: 'done', name: payload.name, entityId: payload.entityId, leftOut, gone: payload.goneCount ?? 0, reshaped,
      });
      dismissToast(MESH_REFUSAL_TOAST);
      if (leftOut) {
        showPersistentWarning(
          `Not combined: ${leftOut}. Lights, imported models and other objects without a shape of their own stay in the scene.`,
          { id: 'mesh-left-out' },
        );
      }
      warnReshaped(reshaped);
      return true;
    }

    case 'PROCEDURAL_MESH_ERROR': {
      const payload = castPayload<{ message: string; operation?: string; requestId?: string | null }>(data);
      if (payload.operation === 'combine') {
        console.warn(`Combine refused: ${payload.message}`);
        showPersistentError(payload.message, { id: MESH_REFUSAL_TOAST });
        answerMeshOperation(payload.requestId, { status: 'refused', reason: payload.message });
        return true;
      }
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
