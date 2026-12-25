/**
 * Render tests for PublishDialog component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { PLAYER_LOADS_FILES } from '@/lib/config/publishedFiles';
import { PublishDialog } from '../PublishDialog';
import { usePublishStore } from '@/stores/publishStore';
import { useEditorStore } from '@/stores/editorStore';
import { captureCanvasThumbnail } from '@/lib/thumbnail/captureCanvas';

vi.mock('@/lib/thumbnail/captureCanvas', () => ({ captureCanvasThumbnail: vi.fn(async () => 'data:image/png;base64,x') }));

vi.mock('@/stores/publishStore', () => ({
  usePublishStore: vi.fn(() => ({})),
}));

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('lucide-react', () => ({
  X: (props: Record<string, unknown>) => <span data-testid="x-icon" {...props} />,
  Globe: (props: Record<string, unknown>) => <span data-testid="globe-icon" {...props} />,
  Loader2: (props: Record<string, unknown>) => <span data-testid="loader-icon" {...props} />,
  Check: (props: Record<string, unknown>) => <span data-testid="check-icon" {...props} />,
  AlertCircle: (props: Record<string, unknown>) => <span data-testid="alert-icon" {...props} />,
  Copy: (props: Record<string, unknown>) => <span data-testid="copy-icon" {...props} />,
  Tag: (props: Record<string, unknown>) => <span data-testid="tag-icon" {...props} />,
}));

describe('PublishDialog', () => {
  const mockOnClose = vi.fn();
  const mockPublishGame = vi.fn();
  const mockSetStartScene = vi.fn();
  const mockCheckSlug = vi.fn().mockResolvedValue(true);

  function setupStore({
    sceneName = 'My Game',
    projectId = 'proj-1',
    isPublishing = false,
    publishError = null as string | null,
    missingFiles = [] as { id: string; name: string }[],
    canImportMissing = true,
    scenes = [] as Array<{ id: string; name: string; isStartScene: boolean }>,
    cloudModified = false,
    activeSceneId = 'b' as string | null,
  } = {}) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useEditorStore).mockImplementation((selector: any) => {
      const state = { sceneName, projectId, scenes, activeSceneId, setStartScene: mockSetStartScene, sceneModified: false, cloudModified };
      return typeof selector === 'function' ? selector(state) : state;
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(usePublishStore).mockImplementation((selector: any) => {
      const state = {
        isPublishing,
        publishError,
        missingFiles,
        canImportMissing,
        publishGame: mockPublishGame,
        checkSlug: mockCheckSlug,
      };
      return typeof selector === 'function' ? selector(state) : state;
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('returns null when not open', () => {
    setupStore();
    const { container } = render(<PublishDialog isOpen={false} onClose={mockOnClose} />);
    expect(container.firstChild).toBeNull();
  });

  it('names the scene that is published when there are several, and lets the author choose (#10600)', async () => {
    const scenes = [{ id: 'a', name: 'Cave', isStartScene: false }, { id: 'b', name: 'Title', isStartScene: true }];
    setupStore({ scenes });
    // Opening it fills in the title and the address.
    const { unmount, rerender } = render(<PublishDialog isOpen={false} onClose={mockOnClose} />);
    rerender(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    const select = screen.getByLabelText<HTMLSelectElement>('Start scene');
    expect(select.selectedOptions[0].textContent).toBe('Title');
    fireEvent.change(select, { target: { value: 'a' } });
    // Closing the dialog now would change nothing.
    expect(select.selectedOptions[0].textContent).toBe('Cave');
    expect(mockSetStartScene).not.toHaveBeenCalled();
    mockPublishGame.mockResolvedValue({ url: '/play/x' });
    fireEvent.click(screen.getByRole('button', { name: /^Publish$/ }));
    await vi.waitFor(() => expect(mockSetStartScene).toHaveBeenCalledWith('a'));
    expect(mockPublishGame.mock.calls[0].slice(5, 7)).toEqual(['a', undefined]);
    unmount();
    setupStore({ scenes: scenes.slice(1) });
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.queryByLabelText('Start scene')).toBeNull();
  });

  it('sends a picture of the canvas only when the open scene is the published one', async () => {
    const scenes = [{ id: 'a', name: 'Cave', isStartScene: false }, { id: 'b', name: 'Title', isStartScene: true }];
    mockPublishGame.mockResolvedValue({ url: '/play/x' });
    const publish = async (activeSceneId: string | null, list = scenes) => {
      vi.mocked(captureCanvasThumbnail).mockClear();
      mockPublishGame.mockClear();
      setupStore({ scenes: list, activeSceneId });
      const { rerender, unmount } = render(<PublishDialog isOpen={false} onClose={mockOnClose} />);
      rerender(<PublishDialog isOpen={true} onClose={mockOnClose} />);
      const isTold = screen.queryByText(/The picture of the game is taken from the open scene, and that is another one/) !== null;
      fireEvent.click(screen.getByRole('button', { name: /^Publish$/ }));
      await vi.waitFor(() => expect(mockPublishGame).toHaveBeenCalled());
      unmount();
      return { isTold, captures: vi.mocked(captureCanvasThumbnail).mock.calls.length, sent: mockPublishGame.mock.calls[0].slice(5, 7) };
    };
    expect(await publish('a')).toEqual({ isTold: true, captures: 0, sent: ['b', undefined] });
    expect(await publish('b')).toEqual({ isTold: false, captures: 1, sent: ['b', { thumbnail: 'data:image/png;base64,x', thumbnailSceneId: 'b' }] });
    expect(await publish('b', scenes.slice(1))).toEqual({ isTold: false, captures: 1, sent: [undefined, { thumbnail: 'data:image/png;base64,x', thumbnailSceneId: 'b' }] });
  });

  it('says when the project has changes that are not in the game', () => {
    setupStore({ cloudModified: true });
    const { unmount } = render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText(/You have changes that are not in the cloud yet/)).toBeInTheDocument();
    unmount();
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.queryByText(/You have changes/)).toBeNull();
  });

  it('renders Publish Game heading when open', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Publish Game')).toBeInTheDocument();
  });

  it('says what a published game cannot do yet', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText(/Menus, dialogue and sound are missing/)).toBeDefined();
  });

  it('renders title input with placeholder', () => {
    setupStore({ sceneName: 'My Scene' });
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByPlaceholderText('My Awesome Game')).toBeInTheDocument();
  });

  it('renders URL Slug label', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('URL Slug')).toBeInTheDocument();
  });

  it('renders Description textarea', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByPlaceholderText('A brief description of your game')).toBeInTheDocument();
  });

  it('renders Tags section', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByPlaceholderText('e.g. platformer, puzzle')).toBeInTheDocument();
  });

  it('calls onClose when Cancel is clicked', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    fireEvent.click(screen.getByText('Cancel'));
    expect(mockOnClose).toHaveBeenCalled();
  });

  it('calls onClose when X is clicked', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    fireEvent.click(screen.getByTestId('x-icon').closest('button')!);
    expect(mockOnClose).toHaveBeenCalled();
  });

  it('shows Publish button', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Publish')).toBeInTheDocument();
  });

  it('shows Publishing... when isPublishing', () => {
    setupStore({ isPublishing: true });
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Publishing...')).toBeInTheDocument();
  });

  it('shows error message when publishError set', () => {
    setupStore({ publishError: 'Slug already taken' });
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Slug already taken')).toBeInTheDocument();
  });

  it('names the files that visitors would not get, and publishes without them when told to (#10654)', async () => {
    setupStore({ publishError: 'This game uses a file that is not stored.', missingFiles: [{ id: 'f1', name: 'jump.wav' }] });
    mockPublishGame.mockResolvedValue({ url: '/play/me/my-game', fileBytes: 120 * 1024 * 1024 });
    const { rerender } = render(<PublishDialog isOpen={false} onClose={mockOnClose} />);
    rerender(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByRole('alert')).toHaveTextContent('jump.wav');
    expect(screen.getByText(/A photo can hold the place where it was taken/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Publish without them' }));
    expect(await screen.findByText('Your game keeps its files, but does not show them yet.')).toBeInTheDocument();
    expect(screen.queryByText(/Every visitor downloads/)).toBeNull();
    expect(mockPublishGame.mock.calls[0][7]).toEqual(['f1']);
  });

  it('promises visitors the files only when the player loads them', () => {
    // Whoever sets this to true changes what is expected here with it.
    expect(PLAYER_LOADS_FILES).toBe(false);
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText(/does not show them to visitors yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Visitors get the files/)).toBeNull();
  });

  it('does not offer to import files again where none are stored', () => {
    setupStore({ publishError: 'Not stored.', missingFiles: [{ id: 'f1', name: 'jump.wav' }], canImportMissing: false });
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByRole('alert')).toHaveTextContent('This server does not store files yet');
    expect(screen.getByRole('alert')).not.toHaveTextContent('import them again');
    expect(screen.getByRole('button', { name: 'Publish without them' })).toBeInTheDocument();
  });

  it('adds tag when Add button is clicked', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    const tagInput = screen.getByPlaceholderText('e.g. platformer, puzzle');
    fireEvent.change(tagInput, { target: { value: 'platformer' } });
    fireEvent.click(screen.getByText('Add'));
    expect(screen.getByText('platformer')).toBeInTheDocument();
  });
});
