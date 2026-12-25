/**
 * "A platformer where a fox collects berries" (#10464).
 *
 * The real plan builder, the real executors and the real editor store build a
 * 2D game; only the WASM bridge is faked, and it records every command. The
 * tests read the recorded commands the way the engine would: what is drawn,
 * where it stands, what it collides with, and whether the player can get to
 * everything the win condition asks for.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/ai/client', () => ({ fetchAI: vi.fn(async () => '') }));

import foxBerries from '../../../../e2e/fixtures/gdd/fox-berries-2d.json';
import crystalRun3d from '../../../../e2e/fixtures/gdd/crystal-run-3d.json';
import { createTestHarness, type TestHarness } from '@/__integration__/harness';
import { setWinnabilityStateReader } from '@/stores/slices';
import { validateWinnability } from '@/lib/playMode/winnabilityValidator';
import { buildPlan } from '../planBuilder';
import { runPipeline } from '../pipelineRunner';
import { EXECUTOR_REGISTRY } from '../executors';
import { reachableSurfaces, WORLD_GRAVITY_2D, type Surface } from '../layout2d';
import type { ExecutorContext, OrchestratorGDD, OrchestratorPlan } from '../types';

type Bag = Record<string, unknown>;
interface Recorded { command: string; payload: Bag }

function gdd2d(change: (gdd: OrchestratorGDD) => void = () => {}): OrchestratorGDD {
  const gdd = structuredClone(foxBerries) as OrchestratorGDD;
  change(gdd);
  return gdd;
}

/** Remembers every command and puts what is spawned in the scene graph. */
function attachFakeEngine(harness: TestHarness): Recorded[] {
  const recorded: Recorded[] = [];
  harness.dispatch.mockImplementation((command: string, payload: unknown) => {
    const bag = (payload ?? {}) as Bag;
    recorded.push({ command, payload: bag });
    if (command === 'validate_scene') return { success: true };
    if (command === 'spawn_entity' || command === 'spawn_sprite') {
      harness.getState().addNode({
        entityId: String(bag.id),
        name: String(bag.name),
        parentId: null,
        children: [],
        components: [],
        visible: true,
      });
    }
    return undefined;
  });
  return recorded;
}

async function build(harness: TestHarness, gdd: OrchestratorGDD): Promise<{ plan: OrchestratorPlan; recorded: Recorded[] }> {
  const recorded = attachFakeEngine(harness);
  const plan = buildPlan(gdd, 'project-1', 'creator', 100_000);
  const ctx: ExecutorContext = {
    dispatchCommand: harness.dispatch as unknown as ExecutorContext['dispatchCommand'],
    getStore: () => harness.getState(),
    projectType: gdd.projectType,
    userTier: 'creator',
    signal: new AbortController().signal,
    resolveStepOutput: () => undefined,
    resolveStepOutputs: () => [],
  };
  await runPipeline(plan, EXECUTOR_REGISTRY, ctx, {
    onStepComplete: () => {},
    onGateReached: async () => 'approved',
    onPlanStatusChange: () => {},
  } as unknown as Parameters<typeof runPipeline>[3]);
  return { plan, recorded };
}

interface Body {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  patch: Bag;
}

/** Every 2D body with its world size: collider size times entity scale. */
function bodies(recorded: Recorded[]): Body[] {
  const out: Body[] = [];
  for (const { command, payload } of recorded) {
    if (command !== 'spawn_sprite') continue;
    const patch: Bag = {};
    let scale = [1, 1, 1];
    for (const other of recorded) {
      if (other.payload.entityId !== payload.id) continue;
      if (other.command === 'update_physics2d') Object.assign(patch, other.payload);
      if (other.command === 'update_transform' && other.payload.scale) scale = other.payload.scale as number[];
    }
    if (Object.keys(patch).length === 0) continue;
    const size = (patch.size as number[] | undefined) ?? [1, 1];
    const [x, y] = payload.position as number[];
    out.push({
      id: String(payload.id), name: String(payload.name), x, y,
      width: size[0] * scale[0], height: size[1] * scale[1], patch,
    });
  }
  return out;
}

