/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act } from '@/test/utils/componentTestUtils';
import { SmartCameraPanel } from '../SmartCameraPanel';
import { handleGameEvent } from '@/hooks/events/gameEvents';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { attachFixtureValidator, sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import { getCommandDispatcher, getCommandBatchDispatcher, setCommandBatchDispatcher, setCommandDispatcher, useEditorStore } from '@/stores/editorStore';

const dispatch = vi.fn();
const report = (entityId: string, targetEntity: string | null) => handleGameEvent('GAME_CAMERA_CHANGED', {
  entityId, mode: 'fixed', targetEntity,
}, useEditorStore.setState, useEditorStore.getState);
const absent = (entityId: string) => handleGameEvent('GAME_CAMERA_REMOVED', { entityId }, useEditorStore.setState, useEditorStore.getState);
const loaded = () => handleTransformEvent('SCENE_LOADED', { name: 'Incoming' }, useEditorStore.setState, useEditorStore.getState);
const transform = { entityId: 'cam', position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] };

function applyPreset(name: string) {
  fireEvent.click(screen.getByRole('button', { name: `Select ${name} camera preset` }));
  fireEvent.click(screen.getByRole('button', { name: /apply/i }));
}

describe('SmartCameraPanel, applying a preset', () => {
  beforeEach(() => {
    dispatch.mockClear();
    setCommandDispatcher(dispatch);
    useEditorStore.setState({ primaryId: 'cam', describedId: 'cam', primaryTransform: transform, allGameCameras: {}, cameraSelectionReport: null, cameraScenePending: false, cameraSceneAwaitingRequest: false, cameraSceneDescriptionFloor: -1 });
  });

  afterEach(() => {
    cleanup();
    useEditorStore.setState({ primaryId: null, describedId: null, primaryTransform: null, allGameCameras: {} });
  });

  it('keeps following the object that the camera followed before', () => {
    report('cam', 'player');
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
    act(() => { useEditorStore.getState().describeObject('next'); useEditorStore.setState({ primaryTransform: { ...transform, entityId: 'next' } }); report('next', 'second'); });
    fireEvent.click(screen.getByRole('button', { name: /apply camera preset/i }));
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ entityId: 'next', targetEntity: 'second' }));
    expect(useEditorStore.getState().allGameCameras.cam.targetEntity).toBe('first');
  });

  it('ignores a camera record inherited through an unrelated prototype', () => {
    absent('cam');
    useEditorStore.setState({ allGameCameras: Object.create({ cam: { mode: 'topDown', targetEntity: 'foreign' } }) });
    render(<SmartCameraPanel />);
    applyPreset('Platformer 3D');
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ entityId: 'cam', targetEntity: null }));
  });

  it('leaves the target empty on an object that was no camera yet', () => {
    absent('cam');
    render(<SmartCameraPanel />);
    applyPreset('Platformer 3D');

    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({
      entityId: 'cam', targetEntity: null,
    }));
  });
});

