import { ARRANGEMENT_SCENE_DATA_KEY } from '@/lib/music/arrangementTypes';
import { bundleScripts } from './scriptBundler';
import { generateGameHTML, type GameTemplateOptions, type EmbeddedWasmData } from './gameTemplate';
import { useEditorStore, type ScriptData } from '@/stores/editorStore';
import {
  SCENE_EXPORTED_EVENT,
  isSceneExportResponseFor,
  newSceneExportRequestId,
  type SceneExportedDetail,
} from '@/lib/engine/sceneExportWire';
import { exportAsZip, type ZipExportOptions } from './zipExporter';
import type { LoadingScreenConfig } from './loadingScreen';
import type { ExportFormat, ExportPreset } from './presets';
import type { CompressionConfig } from './textureCompression';
import { loadPrefabInstances, stagePrefabInstancesForExport, discardStagedPrefabInstancesForExport } from '@/lib/prefabs/prefabStore';

export interface ExportOptions {
  title: string;
  mode: ExportFormat;
  resolution: GameTemplateOptions['resolution'];
  bgColor: string;
  includeDebug: boolean;
  preset?: ExportPreset | undefined;
  customLoadingScreen?: LoadingScreenConfig | undefined;
  orientationLock?: 'landscape' | 'portrait' | 'none' | undefined;
  textureCompressionConfig?: CompressionConfig | undefined;
  signal?: AbortSignal | undefined;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError');
  }
}

export async function exportGame(options: ExportOptions): Promise<Blob> {
  const { signal } = options;
  const store = useEditorStore.getState();

  // 1. Get scene data (trigger export from engine)
  throwIfAborted(signal);
  const sceneData = await getSceneData(signal);

  // 2. Bundle scripts
  throwIfAborted(signal);
  // Those of the exported scene. During Play the store can hold newer ones (#10615).
  const sceneScripts = scriptsOf(sceneData);
  const scripts = bundleScripts(sceneScripts);

  throwIfAborted(signal);

  // 3. Get UI data
  let uiDataJson: string | undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useUIBuilderStore } = require('@/stores/uiBuilderStore');
    const uiData = useUIBuilderStore.getState().serialize();
    if (uiData && uiData.screens && uiData.screens.length > 0) {
      uiDataJson = JSON.stringify(uiData);
    }
  } catch {
    // uiBuilderStore not available yet
  }

  // 4. Get mobile touch config
  const mobileTouchConfig = store.mobileTouchConfig;
  const mobileTouchConfigJson = mobileTouchConfig?.enabled ? JSON.stringify(mobileTouchConfig) : undefined;

  throwIfAborted(signal);

  // 5. Branch based on export mode
  throwIfAborted(signal);
  if (options.mode === 'zip' || options.mode === 'pwa' || options.mode === 'embed') {
    // ZIP, PWA, or Embed export with separated assets
    const zipOptions: ZipExportOptions = {
      format: options.mode,
      includeSourceMaps: options.preset?.includeSourceMaps ?? false,
      compressTextures: options.preset?.compressTextures ?? (options.textureCompressionConfig?.format !== 'original' && options.textureCompressionConfig != null),
      textureCompressionConfig: options.textureCompressionConfig,
      customLoadingScreen: options.customLoadingScreen,
      title: options.title,
      resolution: options.resolution,
      bgColor: options.bgColor,
      includeDebug: options.includeDebug,
      orientationLock: options.orientationLock,
      projectType: store.projectType,
      signal,
    };

    return await exportAsZip(sceneData, sceneScripts, zipOptions);
  }

  // Default: Single HTML export
  // 6. Fetch WASM engine files for inlining
  throwIfAborted(signal);
  const embeddedWasm = await fetchWasmForInlining(signal);

  if (Object.keys(embeddedWasm).length === 0) {
    throw new Error(
      'Failed to fetch WASM engine files for single-HTML export. ' +
      'Ensure the engine has been built and deployed to the CDN, or use ZIP export instead.',
    );
  }

  // 7. Generate HTML with embedded WASM
  const html = generateGameHTML({
    title: options.title,
    bgColor: options.bgColor,
    resolution: options.resolution,
    sceneData: JSON.stringify(sceneData),
    scriptBundle: scripts.code,
    includeDebug: options.includeDebug,
    uiData: uiDataJson,
    mobileTouchConfig: mobileTouchConfigJson,
    embeddedWasm,
    orientationLock: options.orientationLock,
    projectType: store.projectType,
  });

  return new Blob([html], { type: 'text/html' });
}

