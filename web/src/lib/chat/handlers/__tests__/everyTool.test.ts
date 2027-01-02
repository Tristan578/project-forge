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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '@/data/commands.json';
import { useEditorStore, setCommandDispatcher } from '@/stores/editorStore';
import { ENGINE_ANSWER_TIMEOUT_MS, offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { executeToolCall } from '../../executor';
import { formatToolResultOutput } from '../../toolResultOutput';

// It throws outside a browser, and with it every command.
vi.mock('@vercel/analytics', () => ({ track: vi.fn() }));

/** In every string and number that belongs to A. */
const NAME = 'only-in-a';
const NUMBER = 0.7391;

interface Schema {
  type?: string | string[];
  enum?: unknown[];
  anyOf?: Schema[];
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

/** How many forms the parameter with the most forms can have. */
const formsOf = (schema: Schema): number => Math.max(
  schema.anyOf?.length ?? 1,
  ...[...schema.anyOf ?? [], ...Object.values(schema.properties ?? {}), ...(schema.items ? [schema.items] : [])].map(formsOf),
);

/** An example value of a schema. Every parameter is given, so that no path is left out. */
function example(schema: Schema, key: string, form = 0): unknown {
  if (/entityids$/i.test(key)) return ['b', 'c'];
  if (/entityidb$/i.test(key)) return 'c';
  if (/(entityid|targetentity)$/i.test(key)) return 'b';
  if (schema.anyOf) return example(schema.anyOf[Math.min(form, schema.anyOf.length - 1)], key, form);
  if (schema.enum) return schema.enum[0];
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'object') return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, s]) => [k, example(s, k, form)]));
  if (type === 'array') return Array.from({ length: schema.minItems ?? 3 }, () => example(schema.items ?? { type: 'number' }, '', form));
  if (type === 'boolean') return true;
  if (type === 'number' || type === 'integer') return Math.max(1, schema.minimum ?? 1);
  if (/color$/i.test(key)) return '#112233';
  return 'text';
}

/** Why a call that follows the manifest can still be refused here. A crash is not among them. */
const EXPECTED_REFUSAL = new RegExp([
  'not found', 'No library script has', 'No .+ (for|on) entity', 'has no .+ component', 'is not a terrain', 'No idea with id', // B has only what `start` gives it
  'No (2D camera|world data|performance|cutscene)', 'Already in edit mode', 'Not (in play mode|paused)', 'Start Play first', 'in Play', "can't be won yet",
  'has no physics', 'no audio bus named', 'already a bus named',
  'The template is taking longer', // the engine here opens no scene
  'not available yet', 'not yet implemented',
  'AudioContext is not defined', 'window is not defined', 'Failed to parse URL', '(Unp|P)ublish failed', // no browser and no server
  'Unknown (palette|device profile)', '[Uu]nsupported (source )?locale', 'not valid JSON', 'malformed', 'Failed to import', // 'text' is no such value
  'runtime-only', 'exactly one of trace', 'neither PNG nor JPEG', 'prefab data is invalid', 'file could not be read', 'failed validation', 'could not be captured', 'restore failed', 'waiting for the engine',
].join('|'));
const FAILS_ANYWAY: Record<string, string> = { set_visual_script: 'crashes on a graph without nodes; #10678' };

const component = { type: NAME, [NAME]: NUMBER, name: NAME, source: NAME, enabled: true };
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
    const calls = Array.from({ length: formsOf(parameters ?? {}) }, (_, form) => example({ ...parameters, type: 'object' }, '', form) as Record<string, unknown>)
      .flatMap((args) => [{ args, selectFirst: false }, { args, selectFirst: true }]);
    for (const { args, selectFirst } of calls) {
      start();
      if (selectFirst) {
        await executeToolCall('select_entity', { entityId: 'b' }, useEditorStore.getState());
        expect(useEditorStore.getState().primaryId).toBe('b');
      }
      sent = [];
      const answer = await executeToolCall(name, args, useEditorStore.getState());
      expect(answer.error ?? '').not.toContain('Invalid arguments');
      // A partial result says in `result` what was not done.
      if (!answer.success && !answer.result && !FAILS_ANYWAY[name]) expect(answer.error).toMatch(EXPECTED_REFUSAL);
      if (!namesObject(tool)) continue;
      for (const text of [JSON.stringify(sent), JSON.stringify(answer)]) {
        expect(text).not.toContain(NAME);
        expect(text).not.toContain(String(NUMBER));
      }
    }
  });
});

