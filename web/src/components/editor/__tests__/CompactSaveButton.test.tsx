// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { useEditorStore } from '@/stores/editorStore';
import { CompactSaveButton } from '../CompactSaveButton';

const publishing = vi.hoisted(() => ({ now: false }));
vi.mock('@/lib/publishing/publishProject', () => ({ isPublishing: () => publishing.now }));
vi.mock('@/lib/projects/saveOpenProject', () => ({ saveOpenProject: vi.fn(async () => ({ status: 'cancelled' })) }));

const AT = '2026-12-25T10:00:00Z';
const show = (state: Partial<ReturnType<typeof useEditorStore.getState>> = {}) => {
  useEditorStore.setState({
    projectId: 'p', engineMode: 'edit', cloudSaveStatus: 'idle', sceneModified: false, cloudModified: false, lastCloudSave: AT, ...state,
  });
  render(<CompactSaveButton />);
};

describe('Save on a phone (#10662)', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { cleanup(); useEditorStore.setState({ projectId: null, engineMode: 'edit', cloudSaveStatus: 'idle' }); });

  it.each([
    ['Save', { sceneModified: true }, 'Unsaved changes'],
    ['Save', { cloudModified: true }, 'Unsaved changes'],
    ['Save', { lastCloudSave: null }, 'Unsaved changes'],
    ['Saved', {}, 'Saved'],
    ['Save again', { cloudSaveStatus: 'error' as const, cloudModified: true }, 'Not saved'],
  ])('says "%s" for %j, tells a screen reader, and saves', (name, state, spoken) => {
    show(state);
    expect(screen.getByRole('status')).toHaveTextContent(spoken);
    fireEvent.click(screen.getByRole('button', { name }));
    expect(saveOpenProject).toHaveBeenCalledTimes(1);
  });

  it('does not save twice at once', () => {
    show({ cloudSaveStatus: 'saving' });
    fireEvent.click(screen.getByRole('button', { name: 'Saving…' }));
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(saveOpenProject).not.toHaveBeenCalled();
  });

  /** Whether the browser is left to offer its own "save page". */
  const pressCtrlS = (more = {}) => fireEvent.keyDown(window, { key: 's', ctrlKey: true, ...more });

  it('saves with Ctrl+S on a keyboard, too, and once however long it is held', async () => {
    let finish!: () => void;
    vi.mocked(saveOpenProject).mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ status: 'cancelled' }); }));
    show();
    expect(pressCtrlS()).toBe(false);
    expect(pressCtrlS({ repeat: true })).toBe(false);
    // Pressed again before the engine has answered.
    expect(pressCtrlS()).toBe(false);
    expect(saveOpenProject).toHaveBeenCalledTimes(1);
    finish();
    await vi.waitFor(() => { pressCtrlS(); expect(saveOpenProject).toHaveBeenCalledTimes(2); });
  });

  it('leaves the save to publishing while that runs', () => {
    publishing.now = true;
    show({ cloudModified: true });
    expect(pressCtrlS()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    publishing.now = false;
    expect(saveOpenProject).not.toHaveBeenCalled();
  });

  it.each([[{ projectId: null }], [{ engineMode: 'play' as const }]])('is not there for %j', (state) => {
    show(state);
    expect(screen.queryByRole('button')).toBeNull();
    expect(pressCtrlS()).toBe(false);
    expect(saveOpenProject).not.toHaveBeenCalled();
  });
});