const isSolid = (body: Body) => body.patch.bodyType === 'static' && body.patch.isSensor === false;
const named = (all: Body[], name: string): Body => {
  const found = all.find(body => body.name === name);
  if (!found) throw new Error(`no 2D body named ${name}; there are ${all.map(b => b.name).join(', ')}`);
  return found;
};

function component(recorded: Recorded[], type: string): Bag[] {
  return recorded
    .filter(r => r.command === 'add_game_component' && r.payload.componentType === type)
    .map(r => ({ entityId: r.payload.entityId, ...(r.payload.properties as Bag) }));
}

describe('a generated 2D game', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = createTestHarness();
    setWinnabilityStateReader(() => harness.getState());
  });
  afterEach(() => { setWinnabilityStateReader(null); });

  it('is made of sprites and 2D physics, and of nothing a 2D camera cannot show', async () => {
    const { plan, recorded } = await build(harness, gdd2d());
    expect(plan.steps.filter(s => s.status !== 'completed').map(s => [s.executor, s.error?.message])).toEqual([]);

    const commands = new Set(recorded.map(r => r.command));
    for (const threeD of ['spawn_entity', 'toggle_physics', 'update_physics']) {
      expect(commands).not.toContain(threeD);
    }
    const names = recorded.filter(r => r.command === 'spawn_sprite').map(r => r.payload.name);
    expect(names).toEqual(expect.arrayContaining(['Fox', 'Berry 1', 'Berry 4', 'Pine Tree', 'Ground', 'Platform 1']));
    expect(names).not.toContain('Sun Light');
  });

  it('draws the fox as a fox and the berries as berries', async () => {
    const { recorded } = await build(harness, gdd2d());
    const picture = (name: string) =>
      recorded.find(r => r.command === 'spawn_sprite' && r.payload.name === name)?.payload.textureAssetId;
    expect(picture('Fox')).toBe('builtin:fox');
    expect(picture('Berry 1')).toBe('builtin:berry');
    expect(picture('Pine Tree')).toBe('builtin:tree');
  });

  it('switches 2D physics on before it configures it, with a frame between', async () => {
    const { recorded } = await build(harness, gdd2d());
    const updates = recorded.filter(r => r.command === 'update_physics2d' && 'bodyType' in r.payload);
    expect(updates.length).toBeGreaterThan(8);
    for (const update of updates) {
      const id = update.payload.entityId;
      const spawned = recorded.findIndex(r => r.command === 'spawn_sprite' && r.payload.id === id);
      const toggled = recorded.findIndex(r => r.command === 'toggle_physics2d' && r.payload.entityId === id);
      expect(spawned).toBeGreaterThanOrEqual(0);
      expect(toggled).toBeGreaterThan(spawned);
      expect(recorded.indexOf(update)).toBeGreaterThan(toggled);
    }
    const all = bodies(recorded);
    expect(named(all, 'Fox').patch).toMatchObject({ bodyType: 'dynamic', isSensor: false, lockRotation: true });
    expect(named(all, 'Berry 1').patch).toMatchObject({ bodyType: 'static', isSensor: true });
    expect(named(all, 'Ground').patch).toMatchObject({ bodyType: 'static', isSensor: false });
  });

  it.each([
    ['as designed', () => {}],
    ['with a floaty, slow feel', (g: OrchestratorGDD) => { g.feelDirective.weight = 'floaty'; g.feelDirective.pacing = 'slow'; }],
    ['with a heavy feel', (g: OrchestratorGDD) => { g.feelDirective.weight = 'heavy'; }],
    ['with a light, slow feel', (g: OrchestratorGDD) => { g.feelDirective.weight = 'light'; g.feelDirective.pacing = 'slow'; }],
    ['on a tiny level', (g: OrchestratorGDD) => { g.systems[1].config = { width: 14 }; }],
    ['with platforms out of reach', (g: OrchestratorGDD) => { g.systems[1].config = { width: 40, platforms: [[0, 30], [10, 1.5]] }; }],
    ['with no level and no camera named', (g: OrchestratorGDD) => {
      g.systems = g.systems.filter(s => s.category !== 'world' && s.category !== 'camera');
    }],
  ])('can be won %s: the player reaches every berry with its own jump', async (_label, change) => {
    const { recorded } = await build(harness, gdd2d(change));
    const all = bodies(recorded);
    const fox = named(all, 'Fox');

    // What the player can do, read from what the engine was told.
    const [controller] = component(recorded, 'character_controller');
    expect(controller?.entityId).toBe(fox.id);
    const reach = {
      speed: Number(controller?.speed),
      jumpHeight: Number(controller?.jumpHeight),
      gravityScale: Number(fox.patch.gravityScale),
    };
    const airtime = 2 * Math.sqrt((2 * reach.jumpHeight) / (WORLD_GRAVITY_2D * reach.gravityScale));
    expect(reach.jumpHeight).toBeGreaterThanOrEqual(2);
    expect(airtime).toBeGreaterThan(0.5);
    expect(airtime).toBeLessThan(1.6);
    expect(harness.getState().inputPreset).toBe('platformer');

    const surfaces: Surface[] = all
      .filter(b => isSolid(b) && !b.name.startsWith('Wall'))
      .map(b => ({ left: b.x - b.width / 2, right: b.x + b.width / 2, top: b.y + b.height / 2 }));
    const under = (b: Body) =>
      surfaces.findIndex(s => b.x >= s.left && b.x <= s.right && Math.abs(b.y - 0.5 - s.top) < 0.02);
    const start = under(fox);
    expect(start).toBeGreaterThanOrEqual(0);
    const reachable = reachableSurfaces(surfaces, start, reach);

    const berries = component(recorded, 'collectible').map(c => all.find(b => b.id === c.entityId));
    expect(berries).toHaveLength(4);
    for (const berry of berries) {
      if (!berry) throw new Error('a berry has no body');
      expect(reachable).toContain(surfaces[under(berry)]);
      // Not in the player's hands already on the first frame.
      expect(Math.hypot(berry.x - fox.x, berry.y - fox.y)).toBeGreaterThan(1);
    }
    // No two berries on one spot, or one of them would look missing.
    expect(new Set(berries.map(b => `${b?.x},${b?.y}`)).size).toBe(4);

    const [win] = component(recorded, 'win_condition');
    expect(win).toMatchObject({ conditionType: 'collectAll' });
    const state = harness.getState();
    expect(validateWinnability(state.sceneGraph, state.allGameComponents).winnable).toBe(true);
  });

  it.each(['floaty', 'light', 'medium', 'heavy', 'weighty'] as const)(
    'uses the whole level: with a %s feel there is a berry on every platform and one on the floor',
    async weight => {
      const { recorded } = await build(harness, gdd2d(g => { g.feelDirective.weight = weight; }));
      const all = bodies(recorded);
      const tops = all
        .filter(b => b.name.startsWith('Platform') || b.name === 'Ground')
        .map(b => b.y + b.height / 2);
      const berryFeet = all.filter(b => b.name.startsWith('Berry')).map(b => b.y - 0.5);
      expect(tops).toHaveLength(4);
      for (const top of tops) {
        expect(berryFeet.filter(feet => Math.abs(feet - top) < 0.02), `on the surface at ${top}`).toHaveLength(1);
      }
    },
  );

  it('keeps the player in the level: a floor below and a wall at each end', async () => {
    const { recorded } = await build(harness, gdd2d());
    const all = bodies(recorded);
    const ground = named(all, 'Ground');
    const [controller] = component(recorded, 'character_controller');
    for (const [name, end] of [['Wall West', -1], ['Wall East', 1]] as const) {
      const wall = named(all, name);
      expect(isSolid(wall)).toBe(true);
      expect(wall.x).toBeCloseTo(ground.x + (end * ground.width) / 2);
      const highestTop = Math.max(...all.filter(b => b.name.startsWith('Platform')).map(b => b.y + b.height / 2));
      expect(wall.y + wall.height / 2).toBeGreaterThan(highestTop + Number(controller?.jumpHeight));
    }
  });

  it('follows the player with a camera that is saved with the scene and never drawn', async () => {
    const { recorded } = await build(harness, gdd2d());
    const camera = recorded.find(r => r.command === 'spawn_sprite' && r.payload.name === 'Game Camera');
    const id = camera?.payload.id;
    expect(id).toBeDefined();
    expect(recorded).toContainEqual({ command: 'set_visibility', payload: { entityId: id, visible: false } });
    expect(recorded).toContainEqual({ command: 'set_active_game_camera', payload: { entityId: id } });
    const fox = named(bodies(recorded), 'Fox');
    expect(recorded.find(r => r.command === 'set_game_camera')?.payload).toMatchObject({
      entityId: id, mode: 'sideScroller', targetEntity: fox.id,
    });
    // At the engine's zoom of 1, a character would be one pixel tall.
    const view = recorded.find(r => r.command === 'update_camera_2d')?.payload;
    expect(Number(view?.zoom)).toBeGreaterThan(20);
    // Limits of the scene before would hold the camera back.
    expect(view).toMatchObject({ pixelPerfect: false, bounds: null });
  });

  it('makes one player of a design that names its hero in every scene', async () => {
    const { recorded } = await build(harness, gdd2d(g => {
      g.scenes.push({ ...g.scenes[0], name: 'Level 2', entities: g.scenes[0].entities.map(e => ({ ...e })) });
    }));
    expect(recorded.filter(r => r.command === 'spawn_sprite' && r.payload.name === 'Fox')).toHaveLength(1);
  });

  it('puts the goal at the far end and brings a defeated player back to the start', async () => {
    const { recorded } = await build(harness, gdd2d(g => {
      g.systems[3] = { ...g.systems[3], type: 'reach-the-exit' };
      g.systems.push({ category: 'challenge', type: 'enemies', config: {}, priority: 'core', dependsOn: [] });
      g.scenes[0].entities.push(
        { name: 'Den', role: 'trigger', systems: [], appearance: 'primitive:cube' },
        { name: 'Slug', role: 'enemy', systems: [], appearance: 'primitive:cube' },
      );
    }));
    const all = bodies(recorded);
    const fox = named(all, 'Fox');
    const den = named(all, 'Den');
    expect(den.x - fox.x).toBeGreaterThan(20);
    expect(component(recorded, 'win_condition')[0]).toMatchObject({ conditionType: 'reachGoal', targetEntityId: den.id });

    // The enemy walks its stretch of floor. A chase would fly at the player.
    expect(component(recorded, 'follower')).toEqual([]);
    const slug = named(all, 'Slug');
    const [patrol] = component(recorded, 'moving_platform');
    expect(patrol?.entityId).toBe(slug.id);
    const ends = (patrol?.waypoints as number[][]).map(w => slug.x + w[0]);
    expect(Math.min(...ends)).toBeGreaterThan(fox.x + 1.5);
    expect((patrol?.waypoints as number[][]).every(w => w[1] === 0)).toBe(true);

    const health = component(recorded, 'health').find(c => c.entityId === fox.id);
    expect((health?.respawnPoint as number[]).slice(0, 2)).toEqual([fox.x, fox.y]);
  });

  it('has no gravity and a floor to walk on when it is seen from above', async () => {
    const { recorded } = await build(harness, gdd2d(g => {
      g.description = 'a top-down game where a fox collects berries';
      g.systems[0].type = 'top-down';
      g.systems[1] = { ...g.systems[1], type: 'forest', config: {} };
      g.systems[2].type = 'top-down';
    }));
    const all = bodies(recorded);
    expect(named(all, 'Fox').patch.gravityScale).toBe(0);
    expect(all.map(b => b.name)).not.toContain('Ground');
    expect(all.filter(b => b.name.startsWith('Wall'))).toHaveLength(4);
    expect(harness.getState().inputPreset).toBe('topdown');
  });

  it('leaves a 3D game as it was', async () => {
    const { recorded } = await build(harness, crystalRun3d as unknown as OrchestratorGDD);
    const commands = new Set(recorded.map(r => r.command));
    expect(commands).toContain('spawn_entity');
    expect(commands).toContain('update_physics');
    for (const twoD of ['spawn_sprite', 'toggle_physics2d', 'update_physics2d', 'update_camera_2d']) {
      expect(commands).not.toContain(twoD);
    }
  });
});
