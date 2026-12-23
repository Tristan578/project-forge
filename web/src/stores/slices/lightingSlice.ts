/**
 * Lighting slice - manages lights, environment, and skybox.
 */

import { StateCreator } from 'zustand';
import { ENGINE_NOT_ATTACHED, type AssetCommandResult } from './assetSlice';
import type { LightData, AmbientLightData, EnvironmentData } from './types';

export interface LightingSlice {
  primaryLight: LightData | null;
  ambientLight: AmbientLightData;
  environment: EnvironmentData;

  setPrimaryLight: (light: LightData) => void;
  updateLight: (entityId: string, light: LightData) => void;
  setAmbientLight: (data: AmbientLightData) => void;
  updateAmbientLight: (data: Partial<AmbientLightData>) => void;
  setEnvironment: (data: EnvironmentData) => void;
  updateEnvironment: (data: Partial<EnvironmentData>) => void;
  setSkybox: (preset: string) => void;
  /** @param assetId What the scene calls the image. Import one with `importSky`, which stores it too. */
  setCustomSkybox: (assetId: string, dataBase64: string) => AssetCommandResult;
  removeSkybox: () => void;
  updateSkybox: (changes: { brightness?: number | undefined; iblIntensity?: number | undefined; rotation?: number | undefined }) => void;
}

type LightingDispatcher = (command: string, payload: unknown) => { success: boolean; error?: string | undefined } | void;
let dispatchCommand: LightingDispatcher | null = null;

export function setLightingDispatcher(dispatcher: LightingDispatcher): void {
  dispatchCommand = dispatcher;
}

export const createLightingSlice: StateCreator<LightingSlice, [], [], LightingSlice> = (set, get) => ({
  primaryLight: null,
  ambientLight: { color: [1, 1, 1], brightness: 300 },
  environment: {
    skyboxBrightness: 1000,
    iblIntensity: 900,
    iblRotationDegrees: 0,
    clearColor: [0.1, 0.1, 0.12],
    fogEnabled: false,
    fogColor: [0.5, 0.5, 0.55],
    fogStart: 30,
    fogEnd: 100,
    skyboxPreset: null,
    skyboxAssetId: null,
  },

  setPrimaryLight: (light) => set({ primaryLight: light }),
  updateLight: (entityId, light) => {
    set({ primaryLight: light });
    if (dispatchCommand) dispatchCommand('update_light', { entityId, ...light });
  },
  setAmbientLight: (data) => set({ ambientLight: data }),
  updateAmbientLight: (data) => {
    const state = get();
    const updated = { ...state.ambientLight, ...data };
    set({ ambientLight: updated });
    if (dispatchCommand) dispatchCommand('update_ambient_light', data);
  },
  setEnvironment: (data) => set({ environment: data }),
  updateEnvironment: (data) => {
    const state = get();
    const updated = { ...state.environment, ...data };
    set({ environment: updated });
    if (dispatchCommand) dispatchCommand('update_environment', data);
  },
  setSkybox: (preset) => {
    if (dispatchCommand) dispatchCommand('set_skybox', { preset });
  },
  setCustomSkybox: (assetId, dataBase64) => {
    if (!dispatchCommand) return { success: false, error: ENGINE_NOT_ATTACHED };
    const response = dispatchCommand('set_custom_skybox', { assetId, dataBase64 });
    return response?.success === false
      ? { success: false, error: response.error ?? 'The engine rejected the image.' }
      : { success: true };
  },
  removeSkybox: () => {
    if (dispatchCommand) dispatchCommand('remove_skybox', {});
  },
  updateSkybox: (changes) => {
    if (dispatchCommand) dispatchCommand('update_skybox', changes);
  },
});
