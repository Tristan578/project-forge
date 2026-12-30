/**
 * Render tests for PanelsMenu component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { PanelsMenu } from '../PanelsMenu';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { usePerformanceStore } from '@/stores/performanceStore';

vi.mock('@/stores/workspaceStore', () => ({
  useWorkspaceStore: vi.fn(() => ({})),
}));

vi.mock('@/lib/workspace/panelRegistry', () => ({
  PANEL_DEFINITIONS: {
    scene: { id: 'scene', title: 'Scene Hierarchy' },
    inspector: { id: 'inspector', title: 'Inspector' },
    assets: { id: 'assets', title: 'Asset Browser' },
    'game-brief': { id: 'game-brief', title: 'Game Brief' },
    'gdd-generator': { id: 'gdd-generator', title: 'Game Brief' },
  },
}));

vi.mock('lucide-react', () => ({
  PanelTopOpen: (props: Record<string, unknown>) => <span data-testid="panel-top-open-icon" {...props} />,
  Check: (props: Record<string, unknown>) => <span data-testid="check-icon" {...props} />,
}));

describe('PanelsMenu', () => {
  const mockOpenPanel = vi.fn();

  function setupStore({
    openPanels = [] as string[],
  } = {}) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useWorkspaceStore).mockImplementation((selector: any) => {
      const state = {
        openPanel: mockOpenPanel,
        api: {
          panels: openPanels.map((id) => ({ id })),
        },
      };
      return typeof selector === 'function' ? selector(state) : state;
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setupStore();
  });

  afterEach(() => {
    cleanup();
  });

  // 'gdd-generator' is the same panel, kept for saved layouts (#10181).
  it('lists the Game Brief once', () => {
    render(<PanelsMenu />);
    fireEvent.click(screen.getByText('Panels'));
    expect(screen.getAllByText('Game Brief')).toHaveLength(1);
  });

  it('renders Panels button', () => {
    render(<PanelsMenu />);
    expect(screen.getByText('Panels')).toBeInTheDocument();
  });

  it('does not show dropdown initially', () => {
    render(<PanelsMenu />);
    expect(screen.queryByText('Toggle Panels')).toBeNull();
  });

  it('shows dropdown when Panels button clicked', () => {
    render(<PanelsMenu />);
    fireEvent.click(screen.getByTitle('Show/hide panels'));
    expect(screen.getByText('Toggle Panels')).toBeInTheDocument();
  });

  it('shows panel names in dropdown', () => {
    render(<PanelsMenu />);
    fireEvent.click(screen.getByTitle('Show/hide panels'));
    expect(screen.getByText('Scene Hierarchy')).toBeInTheDocument();
    expect(screen.getByText('Inspector')).toBeInTheDocument();
    expect(screen.getByText('Asset Browser')).toBeInTheDocument();
  });

  it('calls openPanel when a panel button clicked', () => {
    render(<PanelsMenu />);
    fireEvent.click(screen.getByTitle('Show/hide panels'));
    fireEvent.click(screen.getByText('Scene Hierarchy'));
    expect(mockOpenPanel).toHaveBeenCalledWith('scene');
  });

  it('shows "open" text for panels that are open', () => {
    setupStore({ openPanels: ['scene'] });
    render(<PanelsMenu />);
    fireEvent.click(screen.getByTitle('Show/hide panels'));
    expect(screen.getByText('open')).toBeInTheDocument();
  });

  it('shows and hides the Performance box, which is closed at first (#10667)', () => {
    render(<PanelsMenu />);
    expect(usePerformanceStore.getState().isProfilerVisible).toBe(false);
    fireEvent.click(screen.getByText('Panels'));
    fireEvent.click(screen.getByRole('button', { name: 'Performance' }));
    expect(usePerformanceStore.getState().isProfilerVisible).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Performance' }));
    expect(usePerformanceStore.getState().isProfilerVisible).toBe(false);
  });

  it('renders button with title "Show/hide panels"', () => {
    render(<PanelsMenu />);
    expect(screen.getByTitle('Show/hide panels')).toBeInTheDocument();
  });
});
