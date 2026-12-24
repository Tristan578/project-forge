/**
 * Runs every tool in the manifest with a call that follows the manifest.
 *
 * It must be accepted: `update_transform` published `[x, y, z]` and asked for `{ x, y, z }`,
 * so the assistant could not move anything. And no tool may mix up two objects (#10647,
 * #10661).
 *
 * A is selected and the store is full of what A has. Every tool that names an object is then
 * called for B, right away and after `select_entity` for B, when the store still has A's
 * values. Nothing of A may be sent to the engine for B, or come back as B's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import manifest from '@/data/commands.json';
import { useEditorStore, setCommandDispatcher } from '@/stores/editorStore';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { executeToolCall } from '../../executor';

// It throws outside a browser, and with it every command.
vi.mock('@vercel/analytics', () => ({ track: vi.fn() }));

/** In every string and number that belongs to A. */
const NAME = 'only-in-a';
const NUMBER = 0.7391;

interface Schema {
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  minItems?: number;
  minimum?: number;
}
const commands = (manifest as { commands: Array<{ name: string; parameters?: Schema }> }).commands;

/** The object parameters of a tool, except the ones that name a second object. */
const OBJECT_PARAMETERS = ['entityId', 'targetEntityId', 'entityIdA'];
const namesObject = ({ parameters }: { parameters?: Schema }) => OBJECT_PARAMETERS.some((key) => parameters?.properties?.[key]);

/** An example value of a schema. Every parameter is given, so that no path is left out. */
function example(schema: Schema, key: string): unknown {
  if (/entityids$/i.test(key)) return ['b', 'c'];
  if (/entityidb$/i.test(key)) return 'c';
  if (/(entityid|targetentity)$/i.test(key)) return 'b';
  if (schema.enum) return schema.enum[0];
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'object') return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, s]) => [k, example(s, k)]));
  if (type === 'array') return Array.from({ length: schema.minItems ?? 3 }, () => example(schema.items ?? { type: 'number' }, ''));
  if (type === 'boolean') return true;
  if (type === 'number' || type === 'integer') return Math.max(1, schema.minimum ?? 1);
  if (/color$/i.test(key)) return '#112233';
  return 'text';
}

const component = { [NAME]: NUMBER, name: NAME, source: NAME, enabled: true };
const animation = { availableClips: [{ name: NAME, durationSecs: NUMBER }], activeClipName: NAME, isPlaying: true };
const node = (entityId: string) => ({ entityId, name: `Object ${entityId}`, parentId: null, children: [], components: [], visible: true });

const before = useEditorStore.getState();
let sent: Array<[string, unknown]>;

function start(): void {
  sent = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  setCommandDispatcher((command, payload) => {
    if (command === 'get_object_state') {
      const { entityId, requestId } = payload as { entityId: string; requestId: string };
      const has = entityId === 'a' ? component : null;
      offerEngineAnswer('OBJECT_STATE', {
        entityId, requestId, found: true, name: `Object ${entityId}`, transform: has,
        // B has a material and a light, and nothing else.
        material: { emissive: [0, 0, 0, 1] }, light: {}, physics: has, joint: has, particle: has, script: has,
        shader: has, animation: has, animationClip: has, animationGraph: has,
        physicsEnabled: false, physics2dEnabled: false, particleEnabled: false,
      });
      return { success: true };
    }
    sent.push([command, payload]);
    return { success: true };
  });
  const ofA = { a: component };
  useEditorStore.setState({
    primaryId: 'a',
    selectedIds: new Set(['a']),
    engineMode: 'edit',
    sceneGraph: { nodes: { a: node('a'), b: node('b'), c: node('c') }, rootIds: ['a', 'b', 'c'] },
    primaryName: NAME, primaryTransform: component, primaryMaterial: component, primaryLight: component,
    primaryPhysics: component, physicsEnabled: true, primaryJoint: component, primaryParticle: component,
    particleEnabled: true, primaryScript: component, primaryShaderEffect: component,
    primaryAnimation: animation, primaryAnimationClip: component, primaryGameComponents: [component],
    allScripts: ofA, entityAudio: ofA, allGameComponents: { a: [component] }, allGameCameras: ofA, reverbZones: ofA,
    terrainData: ofA, sprites: ofA, physics2d: ofA, joints2d: ofA, tilemaps: ofA, skeletons2d: ofA,
  } as unknown as Partial<ReturnType<typeof useEditorStore.getState>>);
}

afterEach(() => {
  vi.restoreAllMocks();
  useEditorStore.setState(before, true);
});

describe('every tool accepts a call that follows the manifest, and keeps to its object', () => {
  it('finds the tools', () => {
    expect(commands.length).toBeGreaterThan(300);
    expect(commands.filter(namesObject).length).toBeGreaterThan(100);
  });

  it.each(commands.map((tool) => [tool.name, tool] as const))('%s', async (name, tool) => {
    const { parameters } = tool;
    const args = example({ ...parameters, type: 'object' }, '') as Record<string, unknown>;
    for (const selectFirst of [false, true]) {
      start();
      if (selectFirst) {
        await executeToolCall('select_entity', { entityId: 'b' }, useEditorStore.getState());
        expect(useEditorStore.getState().primaryId).toBe('b');
      }
      sent = [];
      const answer = await executeToolCall(name, args, useEditorStore.getState());
      expect(answer.error ?? '').not.toContain('Invalid arguments');
      if (!namesObject(tool)) return;
      for (const text of [JSON.stringify(sent), JSON.stringify(answer)]) {
        expect(text).not.toContain(NAME);
        expect(text).not.toContain(String(NUMBER));
      }
    }
  });
});

describe('partial changes', () => {
  // The engine keeps the other values (`core/partial_change.rs` and the patches beside it).
  it.each([
    ['update_material', { metallic: 0.5 }],
    ['update_light', { intensity: 5 }],
    ['set_particle', { maxParticles: 500 }],
  ])('%s sends the given values and no others', async (name, change) => {
    start();
    for (const entityId of ['a', 'b']) {
      expect((await executeToolCall(name, { entityId, ...change }, useEditorStore.getState())).success).toBe(true);
      expect(sent.at(-1)).toEqual([name, { entityId, ...change }]);
    }
  });

  it('says that an object has no such part, or does not exist', async () => {
    start();
    setCommandDispatcher((command, payload) => {
      if (command === 'get_object_state') {
        const { entityId, requestId } = payload as { entityId: string; requestId: string };
        offerEngineAnswer('OBJECT_STATE', { entityId, requestId, name: 'Lamp', found: entityId === 'b', material: null });
      }
      return { success: true };
    });
    const call = (entityId: string) => executeToolCall('update_material', { entityId, metallic: 1 }, useEditorStore.getState());
    expect((await call('b')).error).toBe('Lamp has no material, so nothing changed.');
    expect((await call('gone')).error).toContain('no object with id gone');
  });
});

describe('arguments that a tool does not know', () => {
  it('are named in the answer', async () => {
    start();
    const { result } = await executeToolCall('update_material', { entityId: 'b', roughness: 0.2, metallic: 1 }, useEditorStore.getState());
    expect(result).toEqual({ ignoredParameters: { names: ['roughness'], note: expect.stringContaining('update_material') } });
    const known = await executeToolCall('update_material', { entityId: 'b', metallic: 1 }, useEditorStore.getState());
    expect(known.result).toBeUndefined();
  });

  it('are refused inside an effect', async () => {
    start();
    const { success, error } = await executeToolCall('update_post_processing', { bloom: { strength: 1 } }, useEditorStore.getState());
    expect(success).toBe(false);
    expect(error).toContain('strength');
  });
});
