/**
 * What a beginner sees on the way to a first game: the hint, the part choice, the score.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { componentsFor } from '@/lib/gameParts/gameParts';
import { addGamePart, setGamePart } from '@/lib/gameParts/gamePartActions';
import { recordMilestone, resetMilestones } from '@/lib/celebrations/milestones';
import type { GameComponentData, PhysicsData } from '@/stores/slices/types';
import { GamePartSection } from '../GamePartSection';
import { SimpleScore } from '../SimpleScore';
import { StartHint } from '../StartHint';

vi.mock('@/lib/gameParts/gamePartActions', () => ({ addGamePart: vi.fn(), setGamePart: vi.fn() }));

const ok = { ok: true as const, entityId: 'hero', message: 'Done.' };
const node = (entityId: string) => ({ entityId, name: entityId, parentId: null, children: [], components: [], visible: true });
const player = componentsFor('player', 'hero', [0, 0, 0]);
const coin = componentsFor('coin', 'gold', [0, 0, 0]);
const rule: GameComponentData = { type: 'winCondition', winCondition: { conditionType: 'collectAll', targetScore: null, targetEntityId: null } };
const names = () => screen.getAllByRole('button').map((button) => button.textContent || button.getAttribute('aria-label'));
const play = vi.fn(() => true);

beforeEach(() => {
  localStorage.clear();
  resetMilestones();
  vi.mocked(addGamePart).mockResolvedValue(ok);
  vi.mocked(setGamePart).mockResolvedValue(ok);
  useUIBuilderStore.setState({ screens: [] });
  useEditorStore.setState({
    sceneGraph: { nodes: { hero: node('hero'), gold: node('gold') }, rootIds: ['hero', 'gold'] },
    allGameComponents: {}, projectType: '3d', primaryPhysics: null, physicsEnabled: false, hudElements: [], play,
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('StartHint', () => {
  it('leads from a player to a coin to Play, and is gone after the first Play', () => {
    render(<StartHint />);
    expect(names()).toEqual(['Player', 'Close this hint']);
    fireEvent.click(screen.getByRole('button', { name: 'Player' }));
    expect(addGamePart).toHaveBeenCalledWith('player');

    act(() => useEditorStore.setState({ allGameComponents: { hero: player } }));
    expect(names()).toEqual(['Coin', 'Goal', 'Close this hint']);

    act(() => useEditorStore.setState({ allGameComponents: { hero: [...player, rule], gold: coin } }));
    expect(names()).toEqual(['Coin', 'Play now', 'Close this hint']);
    fireEvent.click(screen.getByRole('button', { name: 'Play now' }));
    expect(play).toHaveBeenCalled();

    recordMilestone('FIRST_PLAY');
    act(() => useEditorStore.setState({ allGameComponents: { hero: [...player, rule], gold: [...coin] } }));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('stays closed once it was closed', () => {
    render(<StartHint />);
    fireEvent.click(screen.getByRole('button', { name: 'Close this hint' }));
    cleanup();
    render(<StartHint />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([['a 2D game', { projectType: '2d' as const }], ['a sandbox', {
    sceneGraph: { nodes: {}, rootIds: [], completionMode: 'sandbox' as const },
  }]])('says nothing in %s', (_name, change) => {
    useEditorStore.setState(change);
    render(<StartHint />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('GamePartSection', () => {
  const pressed = () => screen.getAllByRole('button', { pressed: true }).map((button) => button.textContent);

  it('shows the current part in plain words and changes it with one click', async () => {
    useEditorStore.setState({ allGameComponents: { hero: player } });
    render(<GamePartSection entityId="hero" />);
    expect(screen.getByRole('group', { name: 'What does this do?' })).toBeInTheDocument();
    expect(pressed()).toEqual(['PlayerYou move it with the keys.']);
    fireEvent.click(screen.getByRole('button', { name: /^Coin/ }));
    await waitFor(() => expect(setGamePart).toHaveBeenCalledWith('hero', 'coin'));
    fireEvent.click(await screen.findByRole('button', { name: /^Nothing special/ }));
    await waitFor(() => expect(setGamePart).toHaveBeenLastCalledWith('hero', null));
  });

  it('knows a ground by its physics', () => {
    useEditorStore.setState({ primaryPhysics: { bodyType: 'fixed', isSensor: false } as PhysicsData, physicsEnabled: true });
    render(<GamePartSection entityId="hero" />);
    expect(pressed()).toEqual(['GroundYou can stand on it.']);
  });
});

describe('SimpleScore', () => {
  it('counts, until the creator has a display of their own', () => {
    useEditorStore.setState({ collectibleCount: 3, collectedCount: 1 });
    render(<SimpleScore />);
    expect(screen.getByRole('status')).toHaveTextContent('Collected: 1 of 3');
    act(() => useEditorStore.setState({ hudElements: [{ id: 'mine', text: 'Gold', x: 0, y: 0, visible: true }] }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('is not there in a game with nothing to collect', () => {
    useEditorStore.setState({ collectibleCount: 0, collectedCount: 0 });
    render(<SimpleScore />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
