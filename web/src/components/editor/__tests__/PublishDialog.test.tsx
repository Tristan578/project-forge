/**
 * Render tests for PublishDialog component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { PublishDialog } from '../PublishDialog';
import { usePublishStore } from '@/stores/publishStore';
import { useEditorStore } from '@/stores/editorStore';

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
  const mockFetchPublications = vi.fn();
  const mockCheckSlug = vi.fn().mockResolvedValue(true);

  function setupStore({
    sceneName = 'My Game',
    projectId = 'proj-1',
    isPublishing = false,
    publishError = null as string | null,
    publications = [] as Array<Record<string, unknown>>,
  } = {}) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useEditorStore).mockImplementation((selector: any) => {
      const state = { sceneName, projectId };
      return typeof selector === 'function' ? selector(state) : state;
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(usePublishStore).mockImplementation((selector: any) => {
      const state = {
        isPublishing,
        publishError,
        publications,
        fetchPublications: mockFetchPublications,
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

  it('renders Publish Game heading when open', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Publish Game')).toBeInTheDocument();
  });

  it('says which older game has to be published again, and publishes it under its own link', async () => {
    mockCheckSlug.mockResolvedValue(false);
    const game = { id: 'g', title: 'Old Quest', slug: 'old-quest', description: 'Long ago', projectId: 'proj-1' };
    setupStore({ publications: [{ ...game, showsDraft: true }, { ...game, id: 'x', title: 'Other project', projectId: 'proj-2', showsDraft: true }, { ...game, id: 'n', title: 'New', slug: 'new', showsDraft: false }] });
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    expect(mockFetchPublications).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(/Publish this game again/).map(({ textContent }) => textContent)).toEqual(['Publish this game again: Old Quest']);

    fireEvent.click(screen.getByText('Use its title and link'));
    expect(screen.getByPlaceholderText('my-awesome-game')).toHaveValue('old-quest');
    expect(screen.getByText('Publishing now updates it.')).toBeDefined();
    fireEvent.click(screen.getByText('Publish'));
    await vi.waitFor(() => expect(mockPublishGame).toHaveBeenCalledWith('proj-1', 'Old Quest', 'old-quest', 'Long ago', [], null));
  });

  it('lets the author type the link of their own game, which is taken', async () => {
    mockCheckSlug.mockResolvedValue(false);
    setupStore({ publications: [{ id: 'g', title: 'Mine', slug: 'mine', projectId: 'proj-1' }] });
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    fireEvent.change(screen.getByPlaceholderText('My Awesome Game'), { target: { value: 'Mine' } });
    const link = screen.getByPlaceholderText('my-awesome-game');
    fireEvent.change(link, { target: { value: 'taken' } });
    await vi.waitFor(() => expect(screen.getByText('Publish').closest('button')).toBeDisabled());
    fireEvent.change(link, { target: { value: 'mine' } });
    await vi.waitFor(() => expect(mockCheckSlug).toHaveBeenLastCalledWith('mine'));
    expect(screen.getByText('Publish').closest('button')).toBeEnabled();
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

  it('adds tag when Add button is clicked', () => {
    setupStore();
    render(<PublishDialog isOpen={true} onClose={mockOnClose} />);
    const tagInput = screen.getByPlaceholderText('e.g. platformer, puzzle');
    fireEvent.change(tagInput, { target: { value: 'platformer' } });
    fireEvent.click(screen.getByText('Add'));
    expect(screen.getByText('platformer')).toBeInTheDocument();
  });
});
