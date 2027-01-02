/**
 * Shared test utilities for chat handler tests.
 */
import { vi } from 'vitest';
import { settleReparent } from '@/lib/engine/reparentResults';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';
import type { ObjectState } from '@/lib/engine/objectState';
import type { ToolCallContext, ExecutionResult } from '../types';
import { answerMeshOperation } from '@/lib/engine/meshOperations';

/** The engine takes the command and answers it on an event. The request id comes last. */
const meshOperationThatWorks = () => vi.fn((...args: unknown[]) => {
  answerMeshOperation(args.at(-1) as string, { status: 'done', name: 'Result', entityId: 'result', leftOut: '', gone: 0 });
  return { success: true };
});

/**
 * Creates a mock store with vi.fn() for all commonly used actions.
 * Override specific fields as needed per test.
 */
export function createMockStore(overrides: Record<string, unknown> = {}): ToolCallContext['store'] {
  return {
    // Selection
    selectedIds: new Set<string>(),
    primaryId: null,
    selectEntity: vi.fn(),
    setSelection: vi.fn(),
    clearSelection: vi.fn(),

    // Scene graph
    sceneGraph: { nodes: {}, rootIds: [] },

    // Transform
    updateTransform: vi.fn(),

    // Entity lifecycle
    spawnEntity: vi.fn(),
    deleteSelectedEntities: vi.fn(),
    duplicateSelectedEntity: vi.fn(),
    renameEntity: vi.fn(),
    // The tool waits for the engine's answer; this engine accepts every move.
    reparentEntity: vi.fn((_id: string, _parent: string | null, _index?: number, requestId?: string) => { settleReparent(requestId, true, null); return true; }),
    toggleVisibility: vi.fn(),

    // Gizmo
    setGizmoMode: vi.fn(),
    coordinateMode: 'world',
    toggleCoordinateMode: vi.fn(),
    toggleGrid: vi.fn(),
    setSnapSettings: vi.fn(),

    // Camera
    currentCameraPreset: 'perspective',
    setCameraPreset: vi.fn(),

    // History
    undo: vi.fn(),
    redo: vi.fn(),

    // Material
    primaryMaterial: null,
    updateMaterial: vi.fn(),
    updateShaderEffect: vi.fn(),
    removeShaderEffect: vi.fn(),

    // Light
    primaryLight: null,
    updateLight: vi.fn(),
    updateAmbientLight: vi.fn(),

    // Environment
    updateEnvironment: vi.fn(),
    setSkybox: vi.fn(),
    removeSkybox: vi.fn(),
    updateSkybox: vi.fn(),
    updatePostProcessing: vi.fn(),
    postProcessing: null,

    // Physics
    primaryPhysics: null,
    physicsEnabled: false,
    updatePhysics: vi.fn(),
    togglePhysics: vi.fn(),
    toggleDebugPhysics: vi.fn(),
    primaryJoint: null,
    createJoint: vi.fn(),
    updateJoint: vi.fn(),
    removeJoint: vi.fn(),

    // Audio
    entityAudio: {},
    audioBuses: [],
    audioSnapshots: {},
    setAdaptiveMusicIntensity: vi.fn(),
    setCurrentMusicSegment: vi.fn(),
    updateAudioBus: vi.fn(),
    setBusEffects: vi.fn(),
    saveAudioSnapshot: vi.fn(),
    loadAudioSnapshot: vi.fn(),
    deleteAudioSnapshot: vi.fn(),
    listAudioSnapshots: vi.fn().mockReturnValue([]),

    // Animation
    primaryAnimation: null,
    primaryAnimationClip: null,

    // Scripts
    allScripts: {},
    primaryScript: null,

    // Game
    allGameComponents: {},
    allGameCameras: {},
    activeGameCameraId: null,
    addGameComponent: vi.fn(),
    updateGameComponent: vi.fn(),
    removeGameComponent: vi.fn(),
    setGameCamera: vi.fn(),
    setActiveGameCamera: vi.fn(),
    cameraShake: vi.fn(),

    // Sprites
    sprites: {},
    physics2d: {},
    tilemaps: {},
    skeletons2d: {},

    // Scene
    sceneName: 'Untitled',
    sceneModified: false,
    cloudModified: false,
    scenes: [],
    activeSceneId: null,
    saveScene: vi.fn(),
    // Defaults to an accepted load — `restore_checkpoint` now reads this
    // return value to tell a rejected engine load apart from a successful
    // one (scene.FR-3.OP-02's #9813 fix), and every other suite here mocks
    // an engine that always accepts.
    loadScene: vi.fn(() => true),
    newScene: vi.fn(),
    // Read by the `new_scene`, `switch_scene` and `create_scene_from_description`
    // handlers right after a `false` from `newScene` to name its cause
    // (#10202 review). `null` reads as the engine refusing, which is what
    // every pre-existing `newScene: vi.fn(() => false)` here means.
    newSceneRefusal: vi.fn(() => null),
    // Read by `load_scene` and `switch_scene` right after a `false` from
    // `loadScene` to name its cause. `null` reads as no engine attached.
    sceneLoadRefusal: vi.fn(() => null),
    setScenes: vi.fn(),
    startSceneTransition: vi.fn().mockResolvedValue(undefined),
    setDefaultTransition: vi.fn(),
    loadTemplate: vi.fn().mockResolvedValue({ success: true, entityCount: 0, skippedEntityIds: [] }),

    // Input
    inputBindings: [],
    inputPreset: 'wasd',
    setInputBinding: vi.fn(),
    removeInputBinding: vi.fn(),
    setInputPreset: vi.fn(),

    // Quality
    qualityPreset: 'medium',
    setQualityPreset: vi.fn(),

    // Terrain
    terrainData: {},
    // Returns an id: `spawnTerrain` yields `undefined` only when the engine has
    // not finished loading, and the handler now reports that as a failure. A
    // bare `vi.fn()` here would model a dead engine in every test that did not
    // opt into it. Tests covering the not-ready path override this explicitly.
    spawnTerrain: vi.fn(() => 'terrain-1'),
    updateTerrain: vi.fn(),
    sculptTerrain: vi.fn(),

    // CSG / Procedural
    csgUnion: meshOperationThatWorks(),
    csgSubtract: meshOperationThatWorks(),
    csgIntersect: meshOperationThatWorks(),
    extrudeShape: vi.fn(),
    latheShape: vi.fn(),
    arrayEntity: vi.fn(),
    combineMeshes: meshOperationThatWorks(),

    // Particle
    primaryParticle: null,
    particleEnabled: false,
    setParticle: vi.fn(),
    removeParticle: vi.fn(),
    toggleParticle: vi.fn(),
    setParticlePreset: vi.fn(),
    playParticle: vi.fn(),
    stopParticle: vi.fn(),
    burstParticle: vi.fn(),

    // Animation actions
    playAnimation: vi.fn(),
    pauseAnimation: vi.fn(),
    resumeAnimation: vi.fn(),
    stopAnimation: vi.fn(),
    seekAnimation: vi.fn(),
    setAnimationSpeed: vi.fn(),
    setAnimationLoop: vi.fn(),
    setAnimationBlendWeight: vi.fn(),
    setClipSpeed: vi.fn(),
    createAnimationClip: vi.fn(),
    addClipKeyframe: vi.fn(),
    removeClipKeyframe: vi.fn(),
    updateClipKeyframe: vi.fn(),
    setClipProperty: vi.fn(),
    previewClip: vi.fn(),
    removeAnimationClip: vi.fn(),

    // Edit mode
    enterEditMode: vi.fn(),
    exitEditMode: vi.fn(),
    setSelectionMode: vi.fn(),
    performMeshOperation: vi.fn(),
    recalcNormals: vi.fn(),

    // Transform (primary)
    primaryTransform: null,

    // Asset
    assetRegistry: {},
    importGltf: vi.fn(),
    loadTexture: vi.fn(),
    removeTexture: vi.fn(),
    placeAsset: vi.fn(),
    deleteAsset: vi.fn(),
    importAudio: vi.fn(),

    // Export
    isExporting: false,
    engineMode: 'edit',
    setExporting: vi.fn(),

    // Runtime mode
    play: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),

    // Custom skybox
    setCustomSkybox: vi.fn(),

    ...overrides,
  } as unknown as ToolCallContext['store'];
}

