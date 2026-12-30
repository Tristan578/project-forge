/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { setSelectionDispatcher } from '@/stores/slices/selectionSlice';
import { setSpriteDispatcher } from '@/stores/slices/spriteSlice';
import type { SceneGraph } from '@/stores/slices/types';
import { showError } from '@/lib/toast';
import { FirstSpriteHint } from '../FirstSpriteHint';

vi.mock('@/lib/toast', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/toast')>()), showError: vi.fn() }));

const graph = (...ids: string[]): SceneGraph => ({
  nodes: Object.fromEntries(ids.map((id) => [id, { entityId: id, name: id, parentId: null, children: [], components: [], visible: true }])),
  rootIds: ids,
});
const button = () => screen.queryByRole('button', { name: 'Add your first sprite' });

describe('FirstSpriteHint (#10802)', () => {
  const send = vi.fn((_command: string, _payload: unknown): { success: boolean } => ({ success: true }));

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    setSpriteDispatcher(send);
    setSelectionDispatcher(send);
    useEditorStore.setState({ projectType: '2d', sceneGraph: graph(), primaryId: null });
  });
  afterEach(() => {
    cleanup();
    setSpriteDispatcher(null);
    setSelectionDispatcher(() => {});
  });

  it('adds a sprite with a picture, selects it when the engine has it, and goes', () => {
    render(<FirstSpriteHint />);
    fireEvent.click(button()!);
    expect(send).toHaveBeenCalledExactlyOnceWith('spawn_sprite', expect.objectContaining({ textureAssetId: 'builtin:hero' }));

    const { id } = send.mock.calls[0][1] as { id: string };
    act(() => useEditorStore.setState({ sceneGraph: graph(id) }));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith('select_entity', { entityId: id, mode: 'replace' });
    expect(useEditorStore.getState().primaryId).toBe(id);
    expect(button()).toBeNull();
  });

  it('says so when the engine does not take the sprite, and stays', () => {
    send.mockReturnValueOnce({ success: false });
    render(<FirstSpriteHint />);
    fireEvent.click(button()!);
    expect(showError).toHaveBeenCalledTimes(1);
    expect(button()).not.toBeNull();
  });

  it.each([
    ['a scene with an object', { sceneGraph: graph('a') }],
    ['a 3D project', { projectType: '3d' as const }],
  ])('is not shown in %s', (_where, state) => {
    useEditorStore.setState(state);
    render(<FirstSpriteHint />);
    expect(button()).toBeNull();
  });

  it('does not come back after it was closed', () => {
    const { unmount } = render(<FirstSpriteHint />);
    fireEvent.click(screen.getByRole('button', { name: 'Close this hint' }));
    expect(button()).toBeNull();
    unmount();
    render(<FirstSpriteHint />);
    expect(button()).toBeNull();
  });
});
