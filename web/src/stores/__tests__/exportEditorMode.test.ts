import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('@/lib/analytics/events', () => ({ trackCommandDispatched: vi.fn() }));

import { getCommandDispatcher, setCommandDispatcher, useEditorStore } from '../editorStore';

const engine = vi.fn();

// #10615. An engine that plays answers a save with the scene from before Play. If the
// editor shows Edit mode at that moment, the author's new work would be dropped.
describe('export_scene tells the engine which mode the editor shows', () => {
  beforeEach(() => {
    engine.mockReset();
    setCommandDispatcher(engine);
    useEditorStore.setState({ engineMode: 'edit', sceneLoadError: null });
  });

  it('in Edit mode, for a save, a cloud save and a direct request', () => {
    useEditorStore.getState().saveScene('a');
    useEditorStore.getState().saveToCloud('b');
    getCommandDispatcher()?.('export_scene', {});
    expect(engine.mock.calls).toEqual([
      ['export_scene', { requestId: 'a', editing: true }],
      ['export_scene', { requestId: 'b', editing: true }],
      ['export_scene', { editing: true }],
    ]);
  });

  it.each(['play', 'paused'] as const)('not in %s mode, and never with another command', (engineMode) => {
    getCommandDispatcher()?.('new_thing', { x: 1 });
    useEditorStore.setState({ engineMode });
    useEditorStore.getState().saveScene('a');
    expect(engine.mock.calls).toEqual([['new_thing', { x: 1 }], ['export_scene', { requestId: 'a' }]]);
  });
});