function scriptsOf(sceneData: unknown): Record<string, ScriptData> {
  const { scripts, entities } = sceneData as {
    /** Only in the scene that `buildSceneFromStore` makes. */
    scripts?: Record<string, ScriptData>;
    entities?: { entityId: string; scriptData?: ScriptData | null }[];
  };
  if (scripts) return scripts;
  return Object.fromEntries((entities ?? []).flatMap(({ entityId, scriptData }) => (scriptData ? [[entityId, scriptData]] : [])));
}

async function getSceneData(signal?: AbortSignal): Promise<unknown> {
  // Checked BEFORE any listener is armed. `store.saveScene` below refuses while
  // a scene load stands rejected (#10056), so without this the export would sit
  // through the full 5 s timeout and then blame the engine for not responding —
  // and worse, fall through to `buildSceneFromStore()` and ship a game built
  // from a scene the engine never accepted.
  const sceneLoadError = useEditorStore.getState().sceneLoadError;
  if (sceneLoadError) {
    throw new Error(`${sceneLoadError.reason} Load the scene successfully before exporting.`);
  }
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line prefer-const -- timeoutId must be declared before cleanup but assigned after
    let timeoutId: ReturnType<typeof setTimeout>;

    // Correlation token for this export, echoed back on the event so a scene
    // someone else exported (an autosave tick, a cloud save) can't be mistaken
    // for our answer (PF-1103).
    const requestId = newSceneExportRequestId();

    const cleanup = () => {
      clearTimeout(timeoutId);
      window.removeEventListener(SCENE_EXPORTED_EVENT, handler);
      signal?.removeEventListener('abort', onAbort);
      // The success path already consumed this via `takeStagedPrefabDataForExport`
      // inside the SCENE_EXPORTED handler (a no-op discard here then); a
      // timeout/abort/pre-aborted exit never reaches that handler, so without
      // this the snapshot staged below would sit in the map for the rest
      // of the page's life (scene.FR-1 N1 — bounded further by the map's own
      // eviction cap, this closes the leak at its actual source).
      discardStagedPrefabInstancesForExport(requestId);
    };

    // Listen for the export response event
    const handler = (event: Event) => {
      const customEvent = event as CustomEvent<SceneExportedDetail>;
      if (!isSceneExportResponseFor(requestId, customEvent.detail)) return;
      cleanup();
      try {
        const sceneData = JSON.parse(customEvent.detail.json);
        // The shared export event also feeds autosave and recovery. Strip
        // editor metadata only from this consumer's parsed game-bundle copy.
        delete sceneData.prefabInstances;
        delete sceneData.prefabDefinitions;
        delete sceneData[ARRANGEMENT_SCENE_DATA_KEY];
        const uiData = injectUIData(sceneData);
        resolve(uiData);
      } catch (err) {
        console.error('[Export] Failed to parse scene data:', err);
        // The store follows the running game. Only the engine still knows the scene
        // from before Play, so there is nothing to fall back to (#10615).
        const { engineMode } = useEditorStore.getState();
        if (engineMode === 'play' || engineMode === 'paused') {
          reject(new Error('The scene could not be read while the game is running. Press Stop, then export again.'));
          return;
        }
        resolve(buildSceneFromStore());
      }
    };

    // Abort signal listener
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Export cancelled', 'AbortError'));
    };

    // Check if already aborted before setting up listeners
    if (signal?.aborted) {
      reject(new DOMException('Export cancelled', 'AbortError'));
      return;
    }

    window.addEventListener(SCENE_EXPORTED_EVENT, handler);
    signal?.addEventListener('abort', onAbort);

    // Timeout — if engine doesn't respond, reject rather than producing a
    // broken export with only entity names and no materials/physics/scripts.
    // The 5s timeout gives the engine time for large scenes (#8185).
    timeoutId = setTimeout(() => {
      cleanup();
      reject(new Error(
        'Engine did not respond to export request within 5 seconds. ' +
        'Ensure the engine is loaded and the scene is ready before exporting.',
      ));
    }, 5000);

    // Recovery and autosave consume this same response. Preserve the complete
    // editor snapshot there; the handler above removes it only from the game.
    try {
      stagePrefabInstancesForExport(requestId, loadPrefabInstances());
      const store = useEditorStore.getState();
      store.saveScene(requestId);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

function injectUIData(sceneData: unknown): unknown {
  // Dynamically import uiBuilderStore to avoid circular dependency
  const sceneObj = sceneData as Record<string, unknown>;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useUIBuilderStore } = require('@/stores/uiBuilderStore');
    const uiData = useUIBuilderStore.getState().serialize();
    sceneObj.gameUi = JSON.stringify(uiData);
  } catch {
    // uiBuilderStore not available (no UI builder phase implemented yet)
    sceneObj.gameUi = null;
  }
  return sceneObj;
}

