/**
 * Render tests for LodInspector component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { LodInspector } from '../LodInspector';
import { useEditorStore, getCommandDispatcher } from '@/stores/editorStore';
import { usePerformanceStore } from '@/stores/performanceStore';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
  getCommandDispatcher: vi.fn(),
}));

vi.mock('@/stores/performanceStore', () => ({
  usePerformanceStore: vi.fn(() => ({})),
}));

const meshEntity = {
  entityId: 'entity-1',
  name: 'Cube',
  components: ['Mesh3d', 'Transform'],
  children: [],
};

describe('LodInspector', () => {
  const mockDispatch = vi.fn();

  function setupStore({
    selectedIds = new Set(['entity-1']),
    sceneGraph = {
      nodes: { 'entity-1': meshEntity } as Record<string, typeof meshEntity>,
      rootIds: ['entity-1'] as string[],
    },
    lodLevels = {} as Record<string, number>,
  } = {}) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useEditorStore).mockImplementation((selector: any) => {
      const state = { selectedIds, sceneGraph };
      return typeof selector === 'function' ? selector(state) : state;
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(usePerformanceStore).mockImplementation((selector: any) => {
      const state = { lodLevels };
      return typeof selector === 'function' ? selector(state) : state;
    });
    vi.mocked(getCommandDispatcher).mockReturnValue(mockDispatch);
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('returns null when no entity selected', () => {
    setupStore({
      selectedIds: new Set(),
      sceneGraph: { nodes: {}, rootIds: [] },
    });
    const { container } = render(<LodInspector />);
    expect(container.firstChild).toBeNull();
  });

  it('returns null for non-mesh entity', () => {
    setupStore({
      sceneGraph: {
        nodes: {
          'entity-1': {
            entityId: 'entity-1',
            name: 'Light',
            components: ['PointLight'],
            children: [],
          },
        },
        rootIds: ['entity-1'],
      },
    });
    const { container } = render(<LodInspector />);
    expect(container.firstChild).toBeNull();
  });

  it('renders LOD heading for mesh entity', () => {
    setupStore();
    render(<LodInspector />);
    expect(screen.getByText('LOD (Level of Detail)')).toBeInTheDocument();
  });

  it('renders Auto-generate LODs checkbox', () => {
    setupStore();
    render(<LodInspector />);
    expect(screen.getByText('Auto-generate LODs')).toBeInTheDocument();
  });

  it('renders LOD distance labels', () => {
    setupStore();
    render(<LodInspector />);
    expect(screen.getByText('LOD1 Distance')).toBeInTheDocument();
    expect(screen.getByText('LOD2 Distance')).toBeInTheDocument();
    expect(screen.getByText('LOD3 Distance')).toBeInTheDocument();
  });

  it('renders LOD quality labels', () => {
    setupStore();
    render(<LodInspector />);
    expect(screen.getByText(/LOD1 Quality/)).toBeInTheDocument();
    expect(screen.getByText(/LOD2 Quality/)).toBeInTheDocument();
    expect(screen.getByText(/LOD3 Quality/)).toBeInTheDocument();
  });

  it('renders Simplification Algorithm select', () => {
    setupStore();
    render(<LodInspector />);
    expect(screen.getByText('Simplification Algorithm')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /QEM/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Fast/ })).toBeInTheDocument();
  });

  it('renders Generate LOD Meshes button', () => {
    setupStore();
    render(<LodInspector />);
    expect(screen.getByText('Generate LOD Meshes')).toBeInTheDocument();
  });

  it('shows Current LOD level', () => {
    setupStore({ lodLevels: { 'entity-1': 0 } });
    render(<LodInspector />);
    expect(screen.getByText(/Current LOD: Level 0/)).toBeInTheDocument();
    expect(screen.getByText(/Full/)).toBeInTheDocument();
  });

  it('dispatches set_lod and generate_lods when Generate clicked', () => {
    setupStore();
    render(<LodInspector />);
    fireEvent.click(screen.getByText('Generate LOD Meshes'));
    expect(mockDispatch).toHaveBeenCalledWith('set_lod', expect.objectContaining({ entityId: 'entity-1' }));
    expect(mockDispatch).toHaveBeenCalledWith('generate_lods', { entityId: 'entity-1' });
  });

  it('shows status message after generating LODs', () => {
    setupStore();
    render(<LodInspector />);
    fireEvent.click(screen.getByText('Generate LOD Meshes'));
    expect(screen.getByText(/LOD meshes generated/)).toBeInTheDocument();
  });

  it('shows and sends the settings of the selected object, not those of the one before', async () => {
    const saved: Record<string, unknown> = {
      'entity-1': { lod_distances: [30, 80, 160], auto_generate: true, lod_ratios: [0.8, 0.4, 0.2], current_lod: 0 },
      'entity-2': null,
    };
    mockDispatch.mockImplementation((command: string, payload: { entityId: string }) => {
      if (command === 'get_object_state') offerEngineAnswer('OBJECT_STATE', { ...payload, found: true, lod: saved[payload.entityId] });
      return { success: true };
    });
    const nodes = { 'entity-1': meshEntity, 'entity-2': { ...meshEntity, entityId: 'entity-2' } };
    setupStore({ sceneGraph: { nodes, rootIds: Object.keys(nodes) } });
    const { rerender } = render(<LodInspector />);

    expect(await screen.findByText('30m')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByText('Generate LOD Meshes'));
    expect(mockDispatch).toHaveBeenCalledWith('set_lod', {
      entityId: 'entity-1', lodDistances: [30, 80, 160], autoGenerate: true, lodRatios: [0.8, 0.4, 0.2],
    });

    setupStore({ selectedIds: new Set(['entity-2']), sceneGraph: { nodes, rootIds: Object.keys(nodes) } });
    rerender(<LodInspector />);
    expect(await screen.findByText('20m')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.queryByText(/LOD meshes generated/)).toBeNull();
    mockDispatch.mockReset();
  });

  it('dispatches set_simplification_backend when algorithm changed', () => {
    setupStore();
    render(<LodInspector />);
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'fast' } });
    expect(mockDispatch).toHaveBeenCalledWith('set_simplification_backend', { backend: 'fast' });
  });
});
