import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockSetGet } from './eventTestUtils';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: { getState: vi.fn(), setState: vi.fn(), subscribe: vi.fn() },
}));
vi.mock('@/lib/toast', () => ({ dismissToast: vi.fn(), showPersistentError: vi.fn(), showPersistentWarning: vi.fn(), showWorking: vi.fn() }));

import { dismissToast, showPersistentError, showPersistentWarning, showWorking } from '@/lib/toast';
import { runMeshOperation } from '@/lib/engine/meshOperations';
import { handleMaterialEvent } from '../materialEvents';

// #10607. Combine leaves out what has no shape. Without the message, the author sees a
// light that did not join the result and cannot tell why.
describe('PROCEDURAL_MESH_CREATED of a combine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  const combined = (leftOut?: string[], leftOutCount?: number) => {
    const { set, get } = createMockSetGet();
    return handleMaterialEvent('PROCEDURAL_MESH_CREATED', { entityId: 'r', name: 'Combined Mesh', operation: 'combine', leftOut, leftOutCount }, set, get);
  };

  it.each([
    [['Lamp'], 'Not combined: Lamp.'],
    [['Lamp', 'Robot', 'Sun'], 'Not combined: Lamp, Robot, Sun.'],
    [['Lamp', 'Robot', 'Sun', 'Moon', 'Star'], 'Not combined: Lamp, Robot, Sun and 2 more.'],
    // The engine sends three names and counts the rest.
    [['Lamp', 'Robot', 'Sun'], 'Not combined: Lamp, Robot, Sun and 97 more.', 100],
    [['x'.repeat(5000)], `Not combined: ${'x'.repeat(60)}….`],
  ])('names what was left out: %j', (leftOut, start, count?: number) => {
    expect(combined(leftOut, count)).toBe(true);
    expect(showPersistentWarning).toHaveBeenCalledExactlyOnceWith(
      `${start} Lights, imported models and other objects without a shape of their own stay in the scene.`,
      { id: 'mesh-left-out' },
    );
  });

  it.each([[[]], [undefined]])('says nothing when everything was combined: %j', (leftOut) => {
    expect(combined(leftOut)).toBe(true);
    expect(showPersistentWarning).not.toHaveBeenCalled();
  });
});

// #10635. The reason used to reach only the console, and the assistant claimed success.
describe('a merge or a cut that is refused or done', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  const event = (type: string, payload: Record<string, unknown>) => {
    const { set, get } = createMockSetGet();
    expect(handleMaterialEvent(type, payload, set, get)).toBe(true);
  };
  const message = '"Lamp" has no shape of its own.';

  it.each([['CSG_ERROR', { message }], ['PROCEDURAL_MESH_ERROR', { message, operation: 'combine' }]])('%s shows the reason', (type, payload) => {
    event(type, { ...payload, requestId: null });
    expect(showPersistentError).toHaveBeenCalledExactlyOnceWith(message, { id: 'mesh-operation-refused' });
  });

  it.each([['CSG_COMPLETED', 'union'], ['PROCEDURAL_MESH_CREATED', 'combine']])('%s takes away the last refusal', (type, operation) => {
    event(type, { entityId: 'r', name: 'Cut', operation });
    expect(dismissToast).toHaveBeenCalledWith('mesh-operation-refused');
  });

  // #10760: the tab does not answer during a detailed cut.
  it.each([
    ['CSG_COMPLETED', { entityId: 'r', name: 'Cut', operation: 'union' }],
    ['CSG_ERROR', { message }],
  ])('says that a slow cut works, until %s', (type, payload) => {
    event('CSG_STARTED', { message: 'Uniting "A" and "B".', requestId: 'x' });
    expect(showWorking).toHaveBeenCalledExactlyOnceWith('Uniting "A" and "B".', { id: 'mesh-operation-works' });
    expect(dismissToast).not.toHaveBeenCalledWith('mesh-operation-works');
    event(type, payload);
    expect(dismissToast).toHaveBeenCalledWith('mesh-operation-works');
  });

  it('keeps the errors of other mesh commands, which name ids, in the console', () => {
    event('PROCEDURAL_MESH_ERROR', { message: 'Source entity not found: 7f3a' });
    expect(showPersistentError).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledOnce();
  });

  it.each([
    ['CSG_ERROR', { message }, { status: 'refused', reason: message }],
    ['PROCEDURAL_MESH_ERROR', { message, operation: 'combine' }, { status: 'refused', reason: message }],
    ['CSG_COMPLETED', { entityId: 'r', name: 'Cut', operation: 'union' }, { status: 'done', entityId: 'r', name: 'Cut', leftOut: '', gone: 0, reshaped: '' }],
    ['PROCEDURAL_MESH_CREATED', { entityId: 'r', name: 'All', operation: 'combine', leftOut: ['Lamp'], leftOutCount: 4, goneCount: 2 }, { status: 'done', entityId: 'r', name: 'All', leftOut: 'Lamp and 3 more', gone: 2, reshaped: '' }],
  ])('%s answers the request that it belongs to', async (type, payload, answer) => {
    const ids: string[] = [];
    const ask = () => runMeshOperation((id) => ({ success: ids.push(id) > 0 }));
    const [first, second] = [ask(), ask()];
    event(type, { ...payload, requestId: ids[1] });
    expect(await second).toEqual(answer);
    let settled = false;
    void first.then(() => { settled = true; });
    event(type, payload);
    await Promise.resolve();
    expect(settled, 'an event without an id answered a request').toBe(false);
    event(type, { ...payload, requestId: ids[0] });
    await first;
  });

  // #10631. The engine keeps the pose of a child as a position, a rotation and a scale.
  it.each(['CSG_COMPLETED', 'PROCEDURAL_MESH_CREATED'])('%s names the children that could not keep their shape', async (type) => {
    let id = '';
    const answer = runMeshOperation((requestId) => ({ success: Boolean(id = requestId) }));
    event(type, { entityId: 'r', name: 'All', operation: 'union', reshaped: ['Vase', 'Cup', 'Tray'], reshapedCount: 5, requestId: id });
    expect(await answer).toMatchObject({ status: 'done', reshaped: 'Vase, Cup, Tray and 2 more' });
    expect(showPersistentWarning).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^Changed shape: Vase, Cup, Tray and 2 more\. /), { id: 'mesh-reshaped' },
    );
  });

  it.each(['CSG_COMPLETED', 'PROCEDURAL_MESH_CREATED'])('%s says nothing when every child kept its shape', (type) => {
    event(type, { entityId: 'r', name: 'All', operation: 'union', reshaped: [], reshapedCount: 0 });
    expect(showPersistentWarning).not.toHaveBeenCalled();
  });

  it('passes on a throw of the engine', async () => {
    await expect(runMeshOperation(() => { throw new Error('engine down'); })).rejects.toThrow('engine down');
  });
});