function buildSceneFromStore(): unknown {
  // Fallback: construct scene data from Zustand store when the engine
  // export event doesn't fire. Include all store data needed to produce
  // a playable scene — not just the entity graph (#8185).
  const store = useEditorStore.getState();
  return {
    name: store.sceneName || 'Untitled Game',
    entities: store.sceneGraph,
    scripts: store.allScripts,
    ambientLight: store.ambientLight,
    environment: store.environment,
    primaryMaterial: store.primaryMaterial,
    primaryPhysics: store.primaryPhysics,
    physicsEnabled: store.physicsEnabled,
  };
}

/**
 * Fetch WASM engine files for inlining into single-HTML export.
 * Returns base64-encoded JS glue and WASM binary for each available variant.
 */
async function fetchWasmForInlining(signal?: AbortSignal): Promise<Record<string, EmbeddedWasmData>> {
  const result: Record<string, EmbeddedWasmData> = {};
  const variants = ['webgl2', 'webgpu'];

  for (const variant of variants) {
    throwIfAborted(signal);
    const runtimeBase = `/engine-pkg-${variant}-runtime/`;
    const editorBase = `/engine-pkg-${variant}/`;

    // DOM's RequestInit.signal is `AbortSignal | null` (no `| undefined`);
    // conditional spread omits the key when this function received none.
    const fetchInit: RequestInit = { ...(signal !== undefined ? { signal } : {}) };
    try {
      let jsResponse = await fetch(runtimeBase + 'forge_engine.js', fetchInit);
      if (!jsResponse.ok) jsResponse = await fetch(editorBase + 'forge_engine.js', fetchInit);

      let wasmResponse = await fetch(runtimeBase + 'forge_engine_bg.wasm', fetchInit);
      if (!wasmResponse.ok) wasmResponse = await fetch(editorBase + 'forge_engine_bg.wasm', fetchInit);

      if (jsResponse.ok && wasmResponse.ok) {
        const jsText = await jsResponse.text();
        const wasmBuffer = await wasmResponse.arrayBuffer();
        result[variant] = {
          jsBase64: arrayBufferToBase64(new TextEncoder().encode(jsText).buffer as ArrayBuffer),
          wasmBase64: arrayBufferToBase64(wasmBuffer),
        };
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      console.warn(`[Export] Could not fetch WASM for ${variant}, skipping`);
    }
  }

  return result;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
