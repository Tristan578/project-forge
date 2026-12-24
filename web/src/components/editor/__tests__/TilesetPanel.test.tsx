/**
 * Render tests for TilesetPanel component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { TilesetPanel } from '../TilesetPanel';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';

vi.mock('@/lib/toast', () => ({ showInfo: vi.fn(), showError: vi.fn(), showPersistentError: vi.fn() }));

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('lucide-react', () => ({
  Upload: (props: Record<string, unknown>) => <span data-testid="upload-icon" {...props} />,
}));

const fakeTileset = {
  assetId: 'ts-1',
  name: 'dungeon',
  tileSize: [32, 32] as [number, number],
  gridSize: [4, 4] as [number, number],
  spacing: 0,
  margin: 0,
  tiles: [],
};

describe('TilesetPanel', () => {
  const mockSetTileset = vi.fn();
  const mockSetActiveTileset = vi.fn();
  const mockSetTilesetImage = vi.fn();
  const mockRestoreAsset = vi.fn((..._args: unknown[]): { success: boolean; error?: string } => ({ success: true }));

  const pickImage = () => fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [new File(['bytes'], 'dungeon.png', { type: 'image/png' })] },
  });

  function setupStore({
    tilesets = {} as Record<string, typeof fakeTileset>,
    activeTilesetId = null as string | null,
    tilesetImages = {} as Record<string, string>,
  } = {}) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const state: any = {
      tilesets,
      activeTilesetId,
      tilesetImages,
      setTilesetImage: mockSetTilesetImage,
      restoreAsset: mockRestoreAsset,
      setActiveTileset: mockSetActiveTileset,
      setTileset: mockSetTileset,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useEditorStore).mockImplementation((selector: any) => (typeof selector === 'function' ? selector(state) : state));
    vi.mocked(useEditorStore).getState = vi.fn(() => state) as never;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows "No tilesets imported yet" when empty', () => {
    setupStore();
    render(<TilesetPanel />);
    expect(screen.getByText('No tilesets imported yet')).toBeInTheDocument();
  });

  it('gives the engine and the panel the image under the id of the tileset', async () => {
    setupStore();
    render(<TilesetPanel />);
    pickImage();
    await vi.waitFor(() => expect(mockSetTileset).toHaveBeenCalled());
    const [id, data] = mockSetTileset.mock.lastCall as [string, { assetId: string; name: string }];
    expect(data).toMatchObject({ assetId: id, name: 'dungeon' });
    expect(mockRestoreAsset).toHaveBeenCalledWith(id, 'texture', 'data:image/png;base64,Ynl0ZXM=');
    expect(mockSetTilesetImage).toHaveBeenCalledWith(id, 'data:image/png;base64,Ynl0ZXM=');
    expect(mockSetActiveTileset).toHaveBeenCalledWith(id);
  });

  it('makes no tileset of an image that the engine refuses', async () => {
    setupStore();
    mockRestoreAsset.mockReturnValueOnce({ success: false, error: 'too large' });
    render(<TilesetPanel />);
    pickImage();
    await vi.waitFor(() => expect(showError).toHaveBeenCalledWith('Couldn\'t import "dungeon.png" as a tileset: too large'));
    expect(mockSetTileset).not.toHaveBeenCalled();
  });

  it('shows Import Tileset button when empty', () => {
    setupStore();
    render(<TilesetPanel />);
    expect(screen.getByText('Import Tileset')).toBeInTheDocument();
  });

  it('renders Tileset heading when tilesets exist', () => {
    setupStore({ tilesets: { 'ts-1': fakeTileset }, activeTilesetId: 'ts-1' });
    render(<TilesetPanel />);
    expect(screen.getByText('Tileset')).toBeInTheDocument();
  });

  it('shows tileset name in select option', () => {
    setupStore({ tilesets: { 'ts-1': fakeTileset }, activeTilesetId: 'ts-1' });
    render(<TilesetPanel />);
    expect(screen.getByRole('option', { name: 'dungeon' })).toBeInTheDocument();
  });

  it('shows "Select tileset..." placeholder option', () => {
    setupStore({ tilesets: { 'ts-1': fakeTileset }, activeTilesetId: null });
    render(<TilesetPanel />);
    expect(screen.getByRole('option', { name: 'Select tileset...' })).toBeInTheDocument();
  });

  it('calls setActiveTileset when select changes', () => {
    setupStore({ tilesets: { 'ts-1': fakeTileset }, activeTilesetId: null });
    render(<TilesetPanel />);
    const select = screen.getByRole('combobox');
    fireEvent.change(select, { target: { value: 'ts-1' } });
    expect(mockSetActiveTileset).toHaveBeenCalledWith('ts-1');
  });

  it('renders Import Tileset title button when tilesets exist', () => {
    setupStore({ tilesets: { 'ts-1': fakeTileset }, activeTilesetId: 'ts-1' });
    render(<TilesetPanel />);
    expect(screen.getByTitle('Import Tileset')).toBeInTheDocument();
  });

  it('renders tile grid cells when active tileset is selected', () => {
    setupStore({ tilesets: { 'ts-1': fakeTileset }, activeTilesetId: 'ts-1' });
    render(<TilesetPanel />);
    // 4x4 grid = 16 tiles, each with title "Tile N"
    expect(screen.getByTitle('Tile 0')).toBeInTheDocument();
    expect(screen.getByTitle('Tile 15')).toBeInTheDocument();
  });

  it('shows the imported image', () => {
    setupStore({ tilesets: { a: fakeTileset }, activeTilesetId: 'a', tilesetImages: { a: 'data:image/png;base64,iVBORw0=' } });
    render(<TilesetPanel />);
    expect(screen.getByTitle('Tile 0').style.backgroundImage).toContain('data:image/png;base64,iVBORw0=');
    expect(screen.queryByText('The image for this tileset is not available. Import it again to see the tiles.')).toBeNull();
  });

  it.each([
    undefined,
    'https://example.com/a.png',
    'data:image/png;base64,AAAA), url(https://example.com/a.png',
    'data:image/png;base64,AAAA"), url("https://example.com/a.png',
    'data:image/svg+xml;base64,AAAA',
    'data:image/png,AAAA',
  ])('requests nothing for %s, and says that there is no image', (image) => {
    setupStore({
      tilesets: { a: { ...fakeTileset, assetId: 'https://example.com/a.png' } },
      activeTilesetId: 'a',
      tilesetImages: image === undefined ? {} : { a: image },
    });
    render(<TilesetPanel />);
    expect(screen.getByTitle('Tile 0').style.backgroundImage).toBe('none');
    expect(screen.getByText(/The image for this tileset is not available.*import it as a new tileset/)).toBeInTheDocument();
  });

  it('takes the image of a tileset again, without making a second one', async () => {
    const id = crypto.randomUUID();
    setupStore({ tilesets: { [id]: { ...fakeTileset, assetId: id } }, activeTilesetId: id });
    render(<TilesetPanel />);
    expect(screen.getByRole('button', { name: 'Import the image again' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Image for dungeon'), {
      target: { files: [new File(['bytes'], 'again.png', { type: 'image/png' })] },
    });
    await vi.waitFor(() => expect(mockSetTilesetImage).toHaveBeenCalledWith(id, 'data:image/png;base64,Ynl0ZXM='));
    expect(mockRestoreAsset).toHaveBeenCalledWith(id, 'texture', 'data:image/png;base64,Ynl0ZXM=');
    expect(mockSetTileset).not.toHaveBeenCalled();
  });

  it('draws a limited number of tiles when a scene file claims a huge grid', () => {
    setupStore({ tilesets: { a: { ...fakeTileset, gridSize: [4_000_000_000, 4_000_000_000] } }, activeTilesetId: 'a' });
    const { container } = render(<TilesetPanel />);
    expect(container.querySelectorAll('[title^="Tile "]')).toHaveLength(10_000);
    expect(screen.getByText(/Showing the first 10,000 of/)).toBeInTheDocument();
  });

  it('does not render tile grid when no active tileset', () => {
    setupStore({ tilesets: { 'ts-1': fakeTileset }, activeTilesetId: null });
    render(<TilesetPanel />);
    expect(screen.queryByTitle('Tile 0')).toBeNull();
  });
});
