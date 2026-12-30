import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { DashboardLayout } from '../DashboardLayout';
import { emptySceneFile } from '@/lib/scenes/sceneValidation';
import { _forgetProjectStartsInMemory, readProjectStart, type ProjectStart } from '@/lib/onboarding/projectStart';

const IDEA: ProjectStart = { kind: 'description', text: 'a space platformer with lasers', projectType: '2d' };

vi.mock('lucide-react', () => ({
  Settings: (props: Record<string, unknown>) => <span data-testid="settings-icon" {...props} />,
  BarChart3: (props: Record<string, unknown>) => <span data-testid="analytics-icon" {...props} />,
  Plus: (props: Record<string, unknown>) => <span data-testid="plus-icon" {...props} />,
  X: (props: Record<string, unknown>) => <span data-testid="x-icon" {...props} />,
  MoreVertical: (props: Record<string, unknown>) => <span data-testid="more-icon" {...props} />,
  FolderOpen: (props: Record<string, unknown>) => <span data-testid="folder-icon" {...props} />,
  Edit: (props: Record<string, unknown>) => <span data-testid="edit-icon" {...props} />,
  Trash2: (props: Record<string, unknown>) => <span data-testid="trash-icon" {...props} />,
}));

vi.mock('../ProjectCard', () => ({
  ProjectCard: ({ project }: { project: { name: string } }) => (
    <div data-testid="project-card">{project.name}</div>
  ),
}));

vi.mock('../NewProjectDialog', () => ({
  NewProjectDialog: ({ isOpen, initialKind, onCreate }: {
    isOpen: boolean; initialKind: string; onCreate: (name: string, start: ProjectStart) => Promise<string | null>;
  }) =>
    isOpen ? (
      <div data-testid="new-project-dialog" data-kind={initialKind}>
        <button type="button" onClick={() => { void onCreate('Star Run', { kind: 'empty', projectType: '2d' }); }}>mock-create</button>
        <button type="button" onClick={() => { void onCreate('Star Run', IDEA); }}>mock-describe</button>
        <button type="button" onClick={() => { void onCreate('Star Run', { kind: 'template', templateId: 'platformer' }); }}>mock-template</button>
      </div>
    ) : null,
}));

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ push: mockPush })),
}));

vi.mock('@clerk/nextjs', () => ({
  UserButton: () => <div data-testid="user-button" />,
}));

// Mock fetch for projects endpoint
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

