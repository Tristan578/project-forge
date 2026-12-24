/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { AddEntityMenu } from '../AddEntityMenu';
import { useEditorStore } from '@/stores/editorStore';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

describe('AddEntityMenu', () => {
  const mockSpawnEntity = vi.fn();
  const mockSetGizmoMode = vi.fn();
  const mockSetCoordinateMode = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useEditorStore).mockImplementation((selector: any) => {
      const state = {
        spawnEntity: mockSpawnEntity,
        setGizmoMode: mockSetGizmoMode,
        setCoordinateMode: mockSetCoordinateMode,
        gizmoMode: 'translate',
        coordinateMode: 'world',
        selection: { selectedIds: [] },
      };
      return selector(state);
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders correctly', () => {
    render(<AddEntityMenu onSpawn={mockSpawnEntity} />);
    expect(screen.getByRole('button', { name: /Add Entity/i })).toBeInTheDocument();
  });

  it('opens menu when clicked', async () => {
    render(<AddEntityMenu onSpawn={mockSpawnEntity} />);
    const buttons = screen.getAllByRole('button', { name: /Add Entity/i });
    fireEvent.click(buttons[0]);

    // Should show Meshes and other groups (using findBy to wait for render)
    expect(await screen.findByText('Meshes')).toBeInTheDocument();
    expect(screen.getAllByText('Cube').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Sphere').length).toBeGreaterThan(0);
  });

  it('spawns entity when menu item is clicked', async () => {
    render(<AddEntityMenu onSpawn={mockSpawnEntity} />);
    const buttons = screen.getAllByRole('button', { name: /Add Entity/i });
    fireEvent.click(buttons[0]);

    const cubeOption = (await screen.findAllByText('Cube'))[0];
    fireEvent.click(cubeOption);

    expect(mockSpawnEntity).toHaveBeenCalledWith('cube');
  });

  it('offers a sprite in a 2D project, by mouse and by keyboard, and nothing a 2D view cannot show', async () => {
    const spawnSprite = vi.fn();
    vi.mocked(useEditorStore).mockImplementation(((selector: (state: unknown) => unknown) =>
      selector({ projectType: '2d', spawnSprite })) as never);
    render(<AddEntityMenu onSpawn={mockSpawnEntity} />);
    const trigger = screen.getByRole('button', { name: /Add Entity/i });
    fireEvent.click(trigger);
    const items = await screen.findAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual(['Sprite']);
    fireEvent.click(items[0]);
    fireEvent.click(trigger);
    fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Enter' });
    expect(spawnSprite).toHaveBeenCalledTimes(2);
    expect(spawnSprite).toHaveBeenCalledWith({ name: 'Sprite', textureAssetId: 'builtin:hero' });
  });

  it('does not offer a sprite in a 3D project, where nothing would draw it', async () => {
    render(<AddEntityMenu onSpawn={mockSpawnEntity} />);
    fireEvent.click(screen.getByRole('button', { name: /Add Entity/i }));
    expect((await screen.findAllByRole('menuitem'))[0]).toHaveTextContent('Cube');
    expect(screen.queryByRole('menuitem', { name: 'Sprite' })).toBeNull();
  });

  // PF-1215 round 2 (5/5 UX BLOCKER, adjacent finding): this is the trigger's
  // own source of truth for its WCAG 2.5.5 44px touch target. MobileToolbar's
  // 320px-budget tests mock this component out entirely, so they cannot catch
  // a regression here -- that gap is exactly what this test closes.
  it('renders the trigger at the 44px WCAG touch-target minimum with shrink-0', () => {
    render(<AddEntityMenu onSpawn={mockSpawnEntity} />);
    const trigger = screen.getByRole('button', { name: /Add Entity/i });

    expect(trigger.className).toMatch(/\bh-11\b/);
    expect(trigger.className).toMatch(/\bw-11\b/);
    expect(trigger.className).toMatch(/\bshrink-0\b/);
  });
});
