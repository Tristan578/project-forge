/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { setAnimationDispatcher } from '@/stores/slices/animationSlice';
import { ProceduralAnimPanel } from '../ProceduralAnimPanel';
import { PROPERTY_TARGETS } from '../TimelinePanel';

// The real store, generator and conversion: only what goes to the engine is caught.
describe('Apply in ProceduralAnimPanel', () => {
  const dispatch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    setAnimationDispatcher(dispatch);
    useEditorStore.setState({ primaryId: 'hero' });
  });
  afterEach(() => {
    cleanup();
  });

  it('should send no keyframe that the engine refuses, keep the clip of the object, and say why', () => {
    render(<ProceduralAnimPanel />);
    fireEvent.click(screen.getByLabelText('Generate procedural animation'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Apply generated animation to selected entity'));

    const known = PROPERTY_TARGETS.map((target) => target.value);
    const keyframes = dispatch.mock.calls.filter(([command]) => command === 'add_clip_keyframe');
    expect(keyframes.filter(([, payload]) => !known.includes(payload.target))).toEqual([]);
    // `create_animation_clip` replaces the clip that the object has.
    expect(dispatch.mock.calls.map(([command]) => command)).not.toContain('create_animation_clip');
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing was changed');

    fireEvent.click(screen.getByLabelText('Generate procedural animation'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
