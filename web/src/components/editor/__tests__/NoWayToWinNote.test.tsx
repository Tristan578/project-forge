/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { addGoal } from '@/lib/gameParts/addGoal';
import { showError, showSuccess } from '@/lib/toast';
import { NoWayToWinNote } from '../NoWayToWinNote';

vi.mock('@/lib/gameParts/addGoal', () => ({ addGoal: vi.fn() }));
vi.mock('@/lib/toast', () => ({ showError: vi.fn(), showSuccess: vi.fn() }));

const NONE = 'You can play, but there is no way to win yet.';
const BROKEN_GOAL = {
  flag: [{ type: 'winCondition' as const, winCondition: { conditionType: 'reachGoal' as const, targetScore: null, targetEntityId: 'gone' } }],
};

beforeEach(() => {
  localStorage.clear();
  useEditorStore.setState({
    sceneGraph: { nodes: {}, rootIds: [] }, allGameComponents: {}, projectType: '3d', projectId: 'p1', noWayToWin: true,
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('NoWayToWinNote', () => {
  it('adds a goal with one click, says so and goes away', async () => {
    vi.mocked(addGoal).mockResolvedValue({ ok: true, message: 'Added a goal.' });
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent(NONE);
    fireEvent.click(screen.getByRole('button', { name: 'Add a goal' }));
    await waitFor(() => expect(showSuccess).toHaveBeenCalledWith('Added a goal.'));
    expect(useEditorStore.getState().noWayToWin).toBe(false);
  });

  it('stays, and can be used again, when that fails', async () => {
    vi.mocked(addGoal).mockResolvedValue({ ok: false, error: 'The game did not stop.' });
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a goal' }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith('The game did not stop.'));
    expect(useEditorStore.getState().noWayToWin).toBe(true);
    expect(screen.getByRole('button', { name: 'Add a goal' })).toBeEnabled();
    // It is not answered yet, so the next Play shows it again.
    cleanup();
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('lets a game go without a goal, which is saved with the scene', () => {
    const onDismiss = vi.fn();
    render(<NoWayToWinNote onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: 'It needs no goal' }));
    expect(useEditorStore.getState().sceneGraph.completionMode).toBe('sandbox');
    expect(showSuccess).toHaveBeenCalledWith(expect.stringContaining('Scene Settings, Completion mode'));
    expect(useEditorStore.getState().noWayToWin).toBe(false);
    expect(onDismiss).toHaveBeenCalled();
  });

  it('is answered once for each project', () => {
    const first = render(<NoWayToWinNote onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close this note' }));
    first.unmount();
    render(<NoWayToWinNote onDismiss={vi.fn()} />).unmount();
    expect(screen.queryByRole('status')).toBeNull();
    useEditorStore.setState({ projectId: 'p2' });
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('says why a goal is out of reach, also after the note about none was closed', () => {
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close this note' }));
    cleanup();
    useEditorStore.setState({ allGameComponents: BROKEN_GOAL });
    render(<NoWayToWinNote onDismiss={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('you cannot win yet: the object to reach is not in the scene.');
    expect(screen.queryByRole('button', { name: 'It needs no goal' })).toBeNull();
  });

  it('can be closed, and offers no goal in a 2D game', () => {
    const onDismiss = vi.fn();
    useEditorStore.setState({ projectType: '2d' });
    render(<NoWayToWinNote onDismiss={onDismiss} />);
    expect(screen.queryByRole('button', { name: 'Add a goal' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close this note' }));
    expect(onDismiss).toHaveBeenCalled();
    expect(useEditorStore.getState().noWayToWin).toBe(false);
  });
});
