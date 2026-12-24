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

beforeEach(() => {
  sent = [];
  made = new Set();
  setCommandDispatcher((command, payload) => {
    const values = payload as Record<string, unknown>;
    if (command === 'get_object_state') {
      offerEngineAnswer('OBJECT_STATE', { ...values, found: made.has(values.entityId), name: 'X', material: {}, light: null });
      return { success: true };
    }
    sent.push([command, values]);
    if (command === 'spawn_entity') made.add(values.id);
    return { success: true };
  });
});
afterEach(() => useEditorStore.setState(before, true));

const run = (...steps: Array<Partial<ModificationStep>>) => executeModificationPlan(
  { steps: steps.map((step) => ({ action: 'update', component: 'x', command: '', changes: {}, ...step })), affectedEntities: [], summary: '', confidence: 1 },
  (tool, args) => executeToolCall(tool, args, useEditorStore.getState()),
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
