/**
 * Render tests for GenerateModelDialog component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { GenerateModelDialog } from '../GenerateModelDialog';
import { useUserStore } from '@/stores/userStore';
import { useGenerationStore } from '@/stores/generationStore';

vi.mock('@/stores/userStore', () => ({
  useUserStore: vi.fn(() => ({})),
}));

vi.mock('lucide-react', () => ({
  X: (props: Record<string, unknown>) => <span data-testid="x-icon" {...props} />,
  Sparkles: (props: Record<string, unknown>) => <span data-testid="sparkles-icon" {...props} />,
}));

// Capability gate (#9117): report "available" so these tests exercise the
// submit path; the gate itself is covered by useGenerationGate.test.tsx.
import { useGenerationGate } from '@/hooks/useGenerationGate';
vi.mock('@/hooks/useGenerationGate', () => ({
  useGenerationGate: vi.fn(() => ({ blocked: false, reason: undefined, loading: false, unprovisionable: false, byokConfigurable: false })),
}));

describe('GenerateModelDialog capability gate (#9117)', () => {
  afterEach(() => {
    cleanup();
    vi.mocked(useGenerationGate).mockReturnValue({ blocked: false, reason: undefined, loading: false, unprovisionable: false, byokConfigurable: false });
  });

  it('asks the gate for model-generation', () => {
    render(<GenerateModelDialog isOpen={true} onClose={vi.fn()} />);
    expect(useGenerationGate).toHaveBeenCalledWith('model-generation');
  });

  it('shows the notice, disables inputs and Generate, and links them by aria-describedby when blocked', () => {
    vi.mocked(useGenerationGate).mockReturnValue({ blocked: true, reason: 'Not available yet.', loading: false, unprovisionable: false, byokConfigurable: false });
    render(<GenerateModelDialog isOpen={true} onClose={vi.fn()} />);
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('Not available yet.');
    expect(notice).toHaveAttribute('id', 'generate-model-unavailable');
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-describedby', 'generate-model-unavailable');
    const btn = screen.getByText('Generate').closest('button');
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-describedby', 'generate-model-unavailable');
    expect(screen.getByPlaceholderText(/treasure chest/i)).toBeDisabled();
  });
});

describe('GenerateModelDialog', () => {
  const mockOnClose = vi.fn();

  function setupStore(balance = 1000) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useUserStore).mockImplementation((selector: any) => {
      const state = {
        tokenBalance: balance !== null ? { total: balance, monthlyRemaining: balance, addon: 0 } : null,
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

  it('returns null when isOpen is false', () => {
    const { container } = render(<GenerateModelDialog isOpen={false} onClose={mockOnClose} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders Generate 3D Model heading', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Generate 3D Model')).toBeInTheDocument();
  });

  it('renders Prompt textarea', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByPlaceholderText(/medieval wooden treasure chest/)).toBeInTheDocument();
  });

  it('renders Art Style select', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Realistic')).toBeInTheDocument();
    expect(screen.getByText('Cartoon')).toBeInTheDocument();
    expect(screen.getByText('Low Poly')).toBeInTheDocument();
  });

  it('renders Quality options', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Standard, about 30K triangles (100 tokens)')).toBeInTheDocument();
    expect(screen.getByText('High, about 50K triangles (200 tokens)')).toBeInTheDocument();
  });

  // The number of triangles comes with the quality. A second choice for it was sent and never read.
  it('offers no choice that the route does not read', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getAllByRole('combobox').map((select) => select.id.replace(/^.*?-/, ''))).toEqual(['art-style', 'quality']);
  });

  it('renders token cost display', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Token cost:')).toBeInTheDocument();
    expect(screen.getByText('100')).toBeInTheDocument();
  });

  it('renders token balance display', () => {
    setupStore(5000);
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('5000')).toBeInTheDocument();
  });

  it('renders Generate button disabled when prompt is empty', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    const generateBtn = screen.getByText('Generate');
    expect(generateBtn).toBeInTheDocument();
    // Button should be disabled when no prompt
    expect((generateBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('enables Generate button when valid prompt entered', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    const textarea = screen.getByPlaceholderText(/medieval wooden treasure chest/);
    fireEvent.change(textarea, { target: { value: 'A magical sword with glowing runes' } });
    const generateBtn = screen.getByText('Generate');
    expect((generateBtn as HTMLButtonElement).disabled).toBe(false);
  });

  it('renders Cancel button', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('Cancel')).toBeInTheDocument();
  });

  it('calls onClose when Cancel clicked', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    fireEvent.click(screen.getByText('Cancel'));
    expect(mockOnClose).toHaveBeenCalled();
  });

  it('calls onClose when X clicked', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    fireEvent.click(screen.getByTestId('x-icon'));
    expect(mockOnClose).toHaveBeenCalled();
  });

  it('disables Generate when balance is insufficient', () => {
    setupStore(50); // less than 100 token cost
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    const textarea = screen.getByPlaceholderText(/medieval wooden treasure chest/);
    fireEvent.change(textarea, { target: { value: 'A magical sword' } });
    const generateBtn = screen.getByText('Generate');
    expect((generateBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows prompt character count', () => {
    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    expect(screen.getByText('0/500')).toBeInTheDocument();
  });

  it('follows the job, so that the paid model reaches the scene', async () => {
    useGenerationStore.setState({ jobs: {} });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      Response.json(url === '/api/generate/model'
        ? { jobId: 'meshy-1', provider: 'meshy', status: 'pending', usageId: 'use-1' }
        : { job: { id: 'db-1' } }));

    render(<GenerateModelDialog isOpen={true} onClose={mockOnClose} />);
    fireEvent.change(screen.getByPlaceholderText(/medieval wooden treasure chest/), { target: { value: 'Two moons over a wide sea' } });
    fireEvent.click(screen.getByText('Generate'));
    await vi.waitFor(() => expect(mockOnClose).toHaveBeenCalled());

    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toEqual({
      prompt: 'Two moons over a wide sea', mode: 'text-to-3d', quality: 'standard', artStyle: 'realistic',
    });
    expect(Object.values(useGenerationStore.getState().jobs)).toEqual([expect.objectContaining({
      jobId: 'meshy-1',
      type: 'model',
      status: 'pending',
      usageId: 'use-1',
      autoPlace: true,
    })]);
    fetchSpy.mockRestore();
  });
});
