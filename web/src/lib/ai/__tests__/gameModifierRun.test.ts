/**
 * A plan of "Modify Game" through the real tools and store (#10694): the ids that the model
 * plans for new objects, and objects that do not exist.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeToolCall } from '@/lib/chat/executor';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { executeModificationPlan, type ModificationStep } from '../gameModifier';

vi.mock('@vercel/analytics', () => ({ track: vi.fn() }));

const before = useEditorStore.getState();
let sent: Array<[string, Record<string, unknown>]>;
/** What the engine has: only what was made with `spawn_entity`. */
let made: Set<unknown>;
let withPhysics: Set<unknown>;

beforeEach(() => {
  sent = [];
  made = new Set();
  withPhysics = new Set();
  setCommandDispatcher((command, payload) => {
    const values = payload as Record<string, unknown>;
    if (command === 'get_object_state') {
      offerEngineAnswer('OBJECT_STATE', { ...values, found: made.has(values.entityId), name: 'X', material: {}, light: null, physics: withPhysics.has(values.entityId) ? {} : null });
      return { success: true };
    }
    sent.push([command, values]);
    if (command === 'spawn_entity') made.add(values.id);
    if (command === 'toggle_physics') withPhysics.add(values.entityId);
    return { success: true };
  });
});
afterEach(() => useEditorStore.setState(before, true));

type Steps = Array<Partial<ModificationStep>>;
const inScene = (id: string) => ['rock', 'tree'].includes(id);
const run = (...steps: Steps) => runOn(undefined, steps);
const runOn = (onlyIds: string[] | undefined, steps: Steps) => executeModificationPlan(
  { steps: steps.map((step) => ({ action: 'update', component: 'x', command: '', changes: {}, ...step })), affectedEntities: [], summary: '', confidence: 1 },
  (tool, args) => executeToolCall(tool, args, useEditorStore.getState()),
  inScene,
  onlyIds,
);

describe('a plan with a new object', () => {
  it('changes the object that was made, under the id that the engine has for it', async () => {
    const results = await run(
      { command: 'spawn_entity', changes: { entityType: 'cube', name: 'Crate', id: 'crate' } },
      { command: 'update_material', entityId: 'crate', changes: { baseColor: [1, 0, 0, 1] } },
      { command: 'add_game_component', entityId: 'crate', changes: { componentType: 'follower', properties: { targetEntityId: 'crate' } } },
      { command: 'delete_entities', changes: { entityIds: ['crate'] } },
    );
    expect(results.map(({ success, error, note }) => ({ success, error, note }))).toEqual(results.map(() => ({ success: true, error: undefined, note: undefined })));
    const [id] = made;
    expect(id).not.toBe('crate');
    expect(sent.map(([command]) => command)).toContain('update_material');
    expect(sent.find(([command]) => command === 'update_material')?.[1].entityId).toBe(id);
    expect(JSON.stringify(sent.slice(1))).not.toContain('"crate"');
  });

  // The model chose the id, and this one is also a type of component and a good name.
  it('replaces a planned id only where an object is named', async () => {
    const results = await run(
      { command: 'spawn_entity', changes: { entityType: 'cube', name: 'Flag', id: 'checkpoint' } },
      { command: 'add_game_component', entityId: 'checkpoint', changes: { componentType: 'checkpoint' } },
      { command: 'rename_entity', entityId: 'checkpoint', changes: { name: 'checkpoint' } },
    );
    expect(results.map(({ success, error }) => [success, error])).toEqual([[true, undefined], [true, undefined], [true, undefined]]);
    const [id] = made;
    expect(sent[1]).toEqual(['add_game_component', expect.objectContaining({ entityId: id, componentType: 'checkpoint' })]);
    expect(sent[2]).toEqual(['rename_entity', { entityId: id, name: 'checkpoint' }]);
  });

  it('gives a new object physics before it changes them, and says so when that is left out', async () => {
    const ball = { command: 'spawn_entity', changes: { entityType: 'sphere', id: 'ball' } };
    const bouncy = { command: 'update_physics', entityId: 'ball', changes: { restitution: 0.9 } };
    const [, left] = await run(ball, bouncy);
    expect(left).toMatchObject({ success: false, error: expect.stringContaining('has no physics') });
    const results = await run(ball, { command: 'toggle_physics', entityId: 'ball', changes: { enabled: true } }, bouncy);
    expect(results.map(({ success }) => success)).toEqual([true, true, true]);
  });

  it.each([
    ['update_transform', { position: [1, 2, 3] }],
    ['update_physics', { friction: 0.5 }],
    ['add_game_component', { componentType: 'health' }],
  ])('%s says that an object does not exist', async (command, changes) => {
    const [result] = await run({ command, entityId: 'gone', changes });
    expect(result).toMatchObject({ success: false, error: expect.stringContaining('no object with id gone') });
    expect(sent).toEqual([]);
  });
});

describe('a plan whose new object is not made', () => {
  const paint = (entityId: string) => ({ command: 'update_material', entityId, changes: { metallic: 1 } });
  const spawn = (id: string, entityType = 'cube') => ({ command: 'spawn_entity', changes: { entityType, id } });
  beforeEach(() => { made = new Set(['rock', 'tree']); });

  it.each([
    ['its id is that of another object', 'tree', 'cube', 'Plan the changes again'],
    ['it fails', 'new', 'no such type', 'entityType'],
  ])('changes nothing else when %s', async (_why, id, entityType, reason) => {
    for (const onlyIds of [['rock'], ['rock', 'tree'], undefined]) {
      sent = [];
      const results = await runOn(onlyIds, [spawn(id, entityType), paint(id), { command: 'delete_entities', changes: { entityIds: ['rock', id] } }, paint('rock')]);
      expect(results.map(({ success }) => success)).toEqual([false, false, false, true]);
      expect(results[0].error).toContain(reason);
      expect(sent).toEqual([['update_material', { entityId: 'rock', metallic: 1 }]]);
    }
  });

  it('keeps to the selected objects and the ones that it made', async () => {
    const results = await runOn(['rock'], [paint('new'), spawn('new'), paint('new'), paint('tree'), paint('rock'), spawn('new')]);
    expect(results.map(({ success }) => success)).toEqual([false, true, true, false, true, false]);
  });
});