describe('a tool for an object that does not exist', () => {
  it.each(commands.filter(namesObject).map((tool) => [tool.name, tool] as const))('%s changes nothing and says so', async (name, { parameters }) => {
    start();
    setCommandDispatcher((command, payload) => {
      if (command === 'get_object_state') offerEngineAnswer('OBJECT_STATE', { ...payload as object, found: false });
      else sent.push([command, payload]);
      return { success: true };
    });
    const args = example({ ...parameters, type: 'object' }, '') as Record<string, unknown>;
    for (const key of OBJECT_PARAMETERS) if (key in args) args[key] = 'gone';
    const answer = await executeToolCall(name, args, useEditorStore.getState());
    expect(answer).toEqual({ success: false, error: expect.stringContaining('no object with id gone') });
    expect(sent).toEqual([]);
  });

  // Each on its own: with another missing object in the call, nobody sees that one is not asked about.
  const alsoNamed = commands.flatMap((tool) => ['entityIds', 'entityIdB', 'targetEntity']
    .filter((key) => tool.parameters?.properties?.[key]).map((key) => [tool.name, key, tool] as const));
  it.each(alsoNamed)('%s asks about %s too', async (name, key, { parameters }) => {
    start();
    setCommandDispatcher((command, payload) => {
      const id = (payload as { entityId?: string }).entityId;
      if (command === 'get_object_state') offerEngineAnswer('OBJECT_STATE', { ...payload as object, found: id !== 'gone' });
      else sent.push([command, payload]);
      return { success: true };
    });
    const args = example({ ...parameters, type: 'object' }, '') as Record<string, unknown>;
    args[key] = key === 'entityIds' ? ['b', 'gone'] : 'gone';
    const answer = await executeToolCall(name, args, useEditorStore.getState());
    expect(answer).toEqual({ success: false, error: expect.stringContaining('no object with id gone') });
    expect(sent).toEqual([]);
  });
  it('finds each of the three names in the manifest', () => {
    expect(new Set(alsoNamed.map(([, key]) => key)).size).toBe(3);
  });

  it('takes an object that the scene list does not have yet', async () => {
    start();
    setCommandDispatcher((command, payload) => {
      if (command === 'get_object_state') offerEngineAnswer('OBJECT_STATE', { ...payload as object, found: true, name: 'New' });
      else sent.push([command, payload]);
      return { success: true };
    });
    expect((await executeToolCall('update_physics', { entityId: 'new', friction: 0.5 }, useEditorStore.getState())).success).toBe(true);
    expect(sent).toHaveLength(1);
  });
});

/**
 * The engine's frames stop in a hidden tab: it takes a command and answers nothing. An
 * assistant often works while the person looks at another tab.
 */
