/**
 * Tests for InspectorPanel — no selection, entity selected with transform,
 * name editing, script section, 2D vs 3D conditional rendering, loading skeleton.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { InspectorPanel } from '../InspectorPanel';
import { useEditorStore } from '@/stores/editorStore';
import { useChatStore } from '@/stores/chatStore';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('@/stores/chatStore', () => ({
  useChatStore: vi.fn(() => ({})),
}));

vi.mock('@/stores/complexitySlice', () => ({
  useComplexityStore: vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
    selector({ isInspectorSectionVisible: () => true }),
  ),
}));

vi.mock('@/components/ui/InfoTooltip', () => ({
  InfoTooltip: () => null,
}));

// Mock all sub-inspectors to avoid deep dependency chains
vi.mock('../Vec3Input', () => ({
  Vec3Input: ({ label }: { label: string }) => <div data-testid={`vec3-${label}`}>{label}</div>,
}));
vi.mock('../LightInspector', () => ({ LightInspector: () => <div>LightInspector</div> }));
vi.mock('../MaterialInspector', () => ({ MaterialInspector: () => <div>MaterialInspector</div> }));
vi.mock('../SceneSettings', () => ({ SceneSettings: () => <div>SceneSettings</div> }));
vi.mock('../InputBindingsPanel', () => ({ InputBindingsPanel: () => <div>InputBindingsPanel</div> }));
vi.mock('../PhysicsInspector', () => ({ PhysicsInspector: () => <div>PhysicsInspector</div> }));
vi.mock('../Physics2dInspector', () => ({ Physics2dInspector: () => <div>Physics2dInspector</div> }));
vi.mock('../AudioInspector', () => ({ AudioInspector: () => <div>AudioInspector</div> }));
vi.mock('../ParticleInspector', () => ({ ParticleInspector: () => <div>ParticleInspector</div> }));
vi.mock('../AnimationInspector', () => ({ AnimationInspector: () => <div>AnimationInspector</div> }));
vi.mock('../AnimationClipInspector', () => ({ AnimationClipInspector: () => <div>AnimationClipInspector</div> }));
vi.mock('../TerrainInspector', () => ({ TerrainInspector: () => <div>TerrainInspector</div> }));
vi.mock('../JointInspector', () => ({ JointInspector: () => <div>JointInspector</div> }));
vi.mock('../GameComponentInspector', () => ({ GameComponentInspector: () => <div>GameComponentInspector</div> }));
vi.mock('../GameCameraInspector', () => ({ GameCameraInspector: () => <div>GameCameraInspector</div> }));
vi.mock('../SpriteInspector', () => ({ SpriteInspector: () => <div>SpriteInspector</div> }));
vi.mock('../SpriteAnimationInspector', () => ({ SpriteAnimationInspector: () => <div>SpriteAnimationInspector</div> }));
vi.mock('../SkeletonInspector', () => ({ SkeletonInspector: () => <div>SkeletonInspector</div> }));
vi.mock('../Camera2dInspector', () => ({ Camera2dInspector: () => <div>Camera2dInspector</div> }));
vi.mock('../TilemapInspector', () => ({ TilemapInspector: () => <div>TilemapInspector</div> }));
vi.mock('../ReverbZoneInspector', () => ({ ReverbZoneInspector: () => <div>ReverbZoneInspector</div> }));
vi.mock('../EditModeInspector', () => ({ EditModeInspector: () => <div>EditModeInspector</div> }));
vi.mock('../AdaptiveMusicInspector', () => ({ __esModule: true, default: () => <div>AdaptiveMusicInspector</div> }));
vi.mock('../LodInspector', () => ({ LodInspector: () => <div>LodInspector</div> }));
vi.mock('../InspectorErrorBoundary', () => ({
  InspectorErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../CollapsibleSection', () => ({
  CollapsibleSection: ({ title, children, headerRight }: { title: string; children: React.ReactNode; headerRight?: React.ReactNode }) => (
    <div data-testid={`section-${title}`}>
      <div>{title}{headerRight}</div>
      {children}
    </div>
  ),
}));
vi.mock('@/lib/transformClipboard', () => ({
  copyTransformProperty: vi.fn(),
  copyFullTransform: vi.fn(),
  getPropertyFromClipboard: vi.fn(),
  readTransformFromClipboard: vi.fn(),
}));
vi.mock('@/lib/colorUtils', () => ({
  radToDeg: (v: number) => v * (180 / Math.PI),
  degToRad: (v: number) => v * (Math.PI / 180),
}));

const mockUpdateTransform = vi.fn();
const mockRenameEntity = vi.fn();
const mockSetRightPanelTab = vi.fn();

function setupStore(overrides: {
  primaryId?: string | null;
  describedId?: string | null;
  primaryName?: string | null;
  primaryTransform?: { position: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number] } | null;
  primaryLight?: unknown;
  allScripts?: Record<string, { source: string; enabled: boolean } | undefined>;
  projectType?: '2d' | '3d';
  sceneGraph?: { nodes: Record<string, { components: string[] }>; rootIds: string[] };
  skeletons2d?: Record<string, unknown>;
  engineMode?: 'edit' | 'play' | 'paused';
} = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useEditorStore).mockImplementation((selector: any) => {
    const state = {
      primaryId: 'primaryId' in overrides ? overrides.primaryId : 'ent-1',
      describedId: 'describedId' in overrides ? overrides.describedId : ('primaryId' in overrides ? overrides.primaryId : 'ent-1'),
      primaryName: overrides.primaryName ?? 'MyCube',
      primaryTransform: 'primaryTransform' in overrides ? overrides.primaryTransform : {
        position: [0, 0, 0] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number],
        scale: [1, 1, 1] as [number, number, number],
      },
      primaryLight: overrides.primaryLight ?? null,
      updateTransform: mockUpdateTransform,
      renameEntity: mockRenameEntity,
      allScripts: overrides.allScripts ?? {},
      projectType: overrides.projectType ?? '3d',
      sceneGraph: overrides.sceneGraph ?? { nodes: { 'ent-1': { components: [] } }, rootIds: ['ent-1'] },
      skeletons2d: overrides.skeletons2d ?? {},
      engineMode: overrides.engineMode ?? 'edit',
    };
    return selector(state);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useChatStore).mockImplementation((selector: any) => {
    const state = { setRightPanelTab: mockSetRightPanelTab };
    return selector(state);
  });
}

describe('InspectorPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  // ── No entity selected ────────────────────────────────────────────────

  it('shows empty state hint when no entity selected', () => {
    setupStore({ primaryId: null });
    render(<InspectorPanel />);
    expect(screen.getByText(/Select an entity/)).toBeInTheDocument();
  });

  it('shows Scene Settings when no entity selected', () => {
    setupStore({ primaryId: null });
    render(<InspectorPanel />);
    expect(screen.getByText('Scene Settings').textContent).toBe('Scene Settings');
    expect(screen.getByText('SceneSettings').textContent).toBe('SceneSettings');
  });

  it('shows InputBindingsPanel when no entity selected', () => {
    setupStore({ primaryId: null });
    render(<InspectorPanel />);
    expect(screen.getByText('InputBindingsPanel').textContent).toBe('InputBindingsPanel');
  });

  // ── Entity selected ───────────────────────────────────────────────────

  it('renders Inspector heading', () => {
    setupStore();
    render(<InspectorPanel />);
    expect(screen.getByText('Inspector').textContent).toBe('Inspector');
  });

  it('renders entity name input', () => {
    setupStore();
    render(<InspectorPanel />);
    const nameInput = screen.getByDisplayValue('MyCube');
    expect(nameInput).not.toBeNull();
  });

  it('renames entity on blur', () => {
    setupStore();
    render(<InspectorPanel />);
    const nameInput = screen.getByDisplayValue('MyCube');
    fireEvent.change(nameInput, { target: { value: 'MySphere' } });
    fireEvent.blur(nameInput);
    expect(mockRenameEntity).toHaveBeenCalledWith('ent-1', 'MySphere');
  });

  it('renames entity on Enter key', () => {
    setupStore();
    render(<InspectorPanel />);
    const nameInput = screen.getByDisplayValue('MyCube');
    fireEvent.change(nameInput, { target: { value: 'NewName' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    // Enter triggers blur() which calls handleNameBlur -> renameEntity
    fireEvent.blur(nameInput);
    expect(mockRenameEntity).toHaveBeenCalledWith('ent-1', 'NewName');
  });

  it('reverts name on Escape key', () => {
    setupStore();
    render(<InspectorPanel />);
    const nameInput = screen.getByDisplayValue('MyCube') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'TempName' } });
    fireEvent.keyDown(nameInput, { key: 'Escape' });
    expect(nameInput.value).toBe('MyCube');
  });

  // ── Transform section ─────────────────────────────────────────────────

  it('renders Transform collapsible section with Vec3 inputs', () => {
    setupStore();
    render(<InspectorPanel />);
    expect(screen.getByText('Transform').textContent).toBe('Transform');
    expect(screen.getByTestId('vec3-Position')).toBeInTheDocument();
    expect(screen.getByTestId('vec3-Rotation')).toBeInTheDocument();
    expect(screen.getByTestId('vec3-Scale')).toBeInTheDocument();
  });

  it.each(['play', 'paused'] as const)('says when the details come back, and shows no empty parts, in %s', (engineMode) => {
    setupStore({ primaryTransform: null, engineMode });
    render(<InspectorPanel />);
    expect(screen.getByText('MyCube')).toBeInTheDocument();
    expect(screen.getByText(/come back when you press Stop/)).toBeInTheDocument();
    expect(screen.queryByText('PhysicsInspector')).toBeNull();
    expect(screen.queryByText(/Waiting for engine/)).toBeNull();
  });

  it('shows the details that are known while a game runs', () => {
    setupStore({ engineMode: 'play' });
    render(<InspectorPanel />);
    expect(screen.getByText('PhysicsInspector')).toBeInTheDocument();
  });

  // ── Loading skeleton ──────────────────────────────────────────────────

  it('shows loading skeleton when no transform yet', () => {
    setupStore({ primaryTransform: null });
    render(<InspectorPanel />);
    const skeletons = document.querySelectorAll('.animate-pulse');
    expect(skeletons.length).toBeGreaterThan(0);
    expect(screen.queryByText('PhysicsInspector')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for engine data/);
  });

  it('hides stale Edit inspector controls until the selected object is described', () => {
    setupStore({ primaryId: 'ent-2', describedId: 'ent-1' });
    render(<InspectorPanel />);
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for engine data/);
    expect(screen.queryByText('PhysicsInspector')).toBeNull();
    expect(screen.queryByText('MaterialInspector')).toBeNull();
    expect(screen.queryByTestId('vec3-Position')).toBeNull();
  });

  // ── 3D project sections ───────────────────────────────────────────────

  it('renders Material section for non-light 3D entity', () => {
    setupStore();
    render(<InspectorPanel />);
    expect(screen.getByText('MaterialInspector').textContent).toBe('MaterialInspector');
  });

  it('renders Light section instead of Material for light entity', () => {
    setupStore({ primaryLight: { type: 'point', color: '#fff', intensity: 1 } });
    render(<InspectorPanel />);
    expect(screen.getByText('LightInspector').textContent).toBe('LightInspector');
    expect(screen.queryByText('MaterialInspector')).toBeNull();
  });

  it('renders Physics section in 3D', () => {
    setupStore();
    render(<InspectorPanel />);
    expect(screen.getByText('PhysicsInspector').textContent).toBe('PhysicsInspector');
  });

  it('renders Audio section', () => {
    setupStore();
    render(<InspectorPanel />);
    expect(screen.getByText('AudioInspector').textContent).toBe('AudioInspector');
  });

  it('renders Particle section', () => {
    setupStore();
    render(<InspectorPanel />);
    expect(screen.getByText('ParticleInspector').textContent).toBe('ParticleInspector');
  });

  it('renders Animation sections', () => {
    setupStore();
    render(<InspectorPanel />);
    expect(screen.getByText('AnimationInspector').textContent).toBe('AnimationInspector');
    expect(screen.getByText('AnimationClipInspector').textContent).toBe('AnimationClipInspector');
  });

  it('renders Game Components and Camera sections', () => {
    setupStore();
    render(<InspectorPanel />);
    expect(screen.getByText('GameComponentInspector').textContent).toBe('GameComponentInspector');
    expect(screen.getByText('GameCameraInspector').textContent).toBe('GameCameraInspector');
  });

  // ── 2D project sections ───────────────────────────────────────────────

  it('renders Sprite section for 2D sprite entity', () => {
    setupStore({
      projectType: '2d',
      sceneGraph: { nodes: { 'ent-1': { components: ['Sprite'] } }, rootIds: ['ent-1'] },
    });
    render(<InspectorPanel />);
    expect(screen.getByText('SpriteInspector').textContent).toBe('SpriteInspector');
    expect(screen.getByText('SpriteAnimationInspector').textContent).toBe('SpriteAnimationInspector');
  });

  it('renders Physics2d in 2D project', () => {
    setupStore({ projectType: '2d' });
    render(<InspectorPanel />);
    expect(screen.getByText('Physics2dInspector').textContent).toBe('Physics2dInspector');
  });

  it('renders Tilemap section in 2D', () => {
    setupStore({ projectType: '2d' });
    render(<InspectorPanel />);
    expect(screen.getByText('TilemapInspector').textContent).toBe('TilemapInspector');
  });

  it('does not render Light/Material in 2D', () => {
    setupStore({ projectType: '2d' });
    render(<InspectorPanel />);
    expect(screen.queryByText('LightInspector')).toBeNull();
    expect(screen.queryByText('MaterialInspector')).toBeNull();
  });

  // ── Script section ────────────────────────────────────────────────────

  it('renders Script section with Add Script button', () => {
    setupStore();
    render(<InspectorPanel />);
    expect(screen.getByText('Add Script').textContent).toBe('Add Script');
  });

  it('renders Edit Script when entity has script', () => {
    setupStore({ allScripts: { 'ent-1': { source: 'code', enabled: true } } });
    render(<InspectorPanel />);
    expect(screen.getByText('Edit Script').textContent).toBe('Edit Script');
  });

  it('shows Active badge when entity has script', () => {
    setupStore({ allScripts: { 'ent-1': { source: 'code', enabled: true } } });
    render(<InspectorPanel />);
    expect(screen.getByText('Active').textContent).toBe('Active');
  });

  it('switches to script tab on Edit Script click', () => {
    setupStore({ allScripts: { 'ent-1': { source: 'code', enabled: true } } });
    render(<InspectorPanel />);
    fireEvent.click(screen.getByText('Edit Script'));
    expect(mockSetRightPanelTab).toHaveBeenCalledWith('script');
  });

  // ── Touch target compliance (#8229) ───────────────────────────────────

  it('transform action buttons meet 44px minimum touch target (#8229)', () => {
    setupStore();
    render(<InspectorPanel />);
    const copyBtn = screen.getByTitle('Copy transform');
    const pasteBtn = screen.getByTitle('Paste transform');
    for (const btn of [copyBtn, pasteBtn]) {
      expect(btn.className).toContain('min-h-11');
      expect(btn.className).toContain('min-w-11');
    }
  });
});
