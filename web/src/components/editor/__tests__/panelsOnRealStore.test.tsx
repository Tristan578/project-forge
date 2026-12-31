/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { defaultPhysics2dData } from '@/lib/physics/physics2dPayload';
import { getCommandDispatcher, setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { PhysicsFeelPanel } from '../PhysicsFeelPanel';
import { SkeletonInspector } from '../SkeletonInspector';

// A selector that returns a new list on every read renders without end (#10751). The
// other tests of these panels replace the store, whose stand-in never compares two reads.
describe('panels on the real store', () => {
  const before = useEditorStore.getState();
  const dispatcherBefore = getCommandDispatcher();

  beforeEach(() => { setCommandDispatcher(vi.fn()); });
  afterEach(() => {
    cleanup();
    useEditorStore.setState(before, true);
    if (dispatcherBefore) setCommandDispatcher(dispatcherBefore);
  });

  it('opens Physics Feel in a 3D project', () => {
    useEditorStore.setState({ projectType: '3d', physics2d: {}, physics2dEnabled: {} });
    render(<PhysicsFeelPanel />);
    expect(screen.getByRole('heading', { name: 'Physics Feel' })).toBeTruthy();
  });

  it('opens Physics Feel in a 2D project, where a preset can be applied', () => {
    const body = { ...defaultPhysics2dData(), bodyType: 'dynamic' as const };
    useEditorStore.setState({ projectType: '2d', physics2d: { hero: body }, physics2dEnabled: { hero: true } });
    render(<PhysicsFeelPanel />);
    fireEvent.click(screen.getByRole('button', { name: /apply physics profile to 1/i }));
    expect(screen.getByRole('button', { name: /applied/i })).toBeTruthy();
  });

  it('opens Skeleton 2D for a sprite without animations', () => {
    useEditorStore.setState({ projectType: '2d', skeletons2d: {}, skeletalAnimations2d: {} });
    const { container } = render(<SkeletonInspector entityId="hero" />);
    expect(container.textContent).not.toBe('');
  });
});