describe('while the editor tab is hidden', () => {
  let hidden: boolean;
  const silentEngine = () => {
    sent = [];
    setCommandDispatcher((command, payload) => { sent.push([command, payload]); return { success: true }; });
  };
  beforeEach(() => {
    start();
    silentEngine();
    hidden = true;
    vi.stubGlobal('document', Object.defineProperty(new EventTarget(), 'hidden', { get: () => hidden }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it.each([
    ['update_material', { metallic: 0.5 }],
    ['update_light', { intensity: 5 }],
    ['set_particle', { maxParticles: 500 }],
    ['set_particle_preset', { preset: 'fire' }],
    ['update_physics', { friction: 0.5 }],
  ])('%s says that the change comes later, and not that it failed', async (name, change) => {
    const answer = await executeToolCall(name, { entityId: 'b', ...change }, useEditorStore.getState());
    expect(sent.filter(([command]) => command !== 'get_object_state')).toEqual([[name, { entityId: 'b', ...change }]]);
    expect(answer).toEqual({ success: true, result: expect.objectContaining({ note: expect.stringContaining('visible again') }) });
  });

  it('stops waiting when the tab is hidden in the meantime', async () => {
    hidden = false;
    const answer = executeToolCall('update_light', { entityId: 'b', intensity: 5 }, useEditorStore.getState());
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect((await answer).success).toBe(true);
  });

  it('says of a question that it needs the tab', async () => {
    const { success, error } = await executeToolCall('get_physics', { entityId: 'b' }, useEditorStore.getState());
    expect(success).toBe(false);
    expect(error).toContain('tab is hidden');
  });

  it('says that a change is not confirmed when a visible engine stays silent', async () => {
    hidden = false;
    vi.useFakeTimers();
    const answer = executeToolCall('update_light', { entityId: 'b', intensity: 5 }, useEditorStore.getState());
    await vi.advanceTimersByTimeAsync(ENGINE_ANSWER_TIMEOUT_MS + 1);
    expect(await answer).toEqual({ success: true, result: { note: expect.stringContaining('not confirmed') } });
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

  // The second change used to start from the store's copy, which did not have the first (#10683).
  it.each([
    ['update_material', 'material', { metallic: 0.5 }, { perceptualRoughness: 0.2 }],
    ['update_light', 'light', { intensity: 5 }, { range: 9 }],
  ])('%s keeps the first change to an object that is not selected when a second one follows', async (name, part, first, second) => {
    start();
    // Merges what a command names into the object's own values, as the engine does.
    const b: Record<string, Record<string, unknown>> = { material: { metallic: 0, perceptualRoughness: 1, reflectance: 0.4 }, light: { intensity: 1, range: 2, radius: 3 } };
    const own = { ...b[part] };
    setCommandDispatcher((command, payload) => {
      const { entityId, requestId, ...fields } = payload as Record<string, unknown>;
      if (command === 'get_object_state') offerEngineAnswer('OBJECT_STATE', { entityId, requestId, found: true, name: 'B', ...b });
      else if (entityId === 'b') Object.assign(b[part], fields);
      return { success: true };
    });
    for (const change of [first, second]) {
      expect((await executeToolCall(name, { entityId: 'b', ...change }, useEditorStore.getState())).success).toBe(true);
    }
    expect(b[part]).toEqual({ ...own, ...first, ...second });
  });

  it('says that a light waits for the end of the game', async () => {
    start();
    useEditorStore.setState({ engineMode: 'play' });
    const { result } = await executeToolCall('update_light', { entityId: 'b', intensity: 5 }, useEditorStore.getState());
    expect(result).toEqual({ message: expect.stringContaining('when it stops') });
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

  // The engine takes the change of a frame before the switch (`apply_physics_updates`), and
  // answers at the end of the frame.
  it('changes physics that were turned on just before', async () => {
    start();
    let frame: Array<[string, Record<string, unknown>]> = [];
    let physics: Record<string, unknown> | null = null;
    const endFrame = () => {
      const commands = frame;
      frame = [];
      for (const [command, { entityId: _, ...fields }] of commands) if (command === 'update_physics' && physics) Object.assign(physics, fields);
      if (commands.some(([command]) => command === 'toggle_physics')) physics ??= { friction: 1 };
      for (const [command, payload] of commands) if (command === 'get_object_state') offerEngineAnswer('OBJECT_STATE', { ...payload, found: true, name: 'B', physics });
    };
    setCommandDispatcher((command, payload) => {
      frame.push([command, payload as Record<string, unknown>]);
      return { success: true };
    });
    await executeToolCall('toggle_physics', { entityId: 'b', enabled: true }, useEditorStore.getState());
    let answer: { success: boolean } | undefined;
    void executeToolCall('update_physics', { entityId: 'b', friction: 0.2 }, useEditorStore.getState()).then((result) => { answer = result; });
    // Both are in the first frame.
    await vi.waitFor(() => expect(frame.length).toBeGreaterThan(1));
    await vi.waitFor(() => {
      endFrame();
      expect(answer).toEqual({ success: true });
    });
    expect(physics).toEqual({ friction: 0.2 });
  });

  // The engine drops the patch with a warning in the console.
  it('sends no physics change to an object without physics, and says what to do', async () => {
    start();
    const { success, error } = await executeToolCall('update_physics', { entityId: 'b', restitution: 0.9 }, useEditorStore.getState());
    expect(success).toBe(false);
    expect(error).toBe('Object b has no physics, so nothing changed. Turn it on with toggle_physics first.');
    expect(sent).toEqual([]);
  });
});

describe('what a tool says in `message`', () => {
  const toModel = async (tool: string, args: Record<string, unknown>) =>
    formatToolResultOutput((await executeToolCall(tool, args, useEditorStore.getState())).result);

  it('reaches the model when the tool returns nothing else', async () => {
    start();
    expect(await toModel('set_loading_screen', { progressStyle: 'dots' })).toContain('dots style');
    expect(await toModel('set_export_preset', { preset: 'web-optimized' })).toContain('individual export commands determine the actual output format');
  });

  it('reaches the model next to the data, and to the arguments that had no effect', async () => {
    start();
    const { result } = await executeToolCall('list_locales', { locale: 'de' }, useEditorStore.getState());
    expect(result).toMatchObject({
      message: expect.stringContaining('locale'),
      ignoredParameters: { names: ['locale'] },
    });
    expect(Object.keys(result as object).length).toBeGreaterThan(2);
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