/** Real wire shape for a synthetic performance response. Request correlation is mandatory. */
export function answerPerformanceRequest(payload: unknown): void {
  offerEngineAnswer('PERFORMANCE_STATS', {
    ...(payload as { requestId: string }),
    metricsAvailable: true,
    fps: 60, frameTimeMs: 16.67, entityCount: 20, triangleCount: 50_000,
    drawCallEstimate: 100, wasmHeapBytes: 1024, meshMemoryBytes: 1024 * 1024,
  });
}

/**
 * A dispatcher that answers `get_object_state` and `get_performance_stats` as the engine does.
 *
 * An object that `objects` does not name has what the store says of the selected one, and a
 * material, a light and physics, so that a test of another matter need not list them.
 */
export function fakeEngine(
  store: ToolCallContext['store'],
  objects: Record<string, Partial<ObjectState> | null> = {},
  response?: { success: boolean; error?: string } | undefined,
) {
  return vi.fn((command: string, payload: unknown) => {
    if (command === 'get_performance_stats') answerPerformanceRequest(payload);
    if (command !== 'get_object_state') return response;
    const { entityId, requestId } = payload as { entityId: string; requestId: string };
    const known = Object.hasOwn(objects, entityId) ? objects[entityId] : {
      transform: store.primaryTransform,
      material: store.primaryMaterial ?? {},
      light: store.primaryLight ?? {},
      physics: store.primaryPhysics ?? null,
      physicsEnabled: store.physicsEnabled || store.engineMode === 'play',
      physics2dEnabled: true,
      joint: store.primaryJoint ?? null,
      particle: store.primaryParticle ?? null,
      particleEnabled: store.particleEnabled ?? false,
      script: store.primaryScript ?? null,
      animation: store.primaryAnimation ?? null,
      animationClip: store.primaryAnimationClip ?? null,
    };
    offerEngineAnswer('OBJECT_STATE', { entityId, requestId, found: known !== null, ...known });
    return { success: true };
  });
}

