/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { componentsFor } from '@/lib/gameParts/gameParts';
import { addWayToWin } from '@/lib/gameParts/gamePartActions';
import { showError, showSuccess } from '@/lib/toast';
import { NoWayToWinNote } from '../NoWayToWinNote';

vi.mock('@/lib/gameParts/gamePartActions', () => ({ addWayToWin: vi.fn() }));
vi.mock('@/lib/toast', () => ({ showError: vi.fn(), showSuccess: vi.fn() }));

const node = (entityId: string) => ({ entityId, name: entityId, parentId: null, children: [], components: [], visible: true });
const player = componentsFor('player', 'player', [0, 0, 0]);
const coin = componentsFor('coin', 'coin', [0, 0, 0]);

beforeEach(() => { localStorage.clear(); useEditorStore.setState({ projectId: 'one',
  sceneGraph: { nodes: { player: node('player'), coin: node('coin') }, rootIds: ['player', 'coin'] },
  allGameComponents: {}, projectType: '3d', noWayToWin: true,
}); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('NoWayToWinNote', () => {
  it.each([
    ['Add a goal', { player }],
    ['Win by collecting all coins', { player, coin }],
    ['Add a player', { coin }],
  ])('offers "%s"', (offer, allGameComponents) => {
    useEditorStore.setState({ allGameComponents });
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    expect(screen.getByRole('button', { name: offer })).toBeInTheDocument();
  });

  it('does it with one click, says so and goes away', async () => {
    vi.mocked(addWayToWin).mockResolvedValue({ ok: true, entityId: 'goal', message: 'Added a goal.' });
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a goal' }));
    await waitFor(() => expect(showSuccess).toHaveBeenCalledWith('Added a goal.'));
    expect(useEditorStore.getState().noWayToWin).toBe(false);
  });

  it('stays, and can be used again, when that fails', async () => {
    vi.mocked(addWayToWin).mockResolvedValue({ ok: false, error: 'The game did not stop.' });
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a goal' }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith('The game did not stop.'));
    expect(useEditorStore.getState().noWayToWin).toBe(true);
    expect(screen.getByRole('button', { name: 'Add a goal' })).toBeEnabled();
  });

  it('stays closed in this project, but not in another one', () => {
    const { unmount } = render(<NoWayToWinNote onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close this note' }));
    unmount();
    const again = render(<NoWayToWinNote onDismiss={vi.fn()} />);
    expect(screen.queryByRole('status')).toBeNull();
    again.unmount();
    useEditorStore.setState({ projectId: 'two' });
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('can be closed, and only tells in a 2D game', () => {
    const onDismiss = vi.fn();
    useEditorStore.setState({ projectType: '2d' });
    render(<NoWayToWinNote onDismiss={onDismiss} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close this note' }));
    expect(onDismiss).toHaveBeenCalled();
    expect(useEditorStore.getState().noWayToWin).toBe(false);
  });
});
