/**
 * Tests for the game modification engine (PF-576).
 * Covers plan generation, parsing, execution, scope filtering,
 * and error handling.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
  parseModificationPlan,
  executeModificationPlan,
  planModification,
  buildModificationRequest,
  describeStep,
  filterEntitiesByScope,
  type ModificationPlan,
} from '../gameModifier';
import { buildSceneContext, type SceneContext, type SceneContextStore } from '../sceneContext';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function createMockSceneContext(overrides?: Partial<SceneContext>): SceneContext {
  return {
    entities: [
      { id: 'e1', name: 'Player', type: 'mesh', components: ['Mesh3d', 'Transform'], visible: true, parentId: null },
      { id: 'e2', name: 'Enemy', type: 'mesh', components: ['Mesh3d', 'Transform'], visible: true, parentId: null },
      { id: 'e3', name: 'Sun', type: 'directional_light', components: ['DirectionalLight'], visible: true, parentId: null },
    ],
    selectedIds: ['e1'],
    sceneSettings: {
      ambientLight: { color: [1, 1, 1], brightness: 0.3 },
      environment: { clearColor: [0.1, 0.1, 0.1], fogEnabled: false, skyboxPreset: null },
      engineMode: 'edit',
    },
    ...overrides,
  };
}

function createValidPlanJSON(overrides?: Partial<ModificationPlan>): string {
  const plan: ModificationPlan = {
    steps: [
      {
        action: 'update',
        entityId: 'e2',
        component: 'physics',
        changes: { gravityScale: 2.0 },
        command: 'update_physics',
      },
    ],
    affectedEntities: ['e2'],
    summary: 'Increased enemy gravity scale',
    confidence: 0.9,
    ...overrides,
  };
  return JSON.stringify(plan);
}

// ---------------------------------------------------------------------------
// parseModificationPlan
// ---------------------------------------------------------------------------

describe('parseModificationPlan', () => {
  it('parses a valid JSON plan', () => {
    const plan = parseModificationPlan(createValidPlanJSON());
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].action).toBe('update');
    expect(plan.steps[0].entityId).toBe('e2');
    expect(plan.steps[0].command).toBe('update_physics');
    expect(plan.affectedEntities).toEqual(['e2']);
    expect(plan.summary).toBe('Increased enemy gravity scale');
    expect(plan.confidence).toBe(0.9);
  });

  it('handles markdown code fences', () => {
    const wrapped = '```json\n' + createValidPlanJSON() + '\n```';
    const plan = parseModificationPlan(wrapped);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].command).toBe('update_physics');
  });

  it('handles code fences without language tag', () => {
    const wrapped = '```\n' + createValidPlanJSON() + '\n```';
    const plan = parseModificationPlan(wrapped);
    expect(plan.steps).toHaveLength(1);
  });

  it('clamps confidence to [0, 1]', () => {
    const plan = parseModificationPlan(createValidPlanJSON({ confidence: 5.0 }));
    expect(plan.confidence).toBe(1);

    const plan2 = parseModificationPlan(createValidPlanJSON({ confidence: -2 }));
    expect(plan2.confidence).toBe(0);
  });

  it('defaults confidence to 0.5 if missing', () => {
    const json = JSON.stringify({
      steps: [{ action: 'update', entityId: 'e1', component: 'transform', changes: {}, command: 'update_transform' }],
      affectedEntities: ['e1'],
      summary: 'test',
    });
    const plan = parseModificationPlan(json);
    expect(plan.confidence).toBe(0.5);
  });

  it('derives affectedEntities from steps when missing', () => {
    const json = JSON.stringify({
      steps: [
        { action: 'update', entityId: 'e1', component: 'material', changes: {}, command: 'update_material' },
        { action: 'update', entityId: 'e2', component: 'material', changes: {}, command: 'update_material' },
      ],
      summary: 'changed materials',
    });
    const plan = parseModificationPlan(json);
    expect(plan.affectedEntities).toEqual(['e1', 'e2']);
  });

  it('generates default summary when missing', () => {
    const json = JSON.stringify({
      steps: [{ action: 'add', component: 'transform', changes: {}, command: 'spawn_entity' }],
    });
    const plan = parseModificationPlan(json);
    expect(plan.summary).toBe('1 modification step(s) planned');
  });

  it('keeps a step whose action it does not know, because the command decides', () => {
    const json = JSON.stringify({ steps: [{ action: 'change', component: 'material', changes: {}, command: 'update_material' }], summary: 's', confidence: 1 });
    expect(parseModificationPlan(json).steps).toEqual([expect.objectContaining({ action: 'update', command: 'update_material' })]);
  });

  it('throws on non-JSON input', () => {
    expect(() => parseModificationPlan('not json at all')).toThrow('did not answer with a plan');
  });

  it('throws on non-object response', () => {
    expect(() => parseModificationPlan('"just a string"')).toThrow('AI response is not an object');
  });

  it('throws when steps array is missing', () => {
    expect(() => parseModificationPlan(JSON.stringify({ summary: 'no steps' }))).toThrow('missing "steps" array');
  });

  it('handles steps with missing optional fields gracefully', () => {
    const json = JSON.stringify({
      steps: [{ action: 'add', component: 'transform', command: 'spawn_entity' }],
      summary: 'spawn',
      confidence: 0.7,
    });
    const plan = parseModificationPlan(json);
    expect(plan.steps[0].entityId).toBeUndefined();
    expect(plan.steps[0].changes).toEqual({});
  });

  it('handles multi-step plans', () => {
    const json = JSON.stringify({
      steps: [
        { action: 'update', entityId: 'e1', component: 'transform', changes: { position: [0, 5, 0] }, command: 'update_transform' },
        { action: 'update', entityId: 'e2', component: 'material', changes: { baseColor: [1, 0, 0, 1] }, command: 'update_material' },
        { action: 'update', entityId: 'e3', component: 'light', changes: { intensity: 5.0 }, command: 'update_light' },
      ],
      affectedEntities: ['e1', 'e2', 'e3'],
      summary: 'Multiple entity updates',
      confidence: 0.85,
    });
    const plan = parseModificationPlan(json);
    expect(plan.steps).toHaveLength(3);
    expect(plan.affectedEntities).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// executeModificationPlan
// ---------------------------------------------------------------------------

describe('executeModificationPlan', () => {
  const run = vi.fn<(tool: string, args: Record<string, unknown>) => Promise<{ success: boolean; error?: string; result?: unknown }>>();
  const planOf = (...steps: Array<Partial<ModificationPlan['steps'][number]>>): ModificationPlan => ({
    steps: steps.map((step) => ({ action: 'update', component: 'x', changes: {}, command: 'update_material', ...step })),
    affectedEntities: [], summary: 'test', confidence: 1,
  });

  beforeEach(() => {
    run.mockReset();
    run.mockResolvedValue({ success: true });
  });

  it('runs each step as a tool, one after the other', async () => {
    const results = await executeModificationPlan(planOf(
      { command: 'update_transform', entityId: 'e1', changes: { position: [0, 5, 0] } },
      { command: 'update_environment', entityId: 'e1', changes: { fogEnabled: true } },
      { command: 'delete_entities', entityId: 'e2' },
      { command: 'delete_entities', changes: { entityIds: ['e2', 'e3'] } },
    ), run, () => false);
    expect(run.mock.calls).toEqual([
      ['update_transform', { entityId: 'e1', position: [0, 5, 0] }],
      ['update_environment', { fogEnabled: true }],
      ['delete_entities', { entityIds: ['e2'] }],
      ['delete_entities', { entityIds: ['e2', 'e3'] }],
    ]);
    expect(results.every((r) => r.success)).toBe(true);
  });

  it.each(['set_environment', 'set_script', 'constructor', ''])('does not run %j, and says which change was not made', async (command) => {
    const results = await executeModificationPlan(planOf({ command, component: 'weather' }, {}), run, () => false);
    expect(results[0]).toMatchObject({ success: false, error: expect.stringContaining('this change was not made'), step: { component: 'weather' } });
    expect(results[1].success).toBe(true);
    expect(run).toHaveBeenCalledOnce();
  });

  it('gives the reason of a tool that fails, and goes on', async () => {
    run.mockResolvedValueOnce({ success: false, error: 'Lamp has no material' }).mockRejectedValueOnce(new Error('Engine error'));
    const results = await executeModificationPlan(planOf({}, {}, {}), run, () => false);
    expect(results.map(({ success, error }) => [success, error])).toEqual([
      [false, 'Lamp has no material'], [false, 'Engine error'], [true, undefined],
    ]);
  });

  it('changes nothing beyond the selected objects, except what the plan adds', async () => {
    run.mockResolvedValueOnce({ success: true, result: { entityId: 'real' } });
    const results = await executeModificationPlan(planOf(
      { command: 'spawn_entity', changes: { id: 'new', entityType: 'cube' } },
      { entityId: 'new' }, { entityId: 'e1' }, { entityId: 'e2' },
      { command: 'delete_entities', changes: { entityIds: ['e1', 'e2'] } }, { command: 'set_skybox', entityId: 'e1' },
    ), run, () => false, ['e1']);
    expect(results.map(({ success }) => success)).toEqual([true, true, true, false, false, false]);
    expect(results[3].error).toContain('beyond the selected objects');
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('passes on what a tool did not use, or will do later', async () => {
    run.mockResolvedValueOnce({ success: true, result: { ignoredParameters: { names: ['roughness'] } } })
      .mockResolvedValueOnce({ success: true, result: { note: 'It shows later.' } })
      .mockResolvedValueOnce({ success: true, result: { warning: 'The preset sets every value.' } });
    const [ignored, later, warned] = await executeModificationPlan(planOf({}, {}, {}), run, () => false);
    expect(warned.note).toBe('The preset sets every value.');
    expect(ignored.note).toContain('roughness');
    expect(later.note).toBe('It shows later.');
  });
});

// ---------------------------------------------------------------------------
// filterEntitiesByScope
// ---------------------------------------------------------------------------

describe('filterEntitiesByScope', () => {
  const entities = [
    { id: 'e1', name: 'Player', type: 'mesh', components: ['Mesh3d'], visible: true, parentId: null },
    { id: 'e2', name: 'Enemy', type: 'mesh', components: ['Mesh3d'], visible: true, parentId: null },
    { id: 'e3', name: 'Light', type: 'point_light', components: ['PointLight'], visible: true, parentId: null },
  ];

  it('returns only selected entities for "selected" scope', () => {
    const result = filterEntitiesByScope(entities, ['e1'], 'selected');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('e1');
  });

  it('returns nothing for "selected" scope when no selection', () => {
    const result = filterEntitiesByScope(entities, [], 'selected');
    expect(result).toHaveLength(0);
  });

  it('returns all entities for "scene" scope', () => {
    const result = filterEntitiesByScope(entities, ['e1'], 'scene');
    expect(result).toHaveLength(3);
  });

  it('returns all entities for "all" scope', () => {
    const result = filterEntitiesByScope(entities, [], 'all');
    expect(result).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// buildModificationPrompt
// ---------------------------------------------------------------------------

describe('buildModificationRequest', () => {
  const build = (request: Parameters<typeof buildModificationRequest>[0], overrides?: Partial<SceneContext>, values?: Parameters<typeof buildModificationRequest>[2]) =>
    buildModificationRequest(request, createMockSceneContext(overrides), values);

  it('sends the request as the message, and the objects as the scene', () => {
    const { prompt, sceneContext } = build({ description: 'make enemies faster' });
    expect(prompt).toContain('make enemies faster');
    expect(prompt).not.toContain('Enemy');
    for (const name of ['Player', 'Enemy', 'Sun']) expect(sceneContext).toContain(name);
    expect(build({ description: 'x' }, { entities: [] }).sceneContext).toContain('(empty scene)');
  });

  it('lists only the selected objects for that scope, and never the scene when nothing is selected', () => {
    const selected = build({ description: 'x', scope: 'selected' });
    expect(selected.prompt).toContain('Scope: selected');
    expect(selected.sceneContext).not.toContain('Enemy');
    expect(() => build({ description: 'x', scope: 'selected' }, { selectedIds: [] })).toThrow('Select an object first');
  });

  it('gives the current values that a step can set, and only within its room', () => {
    const material = { baseColor: [1, 0, 0, 1], metallic: 0.123456, uvScale: [1, 1] };
    const object = (id: string) => [id, { entityId: id, found: true, name: id, transform: { position: [1, 2, 3], rotation: [0, Math.PI / 2, 0], scale: [1, 1, 1] }, material, light: null, physics: { friction: 0.5 }, physicsEnabled: false }] as const;
    const follower = { type: 'follower', follower: { speed: 3 } };
    const values = (ids: string[]) => ({ objects: new Map(ids.map(object)), components: { e2: [follower] } }) as unknown as Parameters<typeof buildModificationRequest>[2];
    const { sceneContext } = build({ description: 'x' }, undefined, values(['e2']));
    expect(sceneContext).toContain('"rotation":[0,90,0]');
    expect(sceneContext).toContain('"metallic":0.123');
    expect(sceneContext).toContain('follower {"speed":3}');
    expect(sceneContext).not.toMatch(/uvScale|friction/);

    const many = Array.from({ length: 2000 }, (_, i) => ({ id: `o${i}`, name: `Object ${i}`, type: 'mesh', components: ['Mesh3d'], visible: true, parentId: null }));
    const large = build({ description: 'x' }, { entities: many }, values(many.map(({ id }) => id))).sceneContext;
    expect(large).toContain('Object 1999');
    expect(large.length).toBeLessThan(300_000);
  });
});

describe('describeStep', () => {
  const plan: ModificationPlan = {
    steps: [
      { action: 'add', component: 'object', command: 'spawn_entity', changes: { id: 'new', name: 'Lamp', entityType: 'cube' } },
      { action: 'update', component: 'material', command: 'update_material', entityId: 'new', changes: {} },
      { action: 'update', component: 'speed', command: 'update_game_component', entityId: 'e2', changes: { componentType: 'follower', properties: { speed: 6 } } },
      { action: 'remove', component: 'health', command: 'remove_game_component', entityId: 'e2', changes: { componentName: 'health' } },
      { action: 'update', component: 'sky', command: 'set_skybox', changes: { preset: 'night' } },
      { action: 'update', component: 'weather', command: 'set_weather', changes: {} },
    ],
    affectedEntities: [], summary: '', confidence: 1,
  };

  it('says in words what a step does, without ids or names of commands', () => {
    expect(plan.steps.map((step) => describeStep(step, (id) => (id === 'e2' ? 'Enemy' : undefined), plan))).toEqual([
      'Add "Lamp"', 'Change the look of "Lamp"', 'Change the behaviour of "Enemy" (follower, speed)', 'Take behaviour from "Enemy" (health)',
      'Change the sky', 'weather (cannot be changed here)',
    ]);
  });

  it('names the new object, and not one of the scene that has the same id', () => {
    const paint = { action: 'update' as const, component: 'material', command: 'update_material', entityId: 'tree', changes: {} };
    const spawn = (name?: string) => ({ action: 'add' as const, component: 'object', command: 'spawn_entity', changes: { id: 'tree', name } });
    const say = (...steps: ModificationPlan['steps']) => steps.map((step) => describeStep(step, () => 'Old oak', { ...plan, steps }));
    expect(say({ ...paint }, spawn('Crate'), paint)).toEqual(['Change the look of "Old oak"', 'Add "Crate"', 'Change the look of "Crate"']);
    expect(say(spawn(), paint)[1]).toBe('Change the look of the new object');
  });
});

// ---------------------------------------------------------------------------
// buildSceneContext
// ---------------------------------------------------------------------------

describe('buildSceneContext', () => {
  it('extracts entities from scene graph', () => {
    const store: SceneContextStore = {
      sceneGraph: {
        nodes: {
          'e1': { entityId: 'e1', name: 'Cube', parentId: null, children: [], components: ['Mesh3d', 'Transform'], visible: true },
          'e2': { entityId: 'e2', name: 'Light', parentId: null, children: [], components: ['PointLight'], visible: false },
        },
        rootIds: ['e1', 'e2'],
      },
      selectedIds: new Set(['e1']),
      ambientLight: { color: [1, 1, 1], brightness: 0.5 },
      environment: { clearColor: [0, 0, 0], fogEnabled: false, skyboxPreset: null },
      engineMode: 'edit',
    };

    const ctx = buildSceneContext(store);
    expect(ctx.entities).toHaveLength(2);
    expect(ctx.entities[0].name).toBe('Cube');
    expect(ctx.entities[0].type).toBe('mesh');
    expect(ctx.entities[1].name).toBe('Light');
    expect(ctx.entities[1].type).toBe('point_light');
    expect(ctx.entities[1].visible).toBe(false);
    expect(ctx.selectedIds).toEqual(['e1']);
    expect(ctx.sceneSettings).toHaveProperty('ambientLight');
    expect(ctx.sceneSettings).toHaveProperty('environment');
  });

  it('handles empty scene', () => {
    const store: SceneContextStore = {
      sceneGraph: { nodes: {}, rootIds: [] },
      selectedIds: new Set(),
      ambientLight: { color: [1, 1, 1], brightness: 0.3 },
      environment: { clearColor: [0, 0, 0], fogEnabled: false, skyboxPreset: null },
      engineMode: 'edit',
    };

    const ctx = buildSceneContext(store);
    expect(ctx.entities).toHaveLength(0);
    expect(ctx.selectedIds).toHaveLength(0);
  });

  it('infers entity types correctly', () => {
    const store: SceneContextStore = {
      sceneGraph: {
        nodes: {
          'a': { entityId: 'a', name: 'Terrain', parentId: null, children: [], components: ['TerrainEnabled', 'Mesh3d'], visible: true },
          'b': { entityId: 'b', name: 'DLight', parentId: null, children: [], components: ['DirectionalLight'], visible: true },
          'c': { entityId: 'c', name: 'SLight', parentId: null, children: [], components: ['SpotLight'], visible: true },
          'd': { entityId: 'd', name: 'Spr', parentId: null, children: [], components: ['SpriteData'], visible: true },
          'e': { entityId: 'e', name: 'Empty', parentId: null, children: [], components: ['Transform'], visible: true },
        },
        rootIds: ['a', 'b', 'c', 'd', 'e'],
      },
      selectedIds: new Set(),
      ambientLight: { color: [1, 1, 1], brightness: 0.3 },
      environment: { clearColor: [0, 0, 0], fogEnabled: false, skyboxPreset: null },
      engineMode: 'edit',
    };

    const ctx = buildSceneContext(store);
    const typeMap = Object.fromEntries(ctx.entities.map((e) => [e.name, e.type]));
    expect(typeMap['Terrain']).toBe('terrain');
    expect(typeMap['DLight']).toBe('directional_light');
    expect(typeMap['SLight']).toBe('spot_light');
    // PF-1162: 'SpriteData' is not emitted by the engine wire contract and a
    // componentless node has nothing to match, so both fall through the shared
    // helper to 'unknown' (previously the private copies returned 'sprite' and
    // 'entity' respectively).
    expect(typeMap['Spr']).toBe('unknown');
    expect(typeMap['Empty']).toBe('unknown');
  });
});

// ---------------------------------------------------------------------------
// planModification
// ---------------------------------------------------------------------------

describe('planModification', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** What /api/chat sends: a stream of events, and not a JSON object. */
  function answer(text: string) {
    const half = Math.ceil(text.length / 2);
    const events = [text.slice(0, half), text.slice(half)].map((delta) => `data: ${JSON.stringify({ type: 'text-delta', id: '1', delta })}\n\n`).join('');
    const bytes = new TextEncoder().encode(`${events}data: [DONE]\n\n`);
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        // The network cuts where it likes: here in the middle of the first event.
        for (const chunk of [bytes.slice(0, 20), bytes.slice(20)]) controller.enqueue(chunk);
        controller.close();
      },
    }), { headers: { 'x-vercel-ai-ui-message-stream': 'v1' } }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('names its task, leaves the instructions to the server, and reads the plan out of the stream', async () => {
    const fetchMock = answer(createValidPlanJSON());
    const plan = await planModification({ description: 'make it red' }, createMockSceneContext());
    expect(plan.steps).toHaveLength(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.task).toBe('plan_changes');
    expect(body.systemOverride).toBeUndefined();
    expect(body.sceneContext).toContain('Enemy');
    expect(JSON.stringify(body.messages)).toContain('make it red');
  });

  it('says so when the answer is no plan', async () => {
    answer('Sure, I made it red!');
    await expect(planModification({ description: 'make it blue' }, createMockSceneContext())).rejects.toThrow('did not answer with a plan');
  });
});
