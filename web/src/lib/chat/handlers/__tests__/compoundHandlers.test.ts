/**
 * Tests for compoundHandlers — 8 multi-step AI compound tools.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMockStore, fakeEngine } from './handlerTestUtils';
import { compoundHandlers } from '../compoundHandlers';
import { generationHandlers } from '../generationHandlers';
import type { ToolCallContext, ExecutionResult } from '../types';
import { EngineDispatchThrewError, ENGINE_THREW_RELOAD_GUIDANCE } from '@/lib/scenes/engineDispatchThrew';

// Capture jobs registered by the REAL generate_texture handler so the compound
// flow can be exercised end-to-end against the handler that actually consumes
// the dispatched payload (rather than asserting only against a vi.fn mock).
const mockAddJob = vi.fn();
vi.mock('@/stores/generationStore', () => ({
  useGenerationStore: { getState: () => ({ addJob: mockAddJob }) },
}));

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockGetPresetById = vi.fn();
const mockBuildEntityIndex = vi.fn();
const mockFindEntityByName = vi.fn();

// #9117: real providers module with `getCapabilityUnavailability` wrapped so
// one describe can bypass the static music gate and keep the dispatch branch
// pinned while music is declared unavailable.
vi.mock('@/lib/config/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config/providers')>();
  return { ...actual, getCapabilityUnavailability: vi.fn(actual.getCapabilityUnavailability) };
});
import { getCapabilityUnavailability } from '@/lib/config/providers';

vi.mock('@/lib/materialPresets', () => ({
  getPresetById: (...args: unknown[]) => mockGetPresetById(...args),
}));

vi.mock('@/lib/engine/entityIndex', () => ({
  buildEntityIndex: (...args: unknown[]) => mockBuildEntityIndex(...args),
  findEntityByName: (...args: unknown[]) => mockFindEntityByName(...args),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSceneNode(overrides: Record<string, unknown> = {}) {
  return {
    entityId: 'e1',
    name: 'Cube',
    visible: true,
    parentId: null,
    children: [],
    components: ['Mesh3d'],
    ...overrides,
  };
}

function makeStore(overrides: Record<string, unknown> = {}) {
  return createMockStore({
    environment: {
      clearColor: [0, 0, 0],
      fogEnabled: false,
      skyboxPreset: null,
    },
    ambientLight: { color: [1, 1, 1], brightness: 1 },
    allGameComponents: {},
    setScript: vi.fn(),
    importGltf: vi.fn(),
    loadTexture: vi.fn(),
    removeTexture: vi.fn(),
    placeAsset: vi.fn(),
    deleteAsset: vi.fn(),
    importAudio: vi.fn(),
    ...overrides,
  });
}

async function invoke(
  name: string,
  args: Record<string, unknown> = {},
  storeOverrides: Record<string, unknown> = {},
): Promise<{ result: ExecutionResult; store: ToolCallContext['store']; dispatchCommand: ReturnType<typeof vi.fn> }> {
  const store = makeStore(storeOverrides);
  const dispatchCommand = fakeEngine(store);
  const result = await compoundHandlers[name](args, { store, dispatchCommand });
  return { result, store, dispatchCommand };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetPresetById.mockReturnValue(null);
  mockBuildEntityIndex.mockReturnValue({ byName: new Map(), byComponent: new Map() });
  mockFindEntityByName.mockReturnValue(null);
});

// ===========================================================================
// describe_scene
// ===========================================================================

describe('compoundHandlers', () => {
  describe('describe_scene', () => {
    it('returns summary when detail is "summary"', async () => {
      const node = makeSceneNode();
      const { result } = await invoke('describe_scene', { detail: 'summary' }, {
        sceneGraph: { nodes: { e1: node }, rootIds: ['e1'] },
        sceneName: 'TestScene',
        engineMode: 'edit',
        physicsEnabled: true,
        allScripts: { e1: 'code' },
      });

      expect(result.success).toBe(true);
      const data = result.result as Record<string, unknown>;
      expect(data.entityCount).toBe(1);
      expect(data.sceneName).toBe('TestScene');
      expect(data.hasPhysics).toBe(true);
      expect(data.hasScripts).toBe(true);
      expect((data.summary as string)).toContain('1 entities');
    });

    it('returns standard detail by default', async () => {
      const node = makeSceneNode({ entityId: 'e1', name: 'Player', components: ['Mesh3d', 'Physics'] });
      const { result } = await invoke('describe_scene', {}, {
        sceneGraph: { nodes: { e1: node }, rootIds: ['e1'] },
        allScripts: {},
        allGameComponents: {},
        environment: { clearColor: [0, 0, 0], fogEnabled: false, skyboxPreset: 'sunset' },
        ambientLight: { color: [1, 1, 1], brightness: 1 },
        inputPreset: 'wasd',
        engineMode: 'edit',
      });

      expect(result.success).toBe(true);
      const data = result.result as Record<string, unknown>;
      const entities = data.entities as Array<Record<string, unknown>>;
      expect(entities).toHaveLength(1);
      expect(entities[0].name).toBe('Player');
      expect(entities[0].hasPhysics).toBe(true);
    });

    it('returns full detail when requested', async () => {
      const node = makeSceneNode({ components: ['Mesh3d', 'Particle'] });
      const { result } = await invoke('describe_scene', { detail: 'full' }, {
        sceneGraph: { nodes: { e1: node }, rootIds: ['e1'] },
        allScripts: {},
        allGameComponents: {},
        environment: { clearColor: [0, 0, 0], fogEnabled: false },
        ambientLight: { color: [1, 1, 1], brightness: 1 },
        inputBindings: [],
        inputPreset: 'wasd',
        audioBuses: [],
        scenes: [],
        engineMode: 'edit',
        postProcessing: null,
      });

      expect(result.success).toBe(true);
      const data = result.result as Record<string, unknown>;
      const entities = data.entities as Array<Record<string, unknown>>;
      expect(entities[0].hasParticles).toBe(true);
      expect(data.inputBindings).toBeDefined();
    });

    it('filters by entity IDs when filterEntityIds provided', async () => {
      const node1 = makeSceneNode({ entityId: 'e1', name: 'A' });
      const node2 = makeSceneNode({ entityId: 'e2', name: 'B' });
      const { result } = await invoke('describe_scene', { detail: 'summary', filterEntityIds: ['e1'] }, {
        sceneGraph: { nodes: { e1: node1, e2: node2 }, rootIds: ['e1', 'e2'] },
        sceneName: 'Test',
        engineMode: 'edit',
        physicsEnabled: false,
        allScripts: {},
      });

      const data = result.result as Record<string, unknown>;
      expect(data.entityCount).toBe(1);
    });

    it('returns empty entities for empty scene graph', async () => {
      const { result } = await invoke('describe_scene', { detail: 'summary' }, {
        sceneGraph: { nodes: {}, rootIds: [] },
        sceneName: 'Empty',
        engineMode: 'edit',
        physicsEnabled: false,
        allScripts: {},
      });

      const data = result.result as Record<string, unknown>;
      expect(data.entityCount).toBe(0);
    });
  });

  // ===========================================================================
  // analyze_gameplay
  // ===========================================================================

  describe('analyze_gameplay', () => {
    it('returns empty analysis for empty scene', async () => {
      const { result } = await invoke('analyze_gameplay', {}, {
        sceneGraph: { nodes: {}, rootIds: [] },
        allGameComponents: {},
        allScripts: {},
        inputBindings: [],
        physicsEnabled: false,
        environment: { fogEnabled: false },
      });

      expect(result.success).toBe(true);
      const analysis = result.result as Record<string, unknown>;
      expect(analysis.entityCount).toBe(0);
      expect((analysis.mechanics as string[])).toEqual([]);
    });

    it('detects player character from character_controller component', async () => {
      const node = makeSceneNode({ entityId: 'p1', name: 'Hero', components: ['Mesh3d'] });
      const { result } = await invoke('analyze_gameplay', {}, {
        sceneGraph: { nodes: { p1: node }, rootIds: ['p1'] },
        allGameComponents: { p1: [{ type: 'characterController' }] },
        allScripts: {},
        inputBindings: [{ actionName: 'jump' }],
        physicsEnabled: true,
        environment: { fogEnabled: false },
      });

      const analysis = result.result as Record<string, unknown>;
      expect((analysis.mechanics as string[])).toContain('player_character');
      expect((analysis.mechanics as string[])).toContain('input_system');
      expect((analysis.mechanics as string[])).toContain('physics');
    });

    it('flags missing player character as issue', async () => {
      const node = makeSceneNode({ entityId: 'e1', name: 'Box', components: ['Mesh3d'] });
      const { result } = await invoke('analyze_gameplay', {}, {
        sceneGraph: { nodes: { e1: node }, rootIds: ['e1'] },
        allGameComponents: {},
        allScripts: {},
        inputBindings: [],
        physicsEnabled: false,
        environment: { fogEnabled: false },
      });

      const analysis = result.result as Record<string, unknown>;
      expect((analysis.issues as string[])).toContain(
        'No player character found. Consider adding a character_controller component.'
      );
    });

    it('suggests adding win condition when collectibles exist without one', async () => {
      const node = makeSceneNode({ entityId: 'c1', name: 'Coin', components: ['Mesh3d'] });
      const { result } = await invoke('analyze_gameplay', {}, {
        sceneGraph: { nodes: { c1: node }, rootIds: ['c1'] },
        allGameComponents: { c1: [{ type: 'collectible' }] },
        allScripts: {},
        inputBindings: [],
        physicsEnabled: false,
        environment: { fogEnabled: false },
      });

      const analysis = result.result as Record<string, unknown>;
      expect((analysis.suggestions as string[])).toEqual(
        expect.arrayContaining([expect.stringContaining('win condition')])
      );
    });

    it('detects scripting mechanic when scripts exist', async () => {
      const node = makeSceneNode({ entityId: 's1', name: 'Script' });
      const { result } = await invoke('analyze_gameplay', {}, {
        sceneGraph: { nodes: { s1: node }, rootIds: ['s1'] },
        allGameComponents: {},
        allScripts: { s1: 'console.log("hi")' },
        inputBindings: [],
        physicsEnabled: false,
        environment: { fogEnabled: false },
      });

      const analysis = result.result as Record<string, unknown>;
      expect((analysis.mechanics as string[])).toContain('scripting');
    });
  });

  // ===========================================================================
  // arrange_entities
  // ===========================================================================

  describe('arrange_entities', () => {
    it('arranges entities in a line pattern', async () => {
      const nodes = {
        e1: makeSceneNode({ entityId: 'e1', name: 'A' }),
        e2: makeSceneNode({ entityId: 'e2', name: 'B' }),
      };
      const { result, store } = await invoke('arrange_entities', {
        entityIds: ['e1', 'e2'],
        pattern: 'line',
        center: [0, 0, 0],
        spacing: 3,
      }, {
        sceneGraph: { nodes, rootIds: ['e1', 'e2'] },
      });

      expect(result.success).toBe(true);
      expect(store.updateTransform).toHaveBeenCalled();
      const data = result.result as Record<string, unknown>;
      expect(data.arranged).toBe(2);
    });

    it('arranges entities in a grid pattern', async () => {
      const nodes = {
        e1: makeSceneNode({ entityId: 'e1', name: 'A' }),
        e2: makeSceneNode({ entityId: 'e2', name: 'B' }),
        e3: makeSceneNode({ entityId: 'e3', name: 'C' }),
        e4: makeSceneNode({ entityId: 'e4', name: 'D' }),
      };
      const { result, store } = await invoke('arrange_entities', {
        entityIds: ['e1', 'e2', 'e3', 'e4'],
        pattern: 'grid',
        spacing: 2,
        gridColumns: 2,
      }, {
        sceneGraph: { nodes, rootIds: ['e1', 'e2', 'e3', 'e4'] },
      });

      expect(result.success).toBe(true);
      expect(store.updateTransform).toHaveBeenCalledTimes(4);
    });

    it('arranges entities in a circle pattern', async () => {
      const nodes = {
        e1: makeSceneNode({ entityId: 'e1', name: 'A' }),
        e2: makeSceneNode({ entityId: 'e2', name: 'B' }),
      };
      const { result } = await invoke('arrange_entities', {
        entityIds: ['e1', 'e2'],
        pattern: 'circle',
        radius: 5,
      }, {
        sceneGraph: { nodes, rootIds: ['e1', 'e2'] },
      });

      expect(result.success).toBe(true);
      const data = result.result as Record<string, unknown>;
      expect(data.arranged).toBe(2);
    });

    it('skips entities not found in scene graph', async () => {
      const { result } = await invoke('arrange_entities', {
        entityIds: ['missing1', 'missing2'],
        pattern: 'line',
      }, {
        sceneGraph: { nodes: {}, rootIds: [] },
      });

      expect(result.success).toBe(false);
      const data = result.result as Record<string, unknown>;
      expect(data.arranged).toBe(0);
    });
  });

  // ===========================================================================
  // create_scene_from_description
  // ===========================================================================

describe('create_scene_from_description', () => {
    it('spawns entities from description', async () => {
      const { result, store } = await invoke('create_scene_from_description', {
        entities: [
          { type: 'cube', name: 'Floor', position: [0, 0, 0] },
          { type: 'sphere', name: 'Ball', position: [0, 2, 0] },
        ],
      }, {
        spawnEntity: vi.fn((_t: unknown, n: string) => `id-${n}`),
      });

      expect(result.success).toBe(true);
      expect(store.spawnEntity).toHaveBeenCalledTimes(2);
      const data = result.result as Record<string, unknown>;
      const operations = (data as Record<string, unknown>).operations as Array<Record<string, unknown>>;
      expect(operations).toHaveLength(2);
    });

    it('takes a rotation in degrees, as update_transform does', async () => {
      const { store } = await invoke('create_scene_from_description', {
        entities: [{ type: 'cube', name: 'Ramp', rotation: [0, 90, 0] }],
      }, { spawnEntity: vi.fn(() => 'ramp') });
      expect(store.updateTransform).toHaveBeenCalledWith('ramp', 'rotation', [0, Math.PI / 2, 0]);
    });

    it('clears scene when clearExisting is true', async () => {
      const { store } = await invoke('create_scene_from_description', {
        entities: [],
        clearExisting: true,
      }, {
        spawnEntity: vi.fn(() => 'spawned-1'),
      });

      expect(store.newScene).toHaveBeenCalled();
    });

    // #10056: a discarded `newScene()` spawned every entity on top of the scene
    // the user asked to replace and then reported success. When the engine
    // refuses to clear, the handler must fail before spawning anything.
    it('fails without spawning when the engine refuses to clear the scene', async () => {
      const spawnEntity = vi.fn(() => 'spawned-1');
      const { result, store } = await invoke('create_scene_from_description', {
        entities: [{ type: 'cube', name: 'Box' }],
        clearExisting: true,
      }, {
        newScene: vi.fn(() => false),
        spawnEntity,
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('The engine did not accept a new scene. The existing scene was not cleared, so nothing was created.');
      expect(store.newScene).toHaveBeenCalled();
      expect(spawnEntity).not.toHaveBeenCalled();
    });

    // #10202 review, round 2: the store also answers `false` when IT refused
    // — browser storage would not clear the prefab-instance registry before
    // the dispatch — so the model must not be told the engine did.
    it('names browser storage, not the engine, when the registry could not be cleared before the dispatch', async () => {
      const spawnEntity = vi.fn(() => 'spawned-1');
      const { result } = await invoke('create_scene_from_description', {
        entities: [{ type: 'cube', name: 'Box' }],
        clearExisting: true,
      }, {
        newScene: vi.fn(() => false),
        newSceneRefusal: vi.fn(() => 'registry_not_cleared'),
        spawnEntity,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('the browser refused to update its local storage (the prefab-instance registry), so the engine was never asked.');
      expect(result.error).toContain('nothing was created.');
      expect(result.error).not.toContain('engine did not accept');
      expect(spawnEntity).not.toHaveBeenCalled();
    });

    // #10202: `newScene()` re-raises a dispatch the engine threw on, after
    // locking saving (#10079). The handler must stop before spawning anything
    // onto a viewport that may be half-cleared, and tell the user to reload
    // rather than let the executor's generic catch relay the raw engine text.
    it('fails without spawning and tells the user to reload when clearing the scene throws the engine error', async () => {
      const spawnEntity = vi.fn(() => 'spawned-1');
      const { result, store } = await invoke('create_scene_from_description', {
        entities: [{ type: 'cube', name: 'Box' }],
        clearExisting: true,
      }, {
        newScene: vi.fn(() => { throw new EngineDispatchThrewError('new_scene', 'engine unreachable'); }),
        spawnEntity,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain(ENGINE_THREW_RELOAD_GUIDANCE);
      expect(result.error).toContain('engine unreachable');
      expect(result.error).toContain('Nothing was created.');
      expect(store.newScene).toHaveBeenCalled();
      expect(spawnEntity).not.toHaveBeenCalled();
    });

    // #10202 review, M3: a plain throw out of `newScene` (a storage write
    // refused under quota) set no lockout, so this catch must not claim one.
    // It rethrows — still before spawning anything — and the executor's
    // generic catch reports the plain message.
    it('rethrows a non-engine throw without spawning and without claiming a lockout', async () => {
      const spawnEntity = vi.fn(() => 'spawned-1');
      await expect(invoke('create_scene_from_description', {
        entities: [{ type: 'cube', name: 'Box' }],
        clearExisting: true,
      }, {
        newScene: vi.fn(() => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); }),
        spawnEntity,
      })).rejects.toThrow('Quota exceeded');

      expect(spawnEntity).not.toHaveBeenCalled();
    });

    it('applies environment settings', async () => {
      const { store } = await invoke('create_scene_from_description', {
        entities: [],
        environment: {
          ambientColor: [1, 0.5, 0],
          ambientBrightness: 2,
          skyboxPreset: 'sunset',
          fogEnabled: true,
          fogColor: [0.5, 0.5, 0.5],
        },
      });

      expect(store.updateAmbientLight).toHaveBeenCalled();
      expect(store.setSkybox).toHaveBeenCalledWith('sunset');
      expect(store.updateEnvironment).toHaveBeenCalled();
    });

    it('applies material preset when presetId is provided', async () => {
      mockGetPresetById.mockReturnValue({ data: { baseColor: [1, 0, 0, 1] } });

      const { store } = await invoke('create_scene_from_description', {
        entities: [{ type: 'cube', name: 'Red', material: { presetId: 'glossy-red' } }],
      }, {
        spawnEntity: vi.fn(() => 'e1'),
      });

      expect(mockGetPresetById).toHaveBeenCalledWith('glossy-red');
      expect(store.updateMaterial).toHaveBeenCalled();
    });

    it('applies physics when entity has physics config', async () => {
      const { store } = await invoke('create_scene_from_description', {
        entities: [{ type: 'cube', name: 'Box', physics: { bodyType: 'dynamic' } }],
      }, {
        spawnEntity: vi.fn(() => 'e1'),
      });

      expect(store.togglePhysics).toHaveBeenCalledWith('e1', true);
      expect(store.updatePhysics).toHaveBeenCalled();
    });

    it('attaches a dialogue_trigger game component', async () => {
      // REGRESSION (PF-1142): this handler used to own a private component
      // builder that covered 12 of the 13 types — dialogue_trigger fell to its
      // `default:` arm and returned null, so a compound scene could never
      // attach one and nothing anywhere reported the drop.
      const { store } = await invoke('create_scene_from_description', {
        entities: [
          {
            type: 'cube',
            name: 'Elder',
            gameComponent: 'dialogue_trigger',
            gameComponentProps: { treeId: 'intro', triggerRadius: 5 },
          },
        ],
      }, {
        spawnEntity: vi.fn(() => 'e1'),
      });

      expect(store.addGameComponent).toHaveBeenCalledWith('e1', {
        type: 'dialogueTrigger',
        dialogueTrigger: {
          treeId: 'intro',
          triggerRadius: 5,
          requireInteract: true,
          interactKey: 'interact',
          oneShot: false,
        },
      }, expect.objectContaining({ corrections: [] }));
    });

    it.each([
      // [supplied value, what the engine's u32 coercion leaves, the reported reason]
      [9_999_999, 1_000_000, 'clamped'],        // above U32_MAXES.collectible.value → clamped down
      [-5, 0, 'clamped'],                       // below zero → clamped up; u32 has no negatives
      [2.7, 3, 'rounded'],                      // fractional → rounded, as `prop_u32` rounds
      ['not-a-number', 1, 'invalid-replaced'],  // not a number at all → the field's default
    ])('coerces an out-of-range collectible value %o to %o', async (supplied, expected, reason) => {
      // The private builder cast every field straight through (`props.x as number`),
      // so an LLM-supplied absurd value reached the engine verbatim. Assert the
      // EXACT resulting number: a `typeof === 'number'` check would still pass if
      // the clamp were deleted, which is the failure this test exists to catch.
      const { store } = await invoke('create_scene_from_description', {
        entities: [
          {
            type: 'cube',
            name: 'Coin',
            gameComponent: 'collectible',
            gameComponentProps: { value: supplied },
          },
        ],
      }, {
        spawnEntity: vi.fn(() => 'e1'),
      });

      expect(store.addGameComponent).toHaveBeenCalledWith('e1', {
        type: 'collectible',
        collectible: {
          value: expected,
          destroyOnCollect: true,
          pickupSoundAsset: null,
          rotateSpeed: 90,
        },
      }, expect.objectContaining({
        // PF-1148: and the store is told what the coercion did to the request.
        corrections: [{ component: 'collectible', field: 'value', requested: supplied, applied: expected, reason }],
      }));
    });

    it('collapses a win conditionType the engine cannot parse to its default', async () => {
      // The handler's own builder used to cast `conditionType` straight through,
      // so an LLM answering `'collect_all'` was STORED verbatim while the engine's
      // `match` fell through to `WinConditionType::Score`. `dispatchCommand`
      // returns void, so nothing reported that the inspector and the running game
      // were describing different win conditions. Pinned here at the handler level
      // — `gameComponentWire.test.ts` pins the same collapse at the builder.
      const { store } = await invoke('create_scene_from_description', {
        entities: [
          {
            type: 'cube',
            name: 'Flag',
            gameComponent: 'win_condition',
            gameComponentProps: { conditionType: 'collect_all', targetScore: 25 },
          },
        ],
      }, {
        spawnEntity: vi.fn(() => 'e1'),
      });

      expect(store.addGameComponent).toHaveBeenCalledWith('e1', {
        type: 'winCondition',
        winCondition: {
          conditionType: 'score',
          targetScore: 25,
          targetEntityId: null,
        },
      }, expect.objectContaining({
        corrections: [{
          component: 'winCondition', field: 'conditionType', requested: 'collect_all', applied: 'score', reason: 'invalid-replaced',
        }],
      }));
    });

    it('reparents entities using the distinct ids returned by spawnEntity', async () => {
      // Each spawn returns a distinct id derived from the name, proving the
      // name→id map is built from spawnEntity's return value (not stale primaryId).
      const { store } = await invoke('create_scene_from_description', {
        entities: [
          { type: 'cube', name: 'Parent' },
          { type: 'sphere', name: 'Child', parentName: 'Parent' },
        ],
      }, {
        spawnEntity: vi.fn((_t: unknown, n: string) => `id-${n}`),
      });

      expect(store.reparentEntity).toHaveBeenCalledWith('id-Child', 'id-Parent');
    });

    it('handles spawn failure gracefully', async () => {
      const { result } = await invoke('create_scene_from_description', {
        entities: [{ type: 'cube', name: 'Broken' }],
      }, {
        spawnEntity: vi.fn(() => null),
      });

      expect(result.success).toBe(true);
      const data = result.result as Record<string, unknown>;
      const operations = data.operations as Array<Record<string, unknown>>;
      expect(operations[0].success).toBe(false);
    });
  });

  // ===========================================================================
  // create_level_layout
  // ===========================================================================

  describe('create_level_layout', () => {
    it('creates a level root entity', async () => {
      const { result, store } = await invoke('create_level_layout', {
        levelName: 'Level1',
      }, {
        spawnEntity: vi.fn(() => 'root-1'),
      });

      expect(result.success).toBe(true);
      expect(store.spawnEntity).toHaveBeenCalledWith('cube', 'Level1');
      const data = result.result as Record<string, unknown>;
      expect(data.entityIds).toHaveProperty('Level1', 'root-1');
    });

    it('returns error when root spawn returns no id', async () => {
      const { result } = await invoke('create_level_layout', {}, {
        spawnEntity: vi.fn(() => null),
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Failed to create level root');
    });

    it('uses default level name "Level"', async () => {
      const { store } = await invoke('create_level_layout', {}, {
        spawnEntity: vi.fn(() => 'root'),
      });

      expect(store.spawnEntity).toHaveBeenCalledWith('cube', 'Level');
    });

    it('sets input preset when provided', async () => {
      const { store } = await invoke('create_level_layout', {
        inputPreset: 'platformer',
      }, {
        spawnEntity: vi.fn(() => 'root'),
      });

      expect(store.setInputPreset).toHaveBeenCalledWith('platformer');
    });

    // #10674: a new 3D scene starts with a ground, and two at one height would flicker.
    it('uses the ground that is there instead of laying a second one', async () => {
      const node = { entityId: 'g1', name: 'Ground', parentId: null, children: [], components: [], visible: true };
      const { result, store } = await invoke('create_level_layout', {
        levelName: 'Level1', ground: { width: 40, depth: 30 },
      }, { spawnEntity: vi.fn(() => 'root-1'), sceneGraph: { nodes: { g1: node }, rootIds: ['g1'] } });
      expect(store.spawnEntity).toHaveBeenCalledExactlyOnceWith('cube', 'Level1');
      expect(store.updateTransform).toHaveBeenCalledWith('g1', 'scale', [40, 0.5, 30]);
      expect((result.result as Record<string, unknown>).entityIds).toMatchObject({ Ground: 'g1' });

      const other = await invoke('create_level_layout', { levelName: 'Level1', ground: {} }, {
        spawnEntity: vi.fn(() => 'root-1'), sceneGraph: { nodes: {}, rootIds: [] },
      });
      expect(other.store.spawnEntity).toHaveBeenCalledWith('plane', 'Ground');
    });

    // #8749: the terrain ground used to be built from a `primaryId` read, which
    // is only written by the async SELECTION_CHANGED event — null on a fresh
    // scene, so the ground was always reported as a failure. `spawnTerrain` now
    // returns the id it handed the engine, so the happy path actually works.
    it('parents the terrain ground using the id spawnTerrain returns', async () => {
      const { result, store } = await invoke('create_level_layout', {
        levelName: 'TerrainLevel',
        ground: { useTerrain: true, terrainConfig: { size: 64 } },
      }, {
        spawnEntity: vi.fn(() => 'root-1'),
        spawnTerrain: vi.fn(() => 'terrain-1'),
        // A NON-null primaryId that is deliberately the WRONG answer. Leaving it
        // null only proves the handler doesn't crash without it; a mutant that
        // went back to reading the store would then yield `undefined` and fail
        // for the wrong reason. With a real-looking stale value, the pre-fix
        // code reparents to 'stale-selection' and the assertion below names
        // exactly what regressed.
        primaryId: 'stale-selection',
      });

      expect(store.spawnTerrain).toHaveBeenCalledWith({ size: 64 });
      expect(store.reparentEntity).toHaveBeenCalledWith('terrain-1', 'root-1');

      const data = result.result as {
        success: boolean;
        operations: Array<{ action: string; success: boolean; entityId?: string }>;
      };
      const groundOp = data.operations.find((op) => op.action === 'create terrain ground');
      expect(groundOp?.success).toBe(true);
      expect(groundOp?.entityId).toBe('terrain-1');
    });

    it('reports the terrain ground as an explicit failure when the engine is not ready', async () => {
      // `spawnTerrain` returns undefined only when nothing was dispatched. The
      // handler must surface that as a failed operation — never silently drop it
      // and imply the ground exists.
      const { result, store } = await invoke('create_level_layout', {
        levelName: 'TerrainLevel',
        ground: { useTerrain: true, terrainConfig: { size: 64 } },
      }, {
        spawnEntity: vi.fn(() => 'root-1'),
        spawnTerrain: vi.fn(() => undefined),
      });

      expect(store.spawnTerrain).toHaveBeenCalled();
      expect(store.reparentEntity).not.toHaveBeenCalled();
      const data = result.result as {
        success: boolean;
        operations: Array<{ action: string; success: boolean; error?: string }>;
        partialSuccess: boolean;
      };
      const groundOp = data.operations.find((op) => op.action === 'create terrain ground');
      expect(groundOp).toBeDefined();
      expect(groundOp?.success).toBe(false);
      expect(groundOp?.error).toContain('engine not ready');
      // Root succeeded, ground failed -> the compound result reports partial
      // success, not a clean success that would imply the ground exists.
      expect(data.success).toBe(false);
      expect(data.partialSuccess).toBe(true);
    });
  });

  // ===========================================================================
  // setup_character
  // ===========================================================================

  describe('setup_character', () => {
    it('spawns a character with default settings', async () => {
      const { result, store } = await invoke('setup_character', {}, {
        spawnEntity: vi.fn(() => 'char-1'),
      });

      expect(result.success).toBe(true);
      expect(store.spawnEntity).toHaveBeenCalledWith('capsule', 'Player');
      // primaryId stays null on a fresh scene — all follow-ups target the returned id.
      expect(store.primaryId).toBeNull();
      expect(store.updateTransform).toHaveBeenCalledWith('char-1', 'position', [0, 1, 0]);
      expect(store.togglePhysics).toHaveBeenCalledWith('char-1', true);
      expect(store.updatePhysics).toHaveBeenCalled();
      expect(store.addGameComponent).toHaveBeenCalled();
      // No preset unless the caller named one. It used to default to
      // 'platformer', which replaced the scene's bindings on the strength of a
      // guess nobody made (#9764).
      expect(store.setInputPreset).not.toHaveBeenCalled();
    });

    it('uses custom name, position, and entityType', async () => {
      const { store } = await invoke('setup_character', {
        name: 'Hero',
        position: [5, 0, 3],
        entityType: 'sphere',
      }, {
        spawnEntity: vi.fn(() => 'char-2'),
      });

      expect(store.spawnEntity).toHaveBeenCalledWith('sphere', 'Hero');
      expect(store.updateTransform).toHaveBeenCalledWith('char-2', 'position', [5, 0, 3]);
    });

    it('applies material when provided', async () => {
      const { store } = await invoke('setup_character', {
        material: { baseColor: [1, 0, 0, 1] },
      }, {
        spawnEntity: vi.fn(() => 'char-3'),
      });

      expect(store.updateMaterial).toHaveBeenCalled();
    });

    it('skips health component when health is null', async () => {
      const { store } = await invoke('setup_character', {
        health: null,
      }, {
        spawnEntity: vi.fn(() => 'char-4'),
      });

      // addGameComponent should be called once for character_controller only
      expect(store.addGameComponent).toHaveBeenCalledTimes(1);
    });

    it('adds camera follow script when cameraFollow is true', async () => {
      const { store } = await invoke('setup_character', {
        cameraFollow: true,
      }, {
        spawnEntity: vi.fn(() => 'char-5'),
      });

      expect(store.setScript).toHaveBeenCalled();
      const scriptCall = (store.setScript as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(scriptCall[0]).toBe('char-5');
      expect(scriptCall[1]).toContain('forge.camera.setTarget');
    });

    it('does not add camera follow script when cameraFollow is false', async () => {
      const { store } = await invoke('setup_character', {
        cameraFollow: false,
      }, {
        spawnEntity: vi.fn(() => 'char-6'),
      });

      expect(store.setScript).not.toHaveBeenCalled();
    });

    it('handles spawn failure gracefully (spawnEntity returns no id)', async () => {
      const { result } = await invoke('setup_character', {}, {
        spawnEntity: vi.fn(() => null),
      });

      expect(result.success).toBe(true);
      const data = result.result as Record<string, unknown>;
      expect(data.success).toBe(false);
    });
  });

  // ===========================================================================
  // configure_game_mechanics
  // ===========================================================================

  describe('configure_game_mechanics', () => {
    it('sets input preset when provided', async () => {
      const { result, store } = await invoke('configure_game_mechanics', {
        inputPreset: 'fps',
      });

      expect(result.success).toBe(true);
      expect(store.setInputPreset).toHaveBeenCalledWith('fps');
    });

    it('adds custom input bindings', async () => {
      const { result, store } = await invoke('configure_game_mechanics', {
        customBindings: [
          { actionName: 'fire', actionType: 'digital', sources: ['mouse_left'] },
        ],
      });

      expect(result.success).toBe(true);
      expect(store.setInputBinding).toHaveBeenCalledWith(expect.objectContaining({
        actionName: 'fire',
        actionType: 'digital',
      }));
    });

    it('configures entities found by name', async () => {
      mockFindEntityByName.mockReturnValue('e1');
      const { result, store } = await invoke('configure_game_mechanics', {
        entityConfigs: [
          {
            entityName: 'Player',
            physics: { bodyType: 'dynamic' },
            gameComponents: [{ type: 'health', props: { maxHealth: 100 } }],
          },
        ],
      });

      expect(result.success).toBe(true);
      expect(store.togglePhysics).toHaveBeenCalledWith('e1', true);
      expect(store.addGameComponent).toHaveBeenCalled();
    });

    it('uses physicsDefaults for entities that do not set the value themselves', async () => {
      mockFindEntityByName.mockReturnValue('e1');
      const { dispatchCommand } = await invoke('configure_game_mechanics', {
        physicsDefaults: { gravity: 0.5 },
        entityConfigs: [
          { entityName: 'Feather', physics: { bodyType: 'dynamic' } },
          { entityName: 'Stone', physics: { bodyType: 'dynamic', gravityScale: 2 } },
        ],
      });
      expect(dispatchCommand.mock.calls).toEqual([
        ['update_physics', { entityId: 'e1', bodyType: 'dynamic', gravityScale: 0.5 }],
        ['update_physics', { entityId: 'e1', bodyType: 'dynamic', gravityScale: 2 }],
      ]);
    });

    it('sets a script that is text, and nothing else', async () => {
      mockFindEntityByName.mockReturnValue('e1');
      const run = (source: unknown) => invoke('configure_game_mechanics', { entityConfigs: [{ entityName: 'Player', script: { source } }] });
      expect((await run('go()')).store.setScript).toHaveBeenCalledWith('e1', 'go()', true, undefined);
      // The approval question shows only text, and a list turns into text when it is compiled.
      for (const source of [['go()'], { toString: 'x' }, 5, '']) expect((await run(source)).store.setScript).not.toHaveBeenCalled();
    });

    it('reports error when entity not found', async () => {
      mockFindEntityByName.mockReturnValue(null);
      const { result } = await invoke('configure_game_mechanics', {
        entityConfigs: [{ entityName: 'Ghost' }],
      });

      expect(result.success).toBe(false);
      const data = result.result as Record<string, unknown>;
      const operations = data.operations as Array<Record<string, unknown>>;
      expect(operations[0].success).toBe(false);
      expect(operations[0].error).toBe('Entity not found');
    });

    it('sets quality preset when provided', async () => {
      const { store } = await invoke('configure_game_mechanics', {
        qualityPreset: 'ultra',
      });

      expect(store.setQualityPreset).toHaveBeenCalledWith('ultra');
    });

    it('adds script when entity config has script', async () => {
      mockFindEntityByName.mockReturnValue('e1');
      const { store } = await invoke('configure_game_mechanics', {
        entityConfigs: [
          { entityName: 'NPC', script: { source: 'console.log("hi")' } },
        ],
      });

      expect(store.setScript).toHaveBeenCalledWith('e1', 'console.log("hi")', true, undefined);
    });
  });

  // ===========================================================================
  // apply_style
  // ===========================================================================

  describe('apply_style', () => {
    it('applies palette colors to target entities', async () => {
      const nodes = {
        e1: makeSceneNode({ entityId: 'e1', name: 'A', components: ['Mesh3d'] }),
        e2: makeSceneNode({ entityId: 'e2', name: 'B', components: ['Mesh3d'] }),
        e3: makeSceneNode({ entityId: 'e3', name: 'C', components: ['Mesh3d'] }),
      };
      const { result, dispatchCommand } = await invoke('apply_style', {
        targetEntityIds: ['e1', 'e2', 'e3'],
        palette: {
          primary: [1, 0, 0, 1] as [number, number, number, number],
          secondary: [0, 1, 0, 1] as [number, number, number, number],
          accent: [0, 0, 1, 1] as [number, number, number, number],
        },
      }, {
        sceneGraph: { nodes, rootIds: ['e1', 'e2', 'e3'] },
      });

      expect(result.success).toBe(true);
      // The colour alone, so that each object keeps the rest of its material.
      expect(dispatchCommand.mock.calls).toEqual([
        ['update_material', { entityId: 'e1', baseColor: [1, 0, 0, 1] }],
        ['update_material', { entityId: 'e2', baseColor: [0, 1, 0, 1] }],
        ['update_material', { entityId: 'e3', baseColor: [0, 0, 1, 1] }],
      ]);
    });

    it('updates ambient light from lighting settings', async () => {
      const { store } = await invoke('apply_style', {
        targetEntityIds: [],
        lighting: {
          ambientColor: [0.5, 0.5, 0.5],
          ambientBrightness: 2,
        },
      });

      expect(store.updateAmbientLight).toHaveBeenCalledWith({
        color: [0.5, 0.5, 0.5],
        brightness: 2,
      });
    });

    it('sets skybox from lighting settings', async () => {
      const { store } = await invoke('apply_style', {
        targetEntityIds: [],
        lighting: { skyboxPreset: 'night' },
      });

      expect(store.setSkybox).toHaveBeenCalledWith('night');
    });

    it('applies fog from lighting settings', async () => {
      const { store } = await invoke('apply_style', {
        targetEntityIds: [],
        lighting: { fogEnabled: true, fogColor: [0.8, 0.8, 0.8] },
      });

      expect(store.updateEnvironment).toHaveBeenCalledWith(
        expect.objectContaining({ fogEnabled: true, fogColor: [0.8, 0.8, 0.8] })
      );
    });

    it('updates post-processing when provided', async () => {
      const { dispatchCommand } = await invoke('apply_style', {
        targetEntityIds: [],
        postProcessing: {
          bloomEnabled: true, bloomIntensity: 0.4, chromaticAberrationStrength: 0.1,
          colorGradingExposure: 1, colorGradingSaturation: 0.5, sharpeningEnabled: false,
        },
      });

      // In the engine's names: it ignores any other, and this used to report success.
      expect(dispatchCommand).toHaveBeenCalledWith('update_post_processing', {
        bloom: { enabled: true, intensity: 0.4 },
        chromaticAberration: { intensity: 0.1 },
        colorGrading: { enabled: true, global: { exposure: 1, postSaturation: 0.5 } },
        sharpening: { enabled: false },
      });
    });

    it('applies material overrides to all targets', async () => {
      const nodes = {
        e1: makeSceneNode({ entityId: 'e1', name: 'A', components: ['Mesh3d'] }),
      };
      const { dispatchCommand } = await invoke('apply_style', {
        targetEntityIds: ['e1'],
        materialOverrides: { metallic: 0.9, roughness: 0.1, emissiveMultiplier: 2 },
      }, {
        sceneGraph: { nodes, rootIds: ['e1'] },
        primaryMaterial: { emissive: [0.25, 0, 0.5, 1] },
      });

      expect(dispatchCommand).toHaveBeenLastCalledWith('update_material', {
        entityId: 'e1', metallic: 0.9, perceptualRoughness: 0.1, emissive: [0.5, 0, 1, 1],
      });
    });

    it('auto-discovers mesh entities when no targetEntityIds provided', async () => {
      const meshSet = new Set(['e1', 'e2']);
      mockBuildEntityIndex.mockReturnValue({
        byName: new Map(),
        byComponent: new Map([['Mesh3d', meshSet]]),
      });

      const nodes = {
        e1: makeSceneNode({ entityId: 'e1', name: 'A' }),
        e2: makeSceneNode({ entityId: 'e2', name: 'B' }),
      };
      const { result } = await invoke('apply_style', {
        palette: { primary: [1, 0, 0, 1] as [number, number, number, number] },
      }, {
        sceneGraph: { nodes, rootIds: ['e1', 'e2'] },
      });

      expect(result.success).toBe(true);
      const data = result.result as Record<string, unknown>;
      expect(data.appliedTo).toBe(2);
    });

    it('succeeds with no operations when no style args provided', async () => {
      const { result } = await invoke('apply_style', {
        targetEntityIds: [],
      });

      expect(result.success).toBe(true);
      const data = result.result as Record<string, unknown>;
      expect(data.appliedTo).toBe(0);
    });
  });

  // ===========================================================================
  // setup_game_from_description
  // ===========================================================================

  describe('setup_game_from_description', () => {
    // createMockStore does NOT include setProjectType — every test must supply it
    // (the handler calls it unconditionally and would throw on undefined).
    function gameOverrides(extra: Record<string, unknown> = {}) {
      return {
        spawnEntity: vi.fn((_t: unknown, n: string) => `id-${n}`),
        setProjectType: vi.fn(),
        ...extra,
      };
    }

    it('rejects an empty description with an Invalid arguments error', async () => {
      const { result, store } = await invoke('setup_game_from_description', { description: '' }, gameOverrides());

      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid arguments');
      // No scaffolding happened — validation is the very first step.
      expect(store.spawnEntity).not.toHaveBeenCalled();
      expect(store.setProjectType).not.toHaveBeenCalled();
    });

    it('rejects a missing description', async () => {
      const { result, store } = await invoke('setup_game_from_description', {}, gameOverrides());

      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid arguments');
      expect(store.spawnEntity).not.toHaveBeenCalled();
    });

    it('rejects an invalid targetTier enum', async () => {
      const { result } = await invoke(
        'setup_game_from_description',
        { description: 'a game', targetTier: 'ultra' },
        gameOverrides(),
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid arguments');
    });

    it('scaffolds a playable game in a fixed, ordered sequence', async () => {
      const { result, store, dispatchCommand } = await invoke(
        'setup_game_from_description',
        { description: 'a platformer with 3 enemies and 4 coins' },
        gameOverrides(),
      );

      expect(result.success).toBe(true);
      const spawn = store.spawnEntity as ReturnType<typeof vi.fn>;
      const spawnedNames = spawn.mock.calls.map((c) => c[1]);

      // Deterministic naming: Ground, Player, Enemy_0..2, Coin_0..3, Goal.
      expect(spawnedNames).toEqual([
        'Ground',
        'Player',
        'Enemy_0',
        'Enemy_1',
        'Enemy_2',
        'Coin_0',
        'Coin_1',
        'Coin_2',
        'Coin_3',
        'Goal',
      ]);

      // Ordering: project type is set BEFORE the first spawn.
      const setProjectTypeOrder = (store.setProjectType as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0];
      const firstSpawnOrder = spawn.mock.invocationCallOrder[0];
      expect(setProjectTypeOrder).toBeLessThan(firstSpawnOrder);
      expect(store.setProjectType).toHaveBeenCalledWith('3d');

      // Player wiring: controller + health game components, dynamic physics.
      expect(store.togglePhysics).toHaveBeenCalledWith('id-Player', true);
      expect(store.addGameComponent).toHaveBeenCalledWith(
        'id-Player',
        {
          type: 'characterController',
          characterController: { speed: 5, jumpHeight: 8, gravityScale: 1, canDoubleJump: false },
        },
      );
      // The Player must be a DYNAMIC body — that is what generates the collision
      // PAIRS with the static sensor coins/goal. A non-dynamic player produces
      // no relative motion and (with two fixed bodies) no collision events.
      const playerPhysics = (store.updatePhysics as ReturnType<typeof vi.fn>).mock.calls.find(
        (c) => c[0] === 'id-Player',
      );
      expect(playerPhysics).toBeDefined();
      expect((playerPhysics?.[1] as { bodyType?: string })?.bodyType).toBe('dynamic');

      // Coins are collectibles with a trigger zone.
      expect(store.addGameComponent).toHaveBeenCalledWith(
        'id-Coin_0',
        {
          type: 'collectible',
          collectible: { value: 1, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 90 },
        },
      );

      // WINNABILITY / INTERACTIVITY GUARD (#8541, #8764) — the regression this
      // suite exists to catch. The engine's system_win_condition /
      // system_collectible / system_trigger_zone only fire on entries in
      // runtime.active_collisions, which is populated ONLY from Rapier
      // CollisionEvents — and Rapier colliders + ActiveEvents attach ONLY to
      // entities with PhysicsEnabled (engine/src/core/physics.rs). So EVERY
      // collision-driven entity (the Goal and every Coin) MUST have physics
      // enabled as a static SENSOR, or the scaffold is structurally un-winnable
      // and the coins never collect. Asserting only that the .type strings were
      // set (collectible/winCondition) does NOT prove this — it passed on the
      // broken code. We assert the actual togglePhysics + sensor physics calls.
      for (const coin of ['id-Coin_0', 'id-Coin_1', 'id-Coin_2', 'id-Coin_3']) {
        expect(store.togglePhysics).toHaveBeenCalledWith(coin, true);
        const coinPhysics = (store.updatePhysics as ReturnType<typeof vi.fn>).mock.calls.find(
          (c) => c[0] === coin,
        );
        expect(coinPhysics, `${coin} must have physics enabled to ever collect`).toBeDefined();
        expect((coinPhysics?.[1] as { isSensor?: boolean })?.isSensor).toBe(true);
      }

      // Goal: physics enabled as a static sensor so reaching it can fire the win.
      expect(store.togglePhysics).toHaveBeenCalledWith('id-Goal', true);
      const goalPhysics = (store.updatePhysics as ReturnType<typeof vi.fn>).mock.calls.find(
        (c) => c[0] === 'id-Goal',
      );
      expect(goalPhysics, 'Goal must have physics enabled to ever win').toBeDefined();
      expect((goalPhysics?.[1] as { isSensor?: boolean })?.isSensor).toBe(true);
      expect((goalPhysics?.[1] as { bodyType?: string })?.bodyType).toBe('fixed');

      // Goal carries exactly one win_condition.
      expect(store.addGameComponent).toHaveBeenCalledWith(
        'id-Goal',
        {
          type: 'winCondition',
          winCondition: { conditionType: 'reachGoal', targetScore: 10, targetEntityId: 'id-Goal' },
        },
      );
      const winCalls = (store.addGameComponent as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => (c[1] as { type?: string })?.type === 'winCondition',
      );
      expect(winCalls).toHaveLength(1);

      // NO INPUT PRESET. The planner used to read the description for "fps",
      // "racing" and so on and fall back to 'platformer' for anything it did
      // not recognise — so a creator describing something else was told what
      // they were making, and their action map was replaced to match.
      expect(store.setInputPreset).not.toHaveBeenCalled();
      const scriptCall = (store.setScript as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(scriptCall[0]).toBe('id-Player');
      expect(scriptCall[1]).toContain('forge.camera.setTarget("id-Player")');

      // No generation requested → no generate_* dispatched.
      expect(dispatchCommand).not.toHaveBeenCalled();
      const data = result.result as Record<string, unknown>;
      expect(data.generationJobs).toBe(0);
    });

    it('is deterministic — identical descriptions produce identical spawn sequences', async () => {
      const a = await invoke(
        'setup_game_from_description',
        { description: '2 enemies, 3 coins' },
        gameOverrides(),
      );
      const b = await invoke(
        'setup_game_from_description',
        { description: '2 enemies, 3 coins' },
        gameOverrides(),
      );

      const namesA = (a.store.spawnEntity as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1]);
      const namesB = (b.store.spawnEntity as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1]);
      expect(namesA).toEqual(namesB);
    });

    it('plan-with-no-assets: omits all generate_* dispatch when targetTier is absent', async () => {
      const { dispatchCommand, result } = await invoke(
        'setup_game_from_description',
        { description: 'a simple maze game' },
        gameOverrides(),
      );

      expect(dispatchCommand).not.toHaveBeenCalled();
      const data = result.result as Record<string, unknown>;
      expect(data.generationJobs).toBe(0);
    });

    describe('setup_game_from_description with the #9117 music gate engaged', () => {
      // #9522 made music available by default (the main test below pins the
      // dispatch path). This block forces the OTHER branch by declaring music
      // unavailable, so the skip machinery stays covered if a future capability
      // is retired into UNAVAILABLE_CAPABILITIES.
      beforeEach(() => {
        vi.mocked(getCapabilityUnavailability).mockImplementation((cap) =>
          cap === 'music'
            ? { reason: 'Music generation is not available yet.', issue: 9522 }
            : null,
        );
      });
      afterEach(() => {
        vi.mocked(getCapabilityUnavailability).mockRestore();
      });

      it('skips generate_music and records the skip when music is declared unavailable', async () => {
        const { dispatchCommand, result } = await invoke(
          'setup_game_from_description',
          { description: 'a shooter game', targetTier: 'high' },
          gameOverrides(),
        );
        expect(dispatchCommand).not.toHaveBeenCalledWith('generate_music', expect.any(Object));
        const data = result.result as Record<string, unknown>;
        expect(data.generationJobs).toBe(2);
        expect(data.operations as Array<{ action: string; success: boolean }>).toContainEqual(
          expect.objectContaining({ action: 'skip background music (not available yet)', success: true }),
        );
      });
    });

    it('dispatches parallel generation jobs keyed to the param each handler consumes', async () => {
      const { dispatchCommand, store, result } = await invoke(
        'setup_game_from_description',
        { description: 'a shooter game', targetTier: 'high' },
        gameOverrides(),
      );

      // generate_3d_model on the player (its handler consumes targetEntityId).
      expect(dispatchCommand).toHaveBeenCalledWith(
        'generate_3d_model',
        expect.objectContaining({ targetEntityId: 'id-Player' }),
      );

      // generate_texture on the goal. Its handler schema accepts ONLY `entityId`,
      // so the goal id MUST ride under that key — under `targetEntityId` it is
      // silently stripped by Zod and the texture never wires onto the goal.
      const textureCall = dispatchCommand.mock.calls.find((c) => c[0] === 'generate_texture');
      expect(textureCall, 'generate_texture must be dispatched').toBeDefined();
      const texturePayload = textureCall![1] as Record<string, unknown>;
      expect(texturePayload.entityId).toBe('id-Goal');
      // Guard against regressing to the wrong key (the pre-fix contract).
      expect(texturePayload).not.toHaveProperty('targetEntityId');

      // #9522: music now routes to ElevenLabs and is offered by default, so the
      // compound action dispatches generate_music as the third job rather than
      // recording a skip.
      expect(dispatchCommand).toHaveBeenCalledWith(
        'generate_music',
        expect.objectContaining({ prompt: expect.stringContaining('background music') }),
      );

      const data = result.result as Record<string, unknown>;
      expect(data.generationJobs).toBe(3);
      expect(data.operations as Array<{ action: string }>).not.toContainEqual(
        expect.objectContaining({ action: 'skip background music (not available yet)' }),
      );

      // End-to-end: feed the EXACT dispatched payload into the REAL
      // generate_texture handler and assert the goal id survives the handler's
      // own schema + reaches the tracked job. This fails on the pre-fix payload
      // ({ targetEntityId }) because Zod strips the unknown key before tracking.
      mockAddJob.mockClear();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ jobId: 'prov-1', provider: 'p', usageId: 'u-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      try {
        const handlerCtx: ToolCallContext = {
          store,
          dispatchCommand: dispatchCommand as unknown as ToolCallContext['dispatchCommand'],
        };
        const handlerResult = await generationHandlers.generate_texture(texturePayload, handlerCtx);
        expect(handlerResult.success).toBe(true);
        // The POST body the handler sends carries the goal id under entityId.
        const sentBody = JSON.parse((fetchSpy.mock.calls[0]![1] as RequestInit).body as string);
        expect(sentBody.entityId).toBe('id-Goal');
        // The tracked job records the goal as both entityId and targetEntityId.
        expect(mockAddJob).toHaveBeenCalledWith(
          expect.objectContaining({ entityId: 'id-Goal', targetEntityId: 'id-Goal' }),
        );
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('picks the follower behavior for chase-type enemy descriptions', async () => {
      const { store } = await invoke(
        'setup_game_from_description',
        { description: '1 enemy that will chase the player' },
        gameOverrides(),
      );

      // The single enemy is a follower targeting the player id.
      expect(store.addGameComponent).toHaveBeenCalledWith(
        'id-Enemy_0',
        {
          type: 'follower',
          follower: { targetEntityId: 'id-Player', speed: 3, stopDistance: 1.5, lookAtTarget: true },
        },
      );
    });

    it('falls back to patrol (never a null-target follower) when the player spawn fails', async () => {
      // Regression: a 'follower' enemy was built with targetEntityId: playerId
      // unconditionally. If the player spawn returns null, the follower would
      // chase nothing. Spawn everything normally EXCEPT the Player, which fails.
      const { store } = await invoke(
        'setup_game_from_description',
        { description: '1 enemy that will chase the player' },
        gameOverrides({
          spawnEntity: vi.fn((_t: unknown, n: string) => (n === 'Player' ? null : `id-${n}`)),
        }),
      );

      const componentTypes = (store.addGameComponent as ReturnType<typeof vi.fn>).mock.calls.map(
        ([, component]) => (component as { type?: string }).type,
      );
      // No follower was created (it would have a null target) ...
      expect(componentTypes).not.toContain('follower');
      // ... the enemy patrols instead, keeping it functional. The patrol input
      // key 'moving_platform' builds a component with the camelCase discriminant.
      expect(store.addGameComponent).toHaveBeenCalledWith(
        'id-Enemy_0',
        {
          type: 'movingPlatform',
          movingPlatform: {
            speed: 2,
            waypoints: [[0, 1, 8], [0, 1, 4]],
            pauseDuration: 0.5,
            loopMode: 'pingPong',
          },
        },
      );
    });
  });

  // ===========================================================================
  // Model-supplied values are validated on the live path (PF-1160)
  //
  // These assert through the handlers rather than against `helpers.ts`
  // directly, because the defect being fixed was that the handlers had their
  // own unvalidated copies of those builders. A test that imports helpers can
  // pass while production runs something else entirely, which is exactly what
  // happened; only a handler-level assertion proves the validation runs.
  // ===========================================================================

  describe('validation of model-supplied specs', () => {
    async function spawnWith(entity: Record<string, unknown>) {
      return invoke('create_scene_from_description', { entities: [{ type: 'cube', name: 'X', ...entity }] }, {
        spawnEntity: vi.fn(() => 'e1'),
      });
    }

    function lastCallArg(fn: unknown, index: number): unknown {
      const calls = (fn as ReturnType<typeof vi.fn>).mock.calls;
      return calls[calls.length - 1][index];
    }

    it('clamps out-of-range material values into the range the field can mean', async () => {
      const { store } = await spawnWith({ material: { metallic: 5, perceptualRoughness: -3, ior: 99 } });

      const mat = lastCallArg(store.updateMaterial, 1) as Record<string, number>;
      // 5 reads as "as metallic as it goes", so it clamps rather than falling
      // back to the 0 default, which would read the intent backwards.
      expect(mat.metallic).toBe(1);
      expect(mat.perceptualRoughness).toBe(0);
      expect(mat.ior).toBe(3);
    });

    it('keeps a finite-but-enormous number out of the f32 overflow band', async () => {
      // 1e40 is a valid JSON number and survives every `as number` cast, but
      // past f32::MAX it reaches the engine as `inf` and NaNs the graph.
      const { store } = await spawnWith({ physics: { bodyType: 'dynamic', friction: 1e40 } });

      const phys = lastCallArg(store.updatePhysics, 1) as Record<string, number>;
      // Asserted as the exact bound, not merely as "finite": every value up to
      // 1e30 is finite and below f32::MAX, so a looser assertion stays green
      // with the 100 deleted and friction falling back to the generic cap.
      expect(phys.friction).toBe(100);
    });

    it('refuses a zero density, which Rapier cannot integrate', async () => {
      const { store } = await spawnWith({ physics: { bodyType: 'dynamic', density: 0 } });

      expect((lastCallArg(store.updatePhysics, 1) as Record<string, number>).density).toBe(0.0001);
    });

    it('clamps a restitution above 1, which would return more energy than the impact carried', async () => {
      const { store } = await spawnWith({ physics: { bodyType: 'dynamic', restitution: 3, gravityScale: 1e6 } });

      const phys = lastCallArg(store.updatePhysics, 1) as Record<string, number>;
      expect(phys.restitution).toBe(1);
      expect(phys.gravityScale).toBe(1000);
    });

    it('falls back to the default for a value of the wrong type, keeping the rest of the spec', async () => {
      const { result, store } = await spawnWith({
        physics: { bodyType: 'dynamic', restitution: 'bouncy' },
      });

      const phys = lastCallArg(store.updatePhysics, 1) as Record<string, unknown>;
      expect(phys.restitution).toBe(0.3);
      // The one bad field must not take the good ones down with it.
      expect(phys.bodyType).toBe('dynamic');
      expect(result.success).toBe(true);
      const operations = (result.result as Record<string, unknown>).operations as Array<Record<string, unknown>>;
      expect(operations[0].success).toBe(true);
    });

    it('survives a spec that is not an object at all', async () => {
      const { result, store } = await spawnWith({ light: 'bright' });

      // Nothing can be read out of a string, so every default applies —
      // the same answer as supplying no fields, and no throw. Asserted as the
      // whole object rather than a couple of keys: the claim is that EVERY
      // field defaults, and objectContaining is blind to one that stopped.
      expect(lastCallArg(store.updateLight, 1)).toEqual({
        lightType: 'point',
        color: [1, 1, 1],
        intensity: 800,
        shadowsEnabled: false,
        shadowDepthBias: 0.02,
        shadowNormalBias: 1.8,
        range: 20,
        radius: 0,
        innerAngle: 0.4,
        outerAngle: 0.8,
      });
      expect(result.success).toBe(true);
    });

    it('clamps light values to what the field can mean', async () => {
      const { store } = await spawnWith({
        light: { lightType: 'spot', intensity: -5, outerAngle: 3, shadowDepthBias: 1e9 },
      });

      const light = lastCallArg(store.updateLight, 1) as Record<string, number>;
      expect(light.intensity).toBe(0);
      // A cone's half-angle past pi/2 is a hemisphere, not a spotlight.
      expect(light.outerAngle).toBe(Math.PI / 2);
      expect(light.shadowDepthBias).toBe(100);
    });

    it('rounds a fractional value for a field the engine deserializes as u32', async () => {
      // serde has no float-to-int coercion: 1.5 against CollectibleData::value
      // fails the whole payload, and dispatchCommand reports nothing.
      const { store } = await spawnWith({
        gameComponent: 'collectible',
        gameComponentProps: { value: 1.5 },
      });

      const comp = lastCallArg(store.addGameComponent, 1) as { collectible: { value: number } };
      expect(comp.collectible.value).toBe(2);
      expect(Number.isInteger(comp.collectible.value)).toBe(true);
    });

    it('floors a negative value for a u32 field rather than passing it through', async () => {
      const { store } = await spawnWith({
        gameComponent: 'collectible',
        gameComponentProps: { value: -10 },
      });

      expect((lastCallArg(store.addGameComponent, 1) as { collectible: { value: number } }).collectible.value)
        .toBe(0);
    });

    const controllerFrom = (store: { addGameComponent: unknown }): Record<string, number> => {
      const calls = (store.addGameComponent as ReturnType<typeof vi.fn>).mock.calls;
      const controller = calls.find(([, c]) => (c as { type?: string }).type === 'characterController');
      return (controller?.[1] as { characterController: Record<string, number> }).characterController;
    };

    it('validates game component props reaching setup_character too', async () => {
      const { store } = await invoke('setup_character', {
        controller: { speed: 1e6, jumpHeight: -5 },
      }, {
        spawnEntity: vi.fn(() => 'char-1'),
      });

      // 1000 is the engine's own ceiling for `speed`, not a number chosen here
      // — `helpers.test.ts` reads every one of these bounds out of the Rust.
      const cc = controllerFrom(store);
      expect(cc.speed).toBe(1000);
      expect(cc.jumpHeight).toBe(0);
    });

    it('takes the engine default, not the ceiling, for a value f32 cannot hold', async () => {
      // `prop_f32` is `as_f64() as f32` then `is_finite().then(|| clamp(..))`, so a
      // double that overflows f32 answers `None` and the field keeps its `Default`
      // — it is never clamped to `max`. Clamping here instead would leave the store
      // showing 1000 for a controller the engine is running at 5, which is the exact
      // silent split this whole module exists to close.
      const { store } = await invoke('setup_character', {
        controller: { speed: 1e40 },
      }, {
        spawnEntity: vi.fn(() => 'char-1'),
      });

      expect(controllerFrom(store).speed).toBe(5);
    });

    // Each compound tool reaches the builders by its own path, and the defect
    // was precisely that a builder was not on the path production ran. So the
    // other two entry points that consume model-supplied specs get their own
    // assertion rather than inheriting create_scene_from_description's.
    it('validates specs reaching create_level_layout', async () => {
      const { store } = await invoke('create_level_layout', {
        theme: 'platformer',
        obstacles: [{ type: 'cube', position: [0, 0, 0], physics: { bodyType: 'dynamic', restitution: 3 } }],
      }, {
        spawnEntity: vi.fn(() => 'e1'),
      });

      expect((lastCallArg(store.updatePhysics, 1) as Record<string, number>).restitution).toBe(1);
    });

    it('validates specs reaching configure_game_mechanics', async () => {
      mockFindEntityByName.mockReturnValue('e1');
      const { store } = await invoke('configure_game_mechanics', {
        entityConfigs: [{
          entityName: 'Coin',
          gameComponents: [{ type: 'collectible', props: { value: 1.5 } }],
        }],
      });

      const comp = lastCallArg(store.addGameComponent, 1) as { collectible: { value: number } };
      expect(comp.collectible.value).toBe(2);
    });

    // PF-1148: a compound call touches many entities, so each value it did not
    // apply as asked is reported with the entity it landed on — and the store
    // is handed the same report, so the inspector marks the field.
    describe('reporting adjusted values', () => {
      const speedClamp = {
        component: 'movingPlatform', field: 'speed', requested: 99999, applied: 1000, reason: 'clamped',
      };

      it('create_scene_from_description reports and names the entity', async () => {
        const { result, store } = await spawnWith({
          name: 'Lift',
          gameComponent: 'moving_platform',
          gameComponentProps: { speed: 99999 },
        });
        const data = result.result as { corrections: unknown[]; summary: string };
        expect(data.corrections).toEqual([{ ...speedClamp, entityId: 'e1' }]);
        expect(data.summary).toContain(
          '1 value was adjusted to fit the engine’s limits: '
          + '"Lift" Moving Platform speed: you asked for 99999, it was capped at 1000.',
        );
        const report = lastCallArg(store.addGameComponent, 2) as { corrections: unknown[] };
        expect(report.corrections).toEqual([speedClamp]);
      });

      it('create_scene_from_description reports nothing for in-range props', async () => {
        const { result } = await spawnWith({
          name: 'Lift',
          gameComponent: 'moving_platform',
          gameComponentProps: { speed: 4 },
        });
        const data = result.result as { corrections: unknown[]; summary: string };
        expect(data.corrections).toEqual([]);
        expect(data.summary).not.toContain('adjusted');
        expect(data.summary).toContain('Created 1 entities');
      });

      it('create_level_layout reports an obstacle’s adjusted value', async () => {
        const { result } = await invoke('create_level_layout', {
          theme: 'platformer',
          obstacles: [{
            type: 'cube', name: 'Lift', position: [0, 0, 0],
            gameComponent: 'moving_platform', gameComponentProps: { speed: 99999 },
          }],
        }, {
          spawnEntity: vi.fn(() => 'e1'),
        });
        expect((result.result as { corrections: unknown[] }).corrections).toEqual([{ ...speedClamp, entityId: 'e1' }]);
      });

      it('setup_character reports both controller corrections', async () => {
        const { result } = await invoke('setup_character', {
          name: 'Hero',
          controller: { speed: 1e6, jumpHeight: -5 },
        }, {
          spawnEntity: vi.fn(() => 'char-1'),
        });
        expect((result.result as { corrections: unknown[] }).corrections).toEqual([
          { component: 'characterController', field: 'speed', requested: 1e6, applied: 1000, reason: 'clamped', entityId: 'char-1' },
          { component: 'characterController', field: 'jumpHeight', requested: -5, applied: 0, reason: 'clamped', entityId: 'char-1' },
        ]);
      });

      it('configure_game_mechanics reports, and says so in its summary', async () => {
        mockFindEntityByName.mockReturnValue('e1');
        const { result } = await invoke('configure_game_mechanics', {
          entityConfigs: [{
            entityName: 'Coin',
            gameComponents: [{ type: 'collectible', props: { value: 1.5 } }],
          }],
        });
        const data = result.result as { corrections: unknown[]; summary: string };
        expect(data.corrections).toEqual([
          { component: 'collectible', field: 'value', requested: 1.5, applied: 2, reason: 'rounded', entityId: 'e1' },
        ]);
        expect(data.summary).toBe(
          'Configured 1 settings/entities. 1 value was adjusted to fit the engine’s limits: '
          + '"Coin" Collectible value: you asked for 1.5, it was rounded to the whole number 2.',
        );
      });
    });
  });
});

describe('PF-235 compound record maps', () => {
  it('filters inherited scene records across describe, analyze, arrange, and style without mutations', async () => {
    const inheritedNode = makeSceneNode({ entityId: 'ghost', name: 'Inherited ghost', components: ['Mesh3d'] });
    const nodes = Object.create({ ghost: inheritedNode });
    const sceneGraph = { nodes, rootIds: [] };

    const described = await invoke('describe_scene', { detail: 'summary', filterEntityIds: ['ghost'] }, { sceneGraph });
    expect((described.result.result as Record<string, unknown>).entityCount).toBe(0);

    const analyzed = await invoke('analyze_gameplay', {}, {
      sceneGraph,
      allGameComponents: Object.create({ ghost: [{ type: 'characterController' }] }),
      allScripts: Object.create({ ghost: 'inherited' }), inputBindings: [], physicsEnabled: false, environment: { fogEnabled: false },
    });
    expect((analyzed.result.result as Record<string, unknown>).entityCount).toBe(0);
    expect((analyzed.result.result as Record<string, unknown>).mechanics).not.toContain('player_character');

    const arranged = await invoke('arrange_entities', { entityIds: ['ghost'], pattern: 'line' }, { sceneGraph });
    expect(arranged.store.updateTransform).not.toHaveBeenCalled();
    expect((arranged.result.result as Record<string, unknown>).arranged).toBe(0);

    const styled = await invoke('apply_style', { targetEntityIds: ['ghost'], palette: { primary: [1, 0, 0, 1] } }, { sceneGraph });
    expect(styled.store.updateMaterial).not.toHaveBeenCalled();
  });

  it('retains an own __proto__ creation name and relationship in JSON output', async () => {
    const { result, store } = await invoke('create_scene_from_description', {
      entities: [
        { type: 'cube', name: '__proto__' },
        { type: 'sphere', name: 'Child', parentName: '__proto__' },
      ],
    }, { spawnEntity: vi.fn((_type: string, name: string) => `id-${name}`) });

    expect(result.success).toBe(true);
    expect(store.reparentEntity).toHaveBeenCalledWith('id-Child', 'id-__proto__');
    const entityIds = (result.result as { entityIds: Record<string, string> }).entityIds;
    expect(Object.hasOwn(entityIds, '__proto__')).toBe(true);
    expect(JSON.parse(JSON.stringify(entityIds)).__proto__).toBe('id-__proto__');
  });

  it('does not read inherited script, component, or terrain records for an own scene node', async () => {
    const hero = makeSceneNode({ entityId: 'hero', name: 'Hero', components: ['Mesh3d'] });
    const inheritedComponents = [{ type: 'characterController' }];
    const inheritedTerrain = { noiseType: 'perlin', heightScale: 10 };
    const inheritedStore = {
      sceneGraph: { nodes: { hero }, rootIds: ['hero'] },
      allScripts: Object.create({ hero: 'inherited-script' }),
      allGameComponents: Object.create({ hero: inheritedComponents }),
      terrainData: Object.create({ hero: inheritedTerrain }),
      inputBindings: [], physicsEnabled: false, environment: { fogEnabled: false },
    };
    const summary = await invoke('describe_scene', { detail: 'summary' }, inheritedStore);
    expect(summary.result.result).toMatchObject({ entityCount: 1, hasScripts: false });
    const detail = await invoke('describe_scene', { detail: 'full' }, inheritedStore);
    expect(detail.result.result).toMatchObject({ entities: [{
      id: 'hero', hasScript: false, gameComponents: [], terrain: null,
    }] });
    const analysis = await invoke('analyze_gameplay', {}, inheritedStore);
    expect(analysis.result.result).toMatchObject({
      entityRoles: [{ id: 'hero', name: 'Hero', role: 'decoration' }], mechanics: [],
    });

    const ownStore = {
      ...inheritedStore,
      allScripts: { hero: 'own-script' },
      allGameComponents: { hero: inheritedComponents },
      terrainData: { hero: inheritedTerrain },
    };
    const ownDetail = await invoke('describe_scene', { detail: 'full' }, ownStore);
    expect(ownDetail.result.result).toMatchObject({ entities: [{
      id: 'hero', hasScript: true, gameComponents: inheritedComponents, terrain: inheritedTerrain,
    }] });
    const ownAnalysis = await invoke('analyze_gameplay', {}, ownStore);
    expect(ownAnalysis.result.result).toMatchObject({ mechanics: expect.arrayContaining(['player_character', 'scripting']) });
  });
});
