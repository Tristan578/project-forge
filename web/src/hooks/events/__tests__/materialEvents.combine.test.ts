import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockSetGet } from './eventTestUtils';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: { getState: vi.fn(), setState: vi.fn(), subscribe: vi.fn() },
}));
vi.mock('@/lib/toast', () => ({ showError: vi.fn(), showInfo: vi.fn(), showPersistentError: vi.fn() }));

import { showError, showInfo } from '@/lib/toast';
import { runMeshOperation } from '@/lib/engine/meshOperations';
import { handleMaterialEvent } from '../materialEvents';

// #10607. Combine leaves out what has no shape. Without the message, the author sees a
// light that did not join the result and cannot tell why.
describe('PROCEDURAL_MESH_CREATED of a combine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  const combined = (leftOut?: string[]) => {
    const { set, get } = createMockSetGet();
    return handleMaterialEvent('PROCEDURAL_MESH_CREATED', { entityId: 'r', name: 'Combined Mesh', operation: 'combine', leftOut }, set, get);
  };

  it.each([
    [['Lamp'], 'Not combined: Lamp.'],
    [['Lamp', 'Robot', 'Sun'], 'Not combined: Lamp, Robot, Sun.'],
    [['Lamp', 'Robot', 'Sun', 'Moon', 'Star'], 'Not combined: Lamp, Robot, Sun and 2 more.'],
  ])('names what was left out: %j', (leftOut, start) => {
    expect(combined(leftOut)).toBe(true);
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(
      `${start} Lights, imported models and other objects without a shape of their own stay in the scene.`,
    );
  });

  it.each([[[]], [undefined]])('says nothing when everything was combined: %j', (leftOut) => {
    expect(combined(leftOut)).toBe(true);
    expect(showInfo).not.toHaveBeenCalled();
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
    expect(showError).toHaveBeenCalledExactlyOnceWith(message);
  });

  it('keeps the errors of other mesh commands, which name ids, in the console', () => {
    event('PROCEDURAL_MESH_ERROR', { message: 'Source entity not found: 7f3a' });
    expect(showError).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledOnce();
  });

  it.each([
    ['CSG_ERROR', { message }, { status: 'refused', reason: message }],
    ['PROCEDURAL_MESH_ERROR', { message, operation: 'combine' }, { status: 'refused', reason: message }],
    ['CSG_COMPLETED', { entityId: 'r', name: 'Cut', operation: 'union' }, { status: 'done', entityId: 'r', name: 'Cut', leftOut: [] }],
    ['PROCEDURAL_MESH_CREATED', { entityId: 'r', name: 'All', operation: 'combine', leftOut: ['Lamp'] }, { status: 'done', entityId: 'r', name: 'All', leftOut: ['Lamp'] }],
  ])('%s answers the request that it belongs to', async (type, payload, answer) => {
    const ids: string[] = [];
    const ask = () => runMeshOperation((id) => ids.push(id) > 0);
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

  it('passes on a throw of the engine', async () => {
    await expect(runMeshOperation(() => { throw new Error('engine down'); })).rejects.toThrow('engine down');
  });
});
