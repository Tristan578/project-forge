/**
 * Render tests for TilemapInspector component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { TilemapInspector } from '../TilemapInspector';
import { useEditorStore } from '@/stores/editorStore';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('lucide-react', () => ({
  Plus: (props: Record<string, unknown>) => <span data-testid="plus-icon" {...props} />,
  Trash2: (props: Record<string, unknown>) => <span data-testid="trash-icon" {...props} />,
  Eye: (props: Record<string, unknown>) => <span data-testid="eye-icon" {...props} />,
  EyeOff: (props: Record<string, unknown>) => <span data-testid="eye-off-icon" {...props} />,
  Shield: (props: Record<string, unknown>) => <span data-testid="shield-icon" {...props} />,
}));

const mockConfirm = vi.fn().mockResolvedValue(true);
vi.mock('@/hooks/useConfirmDialog', () => ({
  useConfirmDialog: () => ({
    confirm: mockConfirm,
    ConfirmDialogPortal: () => null,
  }),
}));

const baseTilemapData = {
  tilesetAssetId: '',
  mapSize: [20, 15] as [number, number],
  tileSize: [32, 32] as [number, number],
  layers: [
    { name: 'Layer 1', tiles: Array(20 * 15).fill(null), visible: true, opacity: 1, isCollision: false },
  ],
  origin: 'TopLeft' as const,
};

describe('TilemapInspector', () => {
  const mockSetTilemapData = vi.fn();
  const mockRemoveTilemapData = vi.fn();
  const mockSetTileCollisionShape = vi.fn(() => 'queued');

  function setupStore({
    primaryId = 'entity-1' as string | null,
    tilemapData = null as typeof baseTilemapData | null,
    tilesets = {} as Record<string, { name: string }>,
    projectType = '2d' as '2d' | '3d',
  } = {}) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useEditorStore).mockImplementation((selector: any) => {
      const tilemaps: Record<string, typeof baseTilemapData> = {};
      if (primaryId && tilemapData) tilemaps[primaryId] = tilemapData;
      const state = {
        primaryId,
        tilemaps,
        tilesets,
        projectType,
        setTilemapData: mockSetTilemapData,
        removeTilemapData: mockRemoveTilemapData,
        setTileCollisionShape: mockSetTileCollisionShape,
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

  it('returns null when projectType is 3d', () => {
    setupStore({ projectType: '3d' });
    const { container } = render(<TilemapInspector />);
    expect(container.firstChild).toBeNull();
  });

  it('renders Tilemap heading in 2D project', () => {
    setupStore();
    render(<TilemapInspector />);
    expect(screen.getByText('Tilemap')).toBeInTheDocument();
  });

  it('shows Add Tilemap button when no tilemap data', () => {
    setupStore();
    render(<TilemapInspector />);
    expect(screen.getByText('Add Tilemap')).toBeInTheDocument();
  });

  it('calls setTilemapData with defaults when Add Tilemap clicked', () => {
    setupStore();
    render(<TilemapInspector />);
    fireEvent.click(screen.getByText('Add Tilemap'));
    expect(mockSetTilemapData).toHaveBeenCalledWith(
      'entity-1',
      expect.objectContaining({ mapSize: [20, 15], tileSize: [32, 32] })
    );
  });

  it('shows tilemap controls when data exists', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    expect(screen.getByText('Tileset')).toBeInTheDocument();
  });

  it('renders Map Size label', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    expect(screen.getByText('Map Size (tiles)')).toBeInTheDocument();
  });

  it('resizes the map when the field is left, with every tile and shape in its cell', () => {
    const layer = { name: 'Ground', visible: true, opacity: 1, isCollision: true, tiles: [1, 2, 3, 4], collisionShapes: ['none', 'none', 'full', 'none'] };
    setupStore({ tilemapData: { ...baseTilemapData, mapSize: [2, 2], layers: [layer] } });
    render(<TilemapInspector />);
    const width = screen.getByRole('spinbutton', { name: 'Map width' });
    fireEvent.change(width, { target: { value: '3' } });
    expect(mockSetTilemapData).not.toHaveBeenCalled();
    fireEvent.blur(width);
    expect(mockSetTilemapData).toHaveBeenCalledExactlyOnceWith('entity-1', expect.objectContaining({
      mapSize: [3, 2],
      layers: [{ ...layer, tiles: [1, 2, null, 3, 4, null], collisionShapes: ['none', 'none', 'none', 'full', 'none', 'none'] }],
    }));
  });

  it.each(['', '0', '1.5', '1001'])('puts the size back when it is left as %j', (value) => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    const height = screen.getByRole('spinbutton', { name: 'Map height' }) as HTMLInputElement;
    fireEvent.change(height, { target: { value } });
    fireEvent.blur(height);
    expect(mockSetTilemapData).not.toHaveBeenCalled();
    expect(height.value).toBe(String(baseTilemapData.mapSize[1]));
  });

  it('renders tileset select with None option', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    expect(within(screen.getByRole('combobox', { name: 'Tileset' })).getByRole('option', { name: 'None' })).toBeInTheDocument();
  });

  it('shows available tilesets in select', () => {
    setupStore({
      tilemapData: baseTilemapData,
      tilesets: { 'ts-1': { name: 'Dungeon Tiles' } },
    });
    render(<TilemapInspector />);
    expect(screen.getByText('Dungeon Tiles')).toBeInTheDocument();
  });

  it('shows tile size as read-only', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    expect(screen.getByText('Tile Size (px)')).toBeInTheDocument();
    expect(screen.getByText('32 × 32')).toBeInTheDocument();
  });

  it('shows Layer 1 name input in layers list', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    // Layer name is rendered as an input value
    const inputs = screen.getAllByRole('textbox');
    const layerInput = inputs.find((inp) => (inp as HTMLInputElement).value === 'Layer 1');
    expect(layerInput).toBeInTheDocument();
  });

  it('renders Add Layer button with title', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    expect(screen.getByTitle('Add Layer')).toBeInTheDocument();
  });

  it('calls setTilemapData with new layer when Add Layer clicked', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    fireEvent.click(screen.getByTitle('Add Layer'));
    expect(mockSetTilemapData).toHaveBeenCalledWith(
      'entity-1',
      expect.objectContaining({
        layers: expect.arrayContaining([
          expect.objectContaining({ name: 'Layer 2' }),
        ]),
      })
    );
  });

  it('shows Remove Tilemap button', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    expect(screen.getByText('Remove Tilemap')).toBeInTheDocument();
  });

  it('calls removeTilemapData when Remove Tilemap confirmed', async () => {
    mockConfirm.mockResolvedValue(true);
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    fireEvent.click(screen.getByText('Remove Tilemap'));
    await vi.waitFor(() => {
      expect(mockRemoveTilemapData).toHaveBeenCalledWith('entity-1');
    });
  });

  // OP-04: per-tile collision shape picker
  it('renders the collision shape picker with every shape option', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    expect(screen.getByText('Tile Collision Shape')).toBeInTheDocument();
    const shapeSelect = screen.getByRole('combobox', { name: 'Collision shape' });
    const values = Array.from(shapeSelect.querySelectorAll('option')).map((o) => (o as HTMLOptionElement).value);
    expect(values).toEqual(['none', 'full', 'halfTop', 'halfBottom', 'slopeLeft', 'slopeRight']);
  });

  it('dispatches setTileCollisionShape with the chosen cell and shape on Apply', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);

    fireEvent.change(screen.getByLabelText('X'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Y'), { target: { value: '5' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Collision shape' }), {
      target: { value: 'halfTop' },
    });
    fireEvent.click(screen.getByText('Apply Collision Shape'));

    expect(mockSetTileCollisionShape).toHaveBeenCalledWith('entity-1', 0, 3, 5, 'halfTop');
  });

  it('offers no invalid shape option in the picker (only the known vocabulary)', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    const shapeSelect = screen.getByRole('combobox', { name: 'Collision shape' }) as HTMLSelectElement;
    const values = Array.from(shapeSelect.querySelectorAll('option')).map((o) => (o as HTMLOptionElement).value);
    expect(values).not.toContain('wedge');
    expect(values).not.toContain('');
  });

  it('explains the authoring-only scope beside the shape controls', () => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    expect(screen.getByText(/stored shapes do not affect play physics yet/)).toBeInTheDocument();
    expect(screen.getByText('Authored shape: None')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply Collision Shape' }))
      .toHaveAccessibleDescription(/do not affect play physics/);
  });

  it.each([
    ['X', ''], ['Y', ''], ['X', '-1'], ['X', '1.5'], ['X', '999'],
  ])('disables applying an invalid %s coordinate %j', (coordinate, value) => {
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);
    fireEvent.change(screen.getByLabelText(coordinate), { target: { value } });
    const button = screen.getByRole('button', { name: 'Apply Collision Shape' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(mockSetTileCollisionShape).not.toHaveBeenCalled();
  });

  it('shows queued feedback while the authored value waits for an engine update', () => {
    setupStore({ tilemapData: baseTilemapData });
    const { rerender } = render(<TilemapInspector />);
    fireEvent.click(screen.getByRole('button', { name: 'Apply Collision Shape' }));

    expect(screen.getByRole('status')).toHaveTextContent('The authored value updates when the engine confirms it.');
    expect(screen.getByText('Authored shape: None')).toBeInTheDocument();

    const confirmedTilemap = {
      ...baseTilemapData,
      layers: baseTilemapData.layers.map((layer) => ({
        ...layer,
        collisionShapes: ['full' as const],
      })),
    };
    setupStore({ tilemapData: confirmedTilemap });
    rerender(<TilemapInspector />);

    expect(screen.getByText('Authored shape: Full cell')).toBeInTheDocument();
    expect(mockSetTileCollisionShape).toHaveBeenCalledTimes(1);
  });

  it('shows an engine rejection and keeps the confirmed stored value', () => {
    mockSetTileCollisionShape.mockImplementationOnce(() => { throw new Error('The engine is not ready. Try again.'); });
    setupStore({ tilemapData: baseTilemapData });
    render(<TilemapInspector />);

    fireEvent.click(screen.getByRole('button', { name: 'Apply Collision Shape' }));

    expect(screen.getByRole('alert')).toHaveTextContent('The engine is not ready');
    expect(screen.getByText('Authored shape: None')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