/**
 * Convenience wrapper to invoke a handler with mock context.
 */
export async function invokeHandler(
  handlers: Record<string, (args: Record<string, unknown>, ctx: ToolCallContext) => Promise<ExecutionResult>>,
  name: string,
  args: Record<string, unknown> = {},
  storeOverrides: Record<string, unknown> = {},
  options: {
    /**
     * What the mocked engine dispatcher answers. Omitted, it answers nothing
     * (`undefined`), as it always has; a handler that reads the engine's
     * `CommandResponse` (the simulation-clock tools, #10007) is driven with an
     * explicit acceptance or refusal here.
     */
    dispatchResponse?: { success: boolean; error?: string } | undefined;
    /** What the engine's objects have, by id; null for one that does not exist. */
    objects?: Record<string, Partial<ObjectState> | null> | undefined;
  } = {},
): Promise<{
  result: ExecutionResult;
  store: ToolCallContext['store'];
  dispatchCommand: ReturnType<typeof vi.fn>;
}> {
  // A tool that reads one object and gets no id reads the selected one. The `primary*`
  // values in `storeOverrides` are what the fake engine says that it has.
  const store = createMockStore({ ...(/^(get_(?!selection)|list_)/.test(name) && { primaryId: 'selected' }),
    // Without physics the tool sends nothing.
    ...(name === 'update_physics' && { primaryPhysics: {} }), ...storeOverrides });
  // Returned as well as passed: handlers that dispatch straight to the engine
  // (e.g. `update_physics`, whose payload IS its behaviour) have nothing
  // observable on the store, so a suite that can only see `store` would have to
  // assert on nothing at all.
  const dispatchCommand = fakeEngine(store, options.objects, options.dispatchResponse);
  const result = await handlers[name](args, { store, dispatchCommand });
  return { result, store, dispatchCommand };
}