describe('DashboardLayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([]),
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders without crashing', () => {
    render(<DashboardLayout />);
    expect(screen.getByText('SpawnForge')).toBeDefined();
    expect(screen.getByText('My Projects')).toBeDefined();
  });

  it('links to creator analytics from the header (#8352)', () => {
    render(<DashboardLayout />);
    const analytics = screen.getByRole('button', { name: 'Analytics' });
    // Rendered by the @spawnforge/ui Button (ghost, sm): the sm size carries the
    // 44px mobile touch target, which a hand-rolled header button lacked.
    expect(analytics.className).toContain('min-h-[44px]');
    expect(analytics.className).toContain('bg-transparent');
    fireEvent.click(analytics);
    expect(mockPush).toHaveBeenCalledWith('/dashboard/analytics');
  });

  it('shows loading state initially', () => {
    mockFetch.mockReturnValue(new Promise(() => {})); // Never resolves
    render(<DashboardLayout />);
    expect(screen.getByText('Loading projects...')).toBeDefined();
  });

  it('shows empty state when no projects loaded', async () => {
    render(<DashboardLayout />);
    const emptyText = await screen.findByText('No projects yet. Create your first game!');
    expect(emptyText).toBeDefined();
  });

  it('opens new project dialog when clicking the header New Project button', async () => {
    render(<DashboardLayout />);
    // Wait for loading to finish
    await screen.findByText('No projects yet. Create your first game!');

    // There are two buttons with "New Project" text / "Create Project" text.
    // Click the one in the header area
    const newProjectBtn = screen.getByRole('button', { name: /New Project/i });
    fireEvent.click(newProjectBtn);
    expect(screen.getByTestId('new-project-dialog')).toBeDefined();
  });

  /**
   * #10374: a new project's scene states its dimension. The engine survives a
   * client-side hop between projects, so a scene with no
   * `metadata.projectType` inherits whatever the tab was in last. It is also
   * the engine's own empty scene, which carries the `metadata` the engine's
   * scene parser requires: the hand-written shape sent before had none.
   */
  it('creates a project whose scene is the engine empty scene stating the type that was chosen', async () => {
    render(<DashboardLayout />);
    await screen.findByText('No projects yet. Create your first game!');
    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? { ok: true, json: () => Promise.resolve({ id: 'new-id' }) }
        : { ok: true, json: () => Promise.resolve([]) });

    fireEvent.click(screen.getByRole('button', { name: /New Project/i }));
    fireEvent.click(screen.getByRole('button', { name: 'mock-create' }));

    await vi.waitFor(() => expect(mockPush).toHaveBeenCalledWith('/editor/new-id'));
    const post = mockFetch.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
    expect(post?.[0]).toBe('/api/projects');
    const body = JSON.parse(String((post?.[1] as RequestInit).body)) as { name: string; sceneData: unknown };
    expect(body).toEqual({ name: 'Star Run', sceneData: emptySceneFile('Star Run', '2d') });
    expect((body.sceneData as { metadata: { projectType: string } }).metadata.projectType).toBe('2d');
  });

  describe('hands the choice to the editor (#10149)', () => {
    beforeEach(() => {
      sessionStorage.clear();
      _forgetProjectStartsInMemory();
    });
    afterEach(() => { vi.restoreAllMocks(); });

    async function create(button: string) {
      mockFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
        init?.method === 'POST'
          ? { ok: true, json: () => Promise.resolve({ id: 'new-id' }) }
          : { ok: true, json: () => Promise.resolve([]) });
      render(<DashboardLayout />);
      fireEvent.click(await screen.findByTestId('empty-state-ai-cta'));
      fireEvent.click(screen.getByRole('button', { name: button }));
      await vi.waitFor(() => expect(mockPush).toHaveBeenCalled());
    }

    it('keeps a description out of the address, and creates the project with the look that was chosen', async () => {
      await create('mock-describe');
      expect(mockPush).toHaveBeenCalledExactlyOnceWith('/editor/new-id');
      _forgetProjectStartsInMemory();
      expect(readProjectStart('new-id')).toEqual({ start: IDEA, tries: 0 });
      const post = mockFetch.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
      expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({ name: 'Star Run', sceneData: emptySceneFile('Star Run', '2d') });
    });

    it('creates the project all the same when the browser blocks storage', async () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
      await create('mock-describe');
      expect(mockPush).toHaveBeenCalledExactlyOnceWith('/editor/new-id');
      expect(readProjectStart('new-id')?.start).toEqual(IDEA);
    });

    it('creates the same empty project for a template, and leaves its id (#10150)', async () => {
      await create('mock-template');
      expect(mockPush).toHaveBeenCalledExactlyOnceWith('/editor/new-id');
      expect(readProjectStart('new-id')?.start).toEqual({ kind: 'template', templateId: 'platformer' });
      const post = mockFetch.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
      expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({ name: 'Star Run', sceneData: emptySceneFile('Star Run', '3d') });
    });

    it('leaves nothing for an empty project', async () => {
      await create('mock-create');
      expect(readProjectStart('new-id')).toBeNull();
    });

    it('opens on the way that the button names', async () => {
      mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });
      render(<DashboardLayout />);
      fireEvent.click(await screen.findByRole('button', { name: 'Describe your game' }));
      expect(screen.getByTestId('new-project-dialog').dataset.kind).toBe('description');
      cleanup();
      render(<DashboardLayout />);
      fireEvent.click(await screen.findByRole('button', { name: 'Other ways to start' }));
      expect(screen.getByTestId('new-project-dialog').dataset.kind).toBe('template');
    });
  });
});