describe('Smart Camera selection across a scene boundary', () => {
  const store = () => useEditorStore.getState();
  const cameraReport = (target: string | null) => handleGameEvent('GAME_CAMERA_CHANGED',
    { entityId: 'cam', mode: 'fixed', targetEntity: target }, useEditorStore.setState, useEditorStore.getState);
  const ready = () => {
    store().describeObject('cam');
    useEditorStore.setState({ primaryId: 'cam', primaryTransform: transform });
    cameraReport('outgoing');
  };
  beforeEach(() => {
    localStorage.clear();
    attachFixtureValidator();
    dispatch.mockReset();
    dispatch.mockReturnValue({ success: true });
    setCommandDispatcher(dispatch);
    useEditorStore.setState({ ...useEditorStore.getInitialState() });
    useEditorStore.setState({ cameraScenePending: false, cameraSceneAwaitingRequest: false, cameraSceneDescriptionFloor: -1 });
    ready();
  });
  afterEach(() => { cleanup(); setCommandBatchDispatcher(undefined); });

  it('blocks accepted same-ID load before its receipt, even after incoming camera hydration', () => {
    render(<SmartCameraPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Platformer 3D camera preset' }));
    const file = { ...sceneFixture('Incoming'), entities: [{
      entityId: 'cam', entityType: 'cube', name: 'Camera', parentId: null, visible: true,
      transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      gameCameraData: { mode: { Fixed: { position: [0, 0, 0], look_at: [0, 0, 0] } }, target_entity: 'incoming' },
    }] };
    act(() => expect(store().loadScene(JSON.stringify(file), { projectSet: 'ignore' })).toBe(true));
    expect(store().allGameCameras.cam?.targetEntity).toBe('incoming');
    fireEvent.click(screen.getByRole('button', { name: /apply camera preset/i }));
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    act(() => { cameraReport('outgoing'); loaded(); cameraReport('outgoing'); });
    expect(screen.getByRole('button', { name: /apply camera preset/i })).toBeDisabled();
    act(() => {
      store().describeObject('cam');
      useEditorStore.setState({ primaryId: 'cam', primaryTransform: transform });
      cameraReport('incoming');
    });
    fireEvent.click(screen.getByRole('button', { name: /apply camera preset/i }));
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ targetEntity: 'incoming' }));
  });

  it('blocks after tracked raw accepted new scene', () => {
    render(<SmartCameraPanel />);
    act(() => { getCommandDispatcher()!('new_scene', {}); });
    applyPreset('Platformer 3D');
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
  });

  it('blocks after tracked batch accepted new scene', () => {
    setCommandBatchDispatcher(() => ({ success: true, results: [{ success: true }] }));
    render(<SmartCameraPanel />);
    act(() => { getCommandBatchDispatcher()!([{ command: 'new_scene', payload: {} }]); });
    applyPreset('Platformer 3D');
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
  });

  it.each(['raw', 'batch'] as const)('keeps same-ID alias replacement blocked until fresh authority (%s)', kind => {
    setCommandBatchDispatcher(() => ({ success: true, results: [{ success: true }] }));
    render(<SmartCameraPanel />);
    act(() => {
      if (kind === 'raw') getCommandDispatcher()!('import_scene_json', { json: '{}' });
      else getCommandBatchDispatcher()!([{ command: 'import_scene_json', payload: { json: '{}' } }]);
      cameraReport('outgoing');
    });
    applyPreset('Platformer 3D');
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    act(() => { loaded(); cameraReport('outgoing'); });
    expect(screen.getByRole('button', { name: /apply camera preset/i })).toBeDisabled();
    act(() => { store().describeObject('cam'); useEditorStore.setState({ primaryId: 'cam', primaryTransform: transform }); cameraReport('incoming'); });
    fireEvent.click(screen.getByRole('button', { name: /apply camera preset/i }));
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ targetEntity: 'incoming' }));
  });

  it.each([['raw', false], ['raw', true], ['batch', false], ['batch', true]] as const)('handles alias %s refusal or uncertain answer (threw=%s)', (kind, threw) => {
    const failure = { success: false, error: 'refused', ...(threw ? { threw: true as const } : {}) };
    setCommandBatchDispatcher(() => ({ ...failure, results: [failure] }));
    render(<SmartCameraPanel />);
    act(() => {
      if (kind === 'raw') {
        dispatch.mockReturnValueOnce(failure);
        getCommandDispatcher()!('import_scene_json', { json: '{}' });
      } else getCommandBatchDispatcher()!([{ command: 'import_scene_json', payload: { json: '{}' } }]);
    });
    applyPreset('Platformer 3D');
    if (threw) expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    else expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ targetEntity: 'outgoing' }));
  });

  it('blocks after project ownership changes', () => {
    render(<SmartCameraPanel />);
    act(() => store().setProjectId('another-project'));
    applyPreset('Platformer 3D');
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
  });
  it('keeps the current confirmed target after a clean refusal', () => {
    render(<SmartCameraPanel />);
    dispatch.mockReturnValueOnce({ success: false, error: 'refused' });
    act(() => { getCommandDispatcher()!('load_scene', { json: '{}' }); });
    applyPreset('Platformer 3D');
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ targetEntity: 'outgoing' }));
  });

  it('revokes authority when a replacement throws even if it never reports completion', () => {
    render(<SmartCameraPanel />);
    dispatch.mockImplementationOnce(() => { throw new Error('unknown outcome'); });
    expect(() => act(() => { getCommandDispatcher()!('new_scene', {}); })).toThrow('unknown outcome');
    applyPreset('Platformer 3D');
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
  });

  it('requires fresh explicit absence on same-ID non-camera after a receipt', () => {
    render(<SmartCameraPanel />);
    act(() => { getCommandDispatcher()!('new_scene', {}); loaded(); store().describeObject('cam'); useEditorStore.setState({ primaryId: 'cam', primaryTransform: transform }); });
    applyPreset('Platformer 3D');
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    act(() => { absent('cam'); });
    fireEvent.click(screen.getByRole('button', { name: /apply camera preset/i }));
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ targetEntity: null }));
  });

  it('does not treat unrecognized camera mode as absent or preserve a stale report', () => {
    render(<SmartCameraPanel />);
    act(() => { handleGameEvent('GAME_CAMERA_CHANGED', { entityId: 'cam', mode: 'unknown', targetEntity: 'new' }, useEditorStore.setState, useEditorStore.getState); });
    applyPreset('Platformer 3D');
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    expect(store().allGameCameras.cam?.targetEntity).toBe('outgoing');
  });

  it.each([false, true])('treats clean batch refusal and uncertain batch failure differently (threw=%s)', threw => {
    setCommandBatchDispatcher(() => ({ success: false, results: [{ success: false, error: 'refused' }], ...(threw ? { threw: true as const } : {}) }));
    render(<SmartCameraPanel />);
    act(() => { getCommandBatchDispatcher()!([{ command: 'new_scene', payload: {} }]); });
    applyPreset('Platformer 3D');
    if (threw) expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    else expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ targetEntity: 'outgoing' }));
  });

  it('retains incoming camera writes across a delayed receipt without authorizing old selection', () => {
    render(<SmartCameraPanel />);
    act(() => {
      getCommandDispatcher()!('new_scene', {});
      store().setGameCamera('cam', { mode: 'fixed', targetEntity: 'incoming' });
      loaded();
    });
    expect(store().allGameCameras.cam?.targetEntity).toBe('incoming');
    dispatch.mockClear();
    applyPreset('Platformer 3D');
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    act(() => {
      store().describeObject('cam'); useEditorStore.setState({ primaryId: 'cam', primaryTransform: transform });
      cameraReport('incoming');
    });
    fireEvent.click(screen.getByRole('button', { name: /apply camera preset/i }));
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ targetEntity: 'incoming' }));
  });

  it('does not authorize an outgoing receipt after changing project before requesting its scene', () => {
    render(<SmartCameraPanel />);
    act(() => {
      store().setProjectId('another-project');
      loaded();
      store().describeObject('cam');
      useEditorStore.setState({ primaryId: 'cam', primaryTransform: transform });
      cameraReport('outgoing');
    });
    applyPreset('Platformer 3D');
    expect(dispatch).not.toHaveBeenCalledWith('set_game_camera', expect.anything());
    act(() => {
      getCommandDispatcher()!('new_scene', {});
      loaded();
      store().describeObject('cam');
      useEditorStore.setState({ primaryId: 'cam', primaryTransform: transform });
      cameraReport('new-project');
    });
    fireEvent.click(screen.getByRole('button', { name: /apply camera preset/i }));
    expect(dispatch).toHaveBeenCalledWith('set_game_camera', expect.objectContaining({ targetEntity: 'new-project' }));
  });

});
