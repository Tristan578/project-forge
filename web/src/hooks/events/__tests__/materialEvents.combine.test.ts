import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockSetGet } from './eventTestUtils';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: { getState: vi.fn(), setState: vi.fn(), subscribe: vi.fn() },
}));
vi.mock('@/lib/toast', () => ({ showInfo: vi.fn(), showPersistentError: vi.fn() }));

import { showInfo } from '@/lib/toast';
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
