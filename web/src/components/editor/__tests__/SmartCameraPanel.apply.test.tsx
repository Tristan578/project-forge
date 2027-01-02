/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act } from '@/test/utils/componentTestUtils';
import { SmartCameraPanel } from '../SmartCameraPanel';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';

const dispatch = vi.fn();
const transform = { entityId: 'cam', position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] };

function applyPreset(name: string) {
  fireEvent.click(screen.getByRole('button', { name: `Select ${name} camera preset` }));
  fireEvent.click(screen.getByRole('button', { name: /apply/i }));
}

describe('SmartCameraPanel, applying a preset', () => {
  beforeEach(() => {
    dispatch.mockClear();
    setCommandDispatcher(dispatch);
    useEditorStore.setState({ primaryId: 'cam', describedId: 'cam', primaryTransform: transform, allGameCameras: {} });
  });

  afterEach(() => {
    cleanup();
    useEditorStore.setState({ primaryId: null, describedId: null, primaryTransform: null, allGameCameras: {} });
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

  it('does not overwrite a camera while its description is pending', () => {
    useEditorStore.setState({ describedId: 'previous', primaryTransform: null, allGameCameras: { cam: { mode: 'topDown', targetEntity: 'player' } } });
    render(<SmartCameraPanel />);
    applyPreset('Platformer 3D');
    expect(screen.getByRole('button', { name: /apply camera preset/i })).toBeDisabled();
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    expect(dispatch).not.toHaveBeenCalledWith('set_active_game_camera', expect.anything());
    expect(useEditorStore.getState().allGameCameras.cam.targetEntity).toBe('player');
  });

  it('uses the selected camera after a new description, never the previous one', () => {
    useEditorStore.setState({ allGameCameras: {
      cam: { mode: 'topDown', targetEntity: 'first' },
      next: { mode: 'topDown', targetEntity: 'second' },
    } });
    render(<SmartCameraPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Platformer 3D camera preset' }));
    act(() => useEditorStore.setState({ primaryId: 'next', describedId: 'cam', primaryTransform: null }));
    fireEvent.click(screen.getByRole('button', { name: /apply camera preset/i }));
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    act(() => useEditorStore.setState({ describedId: 'next', primaryTransform: { ...transform, entityId: 'next' } }));
    fireEvent.click(screen.getByRole('button', { name: /apply camera preset/i }));
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ entityId: 'next', targetEntity: 'second' }));
    expect(useEditorStore.getState().allGameCameras.cam.targetEntity).toBe('first');
  });

  it('ignores a camera record inherited through an unrelated prototype', () => {
    useEditorStore.setState({ allGameCameras: Object.create({ cam: { mode: 'topDown', targetEntity: 'foreign' } }) });
    render(<SmartCameraPanel />);
    applyPreset('Platformer 3D');
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ entityId: 'cam', targetEntity: null }));
  });

  it('leaves the target empty on an object that was no camera yet', () => {
    render(<SmartCameraPanel />);
    applyPreset('Platformer 3D');

    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({
      entityId: 'cam', targetEntity: null,
    }));
  });
});
