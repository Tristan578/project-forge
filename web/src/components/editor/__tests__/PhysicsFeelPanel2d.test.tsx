/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { defaultPhysics2dData } from '@/lib/physics/physics2dPayload';
import { getCommandDispatcher, setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { PhysicsFeelPanel } from '../PhysicsFeelPanel';

// The real store and the real profile: which commands a 2D scene gets (#10464).
describe('Physics Feel in a 2D project', () => {
  const dispatch = vi.fn();
  const before = useEditorStore.getState();
  const dispatcherBefore = getCommandDispatcher();

  beforeEach(() => {
    dispatch.mockClear();
    setCommandDispatcher(dispatch);
  });
  afterEach(() => {
    cleanup();
    useEditorStore.setState(before, true);
    if (dispatcherBefore) setCommandDispatcher(dispatcherBefore);
  });

  const apply = (gravityScale: number, inputPreset: 'topdown' | 'platformer') => {
    useEditorStore.setState({
      projectType: '2d',
      inputPreset,
      physics2d: {
        hero: { ...defaultPhysics2dData(), bodyType: 'dynamic', gravityScale },
        floor: { ...defaultPhysics2dData(), bodyType: 'static', gravityScale: 1 },
      },
      physics2dEnabled: { hero: true, floor: true },
    });
    render(<PhysicsFeelPanel />);
    fireEvent.click(screen.getAllByRole('button', { name: /apply/i })[0]);
    return dispatch.mock.calls.filter(([command]) => /physics/.test(String(command)));
  };

  it('tunes the 2D bodies with their own commands', () => {
    const calls = apply(1, 'platformer');
    expect(calls.map(([command]) => command)).toContain('update_physics2d');
    expect(calls.some(([command]) => command === 'update_physics')).toBe(false);
    expect(JSON.stringify(calls)).toContain('gravityScale');
    expect(JSON.stringify(calls)).not.toContain('"gravityScale":0,');
  });

  // The controls are no sign of the view: any preset can be chosen for any game.
  it('leaves a game seen from above without gravity, whatever its controls are', () => {
    const calls = apply(0, 'platformer').filter(([, payload]) => (payload as { entityId?: string }).entityId === 'hero');
    expect(calls.length).toBeGreaterThan(0);
    for (const [, payload] of calls) {
      const { gravityScale } = payload as { gravityScale?: number };
      if (gravityScale !== undefined) expect(gravityScale).toBe(0);
    }
  });
});
