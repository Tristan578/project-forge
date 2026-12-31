/**
 * Selecting parts of a mesh, with the real panel, store, keys and event handler (#10995).
 * Only the engine is a double: it records commands, and the test sends its events.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, act } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { setEditModeDispatcher } from '@/stores/slices/editModeSlice';
import { handleEditModeEvent } from '@/hooks/events/editModeEvents';
import { useEditModeShortcuts } from '@/hooks/useEditModeShortcuts';
import { EditModeInspector } from '../EditModeInspector';

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

function Editor() {
  useEditModeShortcuts();
  return <><canvas data-testid="viewport" tabIndex={0} /><input aria-label="Name" /><EditModeInspector /></>;
}

const engine = vi.fn();
const before = useEditorStore.getState();
const fromEngine = (type: string, payload: unknown) =>
  act(() => { handleEditModeEvent(type, payload, useEditorStore.setState, useEditorStore.getState); });
const press = (key: string, more: object = {}) => fireEvent.keyDown(screen.getByTestId('viewport'), { key, ...more });
const selected = () => engine.mock.lastCall;

beforeEach(() => {
  engine.mockReset().mockReturnValue({ success: true });
  toast.error.mockReset();
  setEditModeDispatcher(engine);
  useEditorStore.setState({ primaryId: 'cube' });
  render(<Editor />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit mesh' }));
  expect(engine).toHaveBeenLastCalledWith('enter_edit_mode', { entityId: 'cube' });
  fromEngine('edit_mode_entered', { entityId: 'cube' });
  // A unit cube, as `core/mesh_selection.rs` counts it.
  fromEngine('edit_mode_mesh_stats', { entityId: 'cube', vertexCount: 8, edgeCount: 18, faceCount: 12 });
  fromEngine('edit_mode_selection_changed', { entityId: 'cube', indices: [], mode: 'face' });
});
afterEach(() => {
  cleanup();
  useEditorStore.setState(before, true);
});

describe('selecting parts of a mesh', () => {
  it('a pick in the viewport shows in the panel and makes Extrude available', () => {
    const extrude = screen.getByRole<HTMLButtonElement>('button', { name: 'Extrude' });
    expect(extrude.disabled).toBe(true);

    fromEngine('edit_mode_selection_changed', { entityId: 'cube', indices: [5], mode: 'face' });
    expect(screen.getByText('Selected: 1 face')).toBeDefined();
    fireEvent.click(extrude);
    const [command, payload] = engine.mock.lastCall as [string, { params: string }];
    expect(command).toBe('mesh_operation');
    expect(JSON.parse(payload.params)).toMatchObject({ indices: [5] });
  });

  it('takes the mode from the engine, which has one for each object', () => {
    fromEngine('edit_mode_selection_changed', { entityId: 'cube', indices: [1, 2], mode: 'vertex' });
    expect(screen.getByText('Selected: 2 vertices')).toBeDefined();
  });

  it('a new mode clears the selection and counts its own elements', () => {
    fromEngine('edit_mode_selection_changed', { entityId: 'cube', indices: [5], mode: 'face' });
    fireEvent.click(screen.getByRole('button', { name: 'Vertex' }));
    expect(selected()).toEqual(['set_selection_mode', { entityId: 'cube', mode: 'vertex' }]);
    expect(screen.getByText('Selected: 0 vertices')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(selected()).toEqual(['select_elements', { entityId: 'cube', indices: [0, 1, 2, 3, 4, 5, 6, 7] }]);
  });

  it.each([
    ['the buttons', (name: string) => fireEvent.click(screen.getByRole('button', { name }))],
    ['the keyboard', (name: string) => {
      if (name === 'Select none') press('Escape');
      else press(name === 'Select all' ? 'a' : 'i', { ctrlKey: true });
    }],
  ])('selects all, none and the others with %s', (_way, use) => {
    fromEngine('edit_mode_selection_changed', { entityId: 'cube', indices: [0, 11], mode: 'face' });
    use('Invert');
    expect(selected()).toEqual(['select_elements', { entityId: 'cube', indices: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }]);
    use('Select all');
    expect(selected()).toEqual(['select_elements', { entityId: 'cube', indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }]);
    use('Select none');
    expect(selected()).toEqual(['select_elements', { entityId: 'cube', indices: [] }]);
  });

  it('keeps Delete and Escape away from the object, only while its mesh is edited', () => {
    const forObjects = vi.fn();
    window.addEventListener('keydown', forObjects);
    press('Delete');
    press('Escape');
    expect(forObjects).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Delete' });
    expect(forObjects).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    press('Delete');
    expect(forObjects).toHaveBeenCalledTimes(2);
    window.removeEventListener('keydown', forObjects);
  });

  it('says why the engine refused, and keeps what was selected', () => {
    fromEngine('edit_mode_selection_changed', { entityId: 'cube', indices: [5], mode: 'face' });
    engine.mockReturnValue({ success: false, error: 'Engine is not loaded' });
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByText('Selected: 1 face')).toBeDefined();

    fromEngine('edit_mode_refused', { entityId: 'cube', message: 'This mesh has no face 99.' });
    expect(toast.error).toHaveBeenCalledWith('This mesh has no face 99.', expect.anything());
    expect(screen.getByText('Selected: 1 face')).toBeDefined();
  });
});
