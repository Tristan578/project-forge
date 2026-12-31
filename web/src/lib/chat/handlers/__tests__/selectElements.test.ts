/**
 * The assistant selects parts of a mesh through the executor, the store and the event hub.
 * Only the engine module is a double. It answers a frame later, as the real one does, and
 * counts and checks a unit cube as `engine/src/core/mesh_selection.rs` does.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useEditorStore } from '@/stores/editorStore';
import { useEngineEvents } from '@/hooks/useEngineEvents';
import { executeToolCall } from '../../executor';

vi.mock('@vercel/analytics', () => ({ track: vi.fn() }));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const COUNT = { vertex: 8, edge: 18, face: 12 };

function cubeEngine() {
  let emit: (event: unknown) => void = () => {};
  let selected: number[] = [];
  let mode: keyof typeof COUNT = 'face';
  const sent: Array<[string, Record<string, unknown>]> = [];
  const tell = (type: string, more: object) => emit({ type, payload: { entityId: 'cube', ...more } });
  const frame = (command: string, payload: Record<string, unknown>) => {
    if (command === 'get_post_processing') return emit({ type: 'QUERY_POST_PROCESSING', payload: {} });
    if (command === 'enter_edit_mode') {
      tell('edit_mode_entered', {});
      tell('edit_mode_mesh_stats', { vertexCount: 8, edgeCount: 18, faceCount: 12 });
    } else if (command === 'set_selection_mode') {
      mode = payload.mode as keyof typeof COUNT;
      selected = [];
    } else if (command === 'select_elements') {
      const wrong = (payload.indices as number[]).find((index) => index >= COUNT[mode]);
      if (wrong === undefined) selected = [...new Set(payload.indices as number[])].sort((a, b) => a - b);
      else tell('edit_mode_refused', { message: `This mesh has no ${mode} ${wrong}. Its ${mode}s have the numbers 0 to ${COUNT[mode] - 1}.` });
    } else return;
    tell('edit_mode_selection_changed', { indices: selected, mode });
  };
  return {
    sent,
    set_event_callback: (callback: typeof emit) => { emit = callback; },
    handle_command: (command: string, payload: unknown) => {
      if (command !== 'get_mode' && command !== 'get_post_processing') sent.push([command, payload as Record<string, unknown>]);
      requestAnimationFrame(() => frame(command, payload as Record<string, unknown>));
      return { success: true };
    },
  };
}

const before = useEditorStore.getState();
const call = (name: string, args: Record<string, unknown> = {}) => executeToolCall(name, args, useEditorStore.getState());
let engine: ReturnType<typeof cubeEngine>;

beforeEach(() => {
  toast.error.mockReset();
  engine = cubeEngine();
  useEditorStore.setState({
    sceneGraph: { nodes: { cube: { entityId: 'cube', name: 'Cube', parentId: null, children: [], components: [], visible: true } }, rootIds: ['cube'] },
  } as unknown as Partial<typeof before>);
  renderHook(() => useEngineEvents({ wasmModule: engine }));
});
afterEach(() => {
  cleanup();
  useEditorStore.setState(before, true);
});

describe('select_elements', () => {
  it('says that no object is being edited, and sends nothing', async () => {
    expect(await call('select_elements', { indices: [0] })).toEqual({ success: false, error: expect.stringContaining('enter_edit_mode') });
    expect(engine.sent).toEqual([]);
  });

  // The assistant calls its tools one after the other, without waiting for a frame.
  it('selects right after the object was opened, and sends what the author sends', async () => {
    await call('enter_edit_mode', { entityId: 'cube' });
    await call('set_selection_mode', { mode: 'edge' });
    expect(await call('select_elements', { indices: [17, 3, 3] })).toEqual({
      success: true,
      result: { entityId: 'cube', selectionMode: 'edge', selectedCount: 2, selectedIndices: [3, 17], vertexCount: 8, edgeCount: 18, faceCount: 12 },
    });
    const byAssistant = engine.sent.at(-1);
    act(() => { useEditorStore.getState().selectElements([17, 3, 3]); });
    expect(engine.sent.at(-1)).toEqual(byAssistant);
    await vi.waitFor(() => expect(useEditorStore.getState().selectedIndices).toEqual([3, 17]));
  });

  it('passes on why the engine refused, and the selection stays', async () => {
    await call('enter_edit_mode', { entityId: 'cube' });
    await call('select_elements', { indices: [5] });
    expect(await call('select_elements', { indices: [0, 12] })).toEqual({
      success: false, error: 'This mesh has no face 12. Its faces have the numbers 0 to 11.',
    });
    expect(useEditorStore.getState().selectedIndices).toEqual([5]);
    // The assistant says it. The author hears it from a message when the author asked.
    expect(toast.error).not.toHaveBeenCalled();
    act(() => { useEditorStore.getState().selectElements([12]); });
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(useEditorStore.getState().selectedIndices).toEqual([5]);
  });

  it('selects everything and the others, and reads without changing anything', async () => {
    await call('enter_edit_mode', { entityId: 'cube' });
    expect(await call('select_elements', { which: 'all' })).toMatchObject({ result: { selectedCount: 12 } });
    await call('select_elements', { indices: [0, 1] });
    expect(await call('select_elements', { which: 'invert' })).toMatchObject({ result: { selectedIndices: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11] } });
    const sent = engine.sent.length;
    expect(await call('select_elements')).toMatchObject({ success: true, result: { selectedCount: 10, selectionMode: 'face' } });
    expect(engine.sent).toHaveLength(sent);
  });
});
