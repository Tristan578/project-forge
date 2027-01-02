/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneLoadErrorNotice } from '../SceneLoadErrorNotice';
import { useEditorStore, setCommandDispatcher, getCommandDispatcher, getCommandBatchDispatcher, setCommandBatchDispatcher } from '@/stores/editorStore';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { useMessageTurn } from '@/hooks/useMessageTurn';
import { isOpenSceneOnlyHere } from '@/lib/projects/cloudScenes';

vi.mock('@/lib/projects/cloudScenes', async (original) => ({
  ...await original<typeof import('@/lib/projects/cloudScenes')>(),
  isOpenSceneOnlyHere: vi.fn(async () => false),
}));

const error = { reason: 'Bad scene', at: 1 };
const dispatch = vi.fn((_command: string, _payload: unknown) => ({ success: true }));
const action = () => within(screen.getByRole('alert')).getByRole('button', { name: 'New Scene' });
const modal = () => screen.getByRole('alertdialog');
const Recovery = ({ active }: { active: boolean }) => useMessageTurn('recovery', active) ? <span>Recovery owns the screen</span> : null;

beforeEach(() => {
  vi.stubGlobal('innerWidth', 320);
  localStorage.clear();
  useEditorStore.setState({ ...useEditorStore.getInitialState(), sceneLoadError: error, sceneModified: true, projectId: null });
  dispatch.mockReset();
  dispatch.mockReturnValue({ success: true });
  setCommandDispatcher(dispatch);
});
afterEach(() => { cleanup(); setCommandBatchDispatcher(undefined); vi.unstubAllGlobals(); vi.mocked(isOpenSceneOnlyHere).mockReset(); });

