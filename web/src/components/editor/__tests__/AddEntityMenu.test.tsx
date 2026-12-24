/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { addGamePart } from '@/lib/gameParts/gamePartActions';
import { AddEntityMenu } from '../AddEntityMenu';
import { useEditorStore } from '@/stores/editorStore';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('@/lib/gameParts/gamePartActions', () => ({ addGamePart: vi.fn(async () => ({ ok: true, entityId: 'new', message: '' })) }));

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

  it('offers the parts of a game first, and adds one with a click (#10667)', async () => {
    render(<AddEntityMenu onSpawn={mockSpawnEntity} />);
    fireEvent.click(screen.getByRole('button', { name: /Add Entity/i }));
    expect(screen.getAllByRole('menuitem').slice(0, 5).map((item) => item.textContent))
      .toEqual(['Player', 'Coin', 'Enemy', 'Goal', 'Ground']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Coin' }));
    expect(addGamePart).toHaveBeenCalledWith('coin');
    expect(mockSpawnEntity).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('chooses the same with the keyboard', () => {
    render(<AddEntityMenu onSpawn={mockSpawnEntity} />);
    fireEvent.click(screen.getByRole('button', { name: /Add Entity/i }));
    const menu = screen.getByRole('menu');
    for (let step = 0; step < 5; step += 1) fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'Enter' });
    expect(mockSpawnEntity).toHaveBeenCalledWith('cube');
  });

  it('spawns entity when menu item is clicked', async () => {
    render(<AddEntityMenu onSpawn={mockSpawnEntity} />);
    const buttons = screen.getAllByRole('button', { name: /Add Entity/i });
    fireEvent.click(buttons[0]);

    const cubeOption = (await screen.findAllByText('Cube'))[0];
    fireEvent.click(cubeOption);

    expect(mockSpawnEntity).toHaveBeenCalledWith('cube');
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
