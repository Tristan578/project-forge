/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@/test/utils/componentTestUtils';
import { SmartCameraPanel } from '../SmartCameraPanel';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';

const dispatch = vi.fn();

function applyPreset(name: string) {
  fireEvent.click(screen.getByRole('button', { name: `Select ${name} camera preset` }));
  fireEvent.click(screen.getByRole('button', { name: /apply/i }));
}

describe('SmartCameraPanel, applying a preset', () => {
  beforeEach(() => {
    dispatch.mockClear();
    setCommandDispatcher(dispatch);
    useEditorStore.setState({ primaryId: 'cam', allGameCameras: {} });
  });

  afterEach(() => {
    cleanup();
    useEditorStore.setState({ primaryId: null, allGameCameras: {} });
  });

  it('keeps following the object that the camera followed before', () => {
    useEditorStore.setState({ allGameCameras: { cam: { mode: 'topDown', targetEntity: 'player' } } });
    render(<SmartCameraPanel />);
    applyPreset('Platformer 3D');

    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({
      entityId: 'cam', mode: 'thirdPersonFollow', targetEntity: 'player',
    }));
    expect(useEditorStore.getState().allGameCameras.cam.targetEntity).toBe('player');
  });

  it('leaves the target empty on an object that was no camera yet', () => {
    render(<SmartCameraPanel />);
    applyPreset('Platformer 3D');

    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({
      entityId: 'cam', targetEntity: null,
    }));
  });
});