describe('compact lockout recovery action', () => {
  it('offers New Scene inside the notice, asks before discarding, returns focus on cancel then accepts a new scene', async () => {
    render(<SceneLoadErrorNotice />);
    action().focus();
    await act(async () => { fireEvent.click(action()); });
    expect(dispatch).not.toHaveBeenCalledWith('new_scene', expect.anything());
    expect(within(modal()).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await act(async () => { fireEvent.click(within(modal()).getByRole('button', { name: 'Cancel' })); });
    expect(action()).toHaveFocus();
    expect(useEditorStore.getState().sceneLoadError).toEqual(error);
    await act(async () => { fireEvent.click(action()); });
    await act(async () => { fireEvent.click(within(modal()).getByRole('button', { name: 'Confirm' })); });
    expect(dispatch).toHaveBeenCalledWith('new_scene', expect.anything());
    expect(useEditorStore.getState().sceneLoadError).toBeNull();
    expect(dispatch).not.toHaveBeenCalledWith('export_scene', expect.anything());
  });

  it.each([false, true])('preserves the lockout and never saves when new_scene fails (threw=%s)', async (threw) => {
    dispatch.mockImplementationOnce(() => {
      if (threw) throw new Error('unknown engine outcome');
      return { success: false };
    });
    render(<SceneLoadErrorNotice />);
    await act(async () => { fireEvent.click(action()); });
    await act(async () => { fireEvent.click(within(modal()).getByRole('button', { name: 'Confirm' })); });
    expect(useEditorStore.getState().sceneLoadError).not.toBeNull();
    expect(dispatch).not.toHaveBeenCalledWith('export_scene', expect.anything());
  });

  it('keeps the wide notice reload-only and the compact action scoped to its visible lifetime', () => {
    vi.stubGlobal('innerWidth', 1280);
    render(<SceneLoadErrorNotice />);
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload project' })).toBeInTheDocument();
    expect(within(screen.getByRole('alert')).queryByRole('button', { name: 'New Scene' })).toBeNull();
  });

  it('does not replace a different project after confirmation was opened', async () => {
    render(<SceneLoadErrorNotice />);
    await act(async () => { fireEvent.click(action()); });
    act(() => useEditorStore.setState({ projectId: 'other-project' }));
    await act(async () => { fireEvent.click(within(modal()).getByRole('button', { name: 'Confirm' })); });
    expect(dispatch).not.toHaveBeenCalledWith('new_scene', expect.anything());
  });

  it('cancels a pending confirmation when a higher priority message preempts the notice', async () => {
    const view = render(<><SceneLoadErrorNotice /><Recovery active={false}/></>);
    await act(async () => { fireEvent.click(action()); });
    expect(modal()).toBeInTheDocument();
    view.rerender(<><SceneLoadErrorNotice /><Recovery active /></>);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(dispatch).not.toHaveBeenCalledWith('new_scene', expect.anything());
    view.rerender(<><SceneLoadErrorNotice /><Recovery active={false}/></>);
    expect(action()).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does not dispatch if preempted while the unsaved cloud check is pending', async () => {
    let resolve!: (value: boolean) => void;
    vi.mocked(isOpenSceneOnlyHere).mockReturnValueOnce(new Promise(r => { resolve = r; }));
    useEditorStore.setState({ sceneModified: false, openSceneModified: false, projectId: 'project' });
    const view = render(<><SceneLoadErrorNotice /><Recovery active={false}/></>);
    fireEvent.click(action());
    expect(resolve).toBeDefined();
    view.rerender(<><SceneLoadErrorNotice /><Recovery active /></>);
    await act(async () => { resolve(false); });
    expect(dispatch).not.toHaveBeenCalledWith('new_scene', expect.anything());
  });
  it('rejects a confirmation after actual project A→B→A ownership changes', async () => {
    useEditorStore.setState({ projectId: 'A' });
    render(<SceneLoadErrorNotice />);
    await act(async () => { fireEvent.click(action()); });
    act(() => {
      useEditorStore.getState().setProjectId('B');
      useEditorStore.getState().setProjectId('A');
    });
    await act(async () => { fireEvent.click(within(modal()).getByRole('button', { name: 'Confirm' })); });
    expect(dispatch).not.toHaveBeenCalledWith('new_scene', expect.anything());
  });

  const replacements = ['new_scene', 'load_scene', 'import_scene_json'] as const;
  const paths = ['raw', 'batch'] as const;
  const outcomes = ['accepted', 'uncertain', 'refused'] as const;
  it.each(paths.flatMap(path => replacements.flatMap(command => outcomes.map(outcome => ({ path, command, outcome })))))(
    'scopes confirmation to current scene ($path $command $outcome)', async ({ path, command, outcome }) => {
      const reply = outcome === 'accepted' ? { success: true } : {
        success: false, error: 'engine refused', ...(outcome === 'uncertain' ? { threw: true as const } : {}),
      };
      setCommandBatchDispatcher(() => ({ ...reply, results: [reply] }));
      render(<SceneLoadErrorNotice />);
      await act(async () => { fireEvent.click(action()); });
      act(() => {
        if (path === 'raw') {
          dispatch.mockReturnValueOnce(reply);
          getCommandDispatcher()!(command, {});
        } else getCommandBatchDispatcher()!([{ command, payload: {} }]);
      });
      dispatch.mockClear();
      await act(async () => { fireEvent.click(within(modal()).getByRole('button', { name: 'Confirm' })); });
      if (outcome === 'refused') expect(dispatch).toHaveBeenCalledWith('new_scene', expect.anything());
      else {
        expect(dispatch).not.toHaveBeenCalledWith('new_scene', expect.anything());
        expect(useEditorStore.getState().sceneLoadError).toEqual(error);
      }
    },
  );

  it('rejects after an actual receipt independently of dispatch tracking', async () => {
    render(<SceneLoadErrorNotice />);
    await act(async () => { fireEvent.click(action()); });
    await act(async () => { handleTransformEvent('SCENE_LOADED', { name: 'Incoming' }, useEditorStore.setState, useEditorStore.getState); });
    await act(async () => { fireEvent.click(within(modal()).getByRole('button', { name: 'Confirm' })); });
    expect(dispatch).not.toHaveBeenCalledWith('new_scene', expect.anything());
  });

  it('rejects a pending cloud-only check after accepted raw scene replacement', async () => {
    let resolve!: (value: boolean) => void;
    vi.mocked(isOpenSceneOnlyHere).mockReturnValueOnce(new Promise(r => { resolve = r; }));
    useEditorStore.setState({ sceneModified: false, openSceneModified: false, projectId: 'project' });
    render(<SceneLoadErrorNotice />);
    fireEvent.click(action());
    expect(resolve).toBeDefined();
    act(() => { getCommandDispatcher()!('import_scene_json', { json: '{}' }); });
    dispatch.mockClear();
    await act(async () => { resolve(false); });
    expect(dispatch).not.toHaveBeenCalledWith('new_scene', expect.anything());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

});
