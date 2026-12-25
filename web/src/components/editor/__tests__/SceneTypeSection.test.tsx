/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { getCommandDispatcher, setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { SceneTypeSection } from '../SceneTypeSection';

const node = (entityId: string, name: string) => ({ entityId, name, parentId: null, children: [], components: [], visible: true });

describe('2D or 3D, in the scene settings', () => {
  const before = useEditorStore.getState();
  const dispatcherBefore = getCommandDispatcher();
  const dispatch = vi.fn();

  const open = (names: string[]) => {
    const nodes = Object.fromEntries(names.map((name) => [name, node(name, name)]));
    useEditorStore.setState({ projectType: '3d', sceneGraph: { ...before.sceneGraph, nodes, rootIds: names } });
    render(<SceneTypeSection />);
    return screen.getByRole('radio', { name: '2D' }) as HTMLInputElement;
  };

  beforeEach(() => {
    dispatch.mockClear();
    setCommandDispatcher(dispatch);
  });
  afterEach(() => {
    cleanup();
    useEditorStore.setState(before, true);
    if (dispatcherBefore) setCommandDispatcher(dispatcherBefore);
  });

  it('lets an empty scene, which has only the camera of the editor, become 2D', () => {
    const flat = open(['Main Camera']);
    expect(flat.checked).toBe(false);
    fireEvent.click(flat);
    expect(dispatch).toHaveBeenCalledWith('set_project_type', { projectType: '2d' });
    expect(flat.checked).toBe(true);
    expect(screen.queryByText(/Only an empty scene/)).toBeNull();
  });

  it('keeps the type of a scene with objects, which would disappear, and says why', () => {
    const flat = open(['Main Camera', 'Cube']);
    expect(flat.disabled).toBe(true);
    expect(screen.getByText(/Only an empty scene can change/)).toBeTruthy();
    expect(screen.getByRole('radiogroup').getAttribute('aria-describedby')).toBe(screen.getByText(/Only an empty scene/).id);
  });
});
