/** @vitest-environment jsdom */
/** Writing a game brief by hand (idea.FR-1.OP-01, #10177). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'jest-axe';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test/utils/componentTestUtils';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import type { GameBrief } from '@/lib/game-creation/briefSchema';
import { PANEL_TIER_REQUIREMENTS } from '@/lib/ai/tierAccess';
import { PANEL_DEFINITIONS } from '@/lib/workspace/panelRegistry';
import { useEditorStore } from '@/stores/editorStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import winFixture from '@/lib/game-creation/__fixtures__/idea-score3-v1-win.json';
import { GameBriefPanel } from '../GameBriefPanel';

const s = () => useBriefStore.getState();
const brief = () => s().brief as GameBrief;
const fetchSpy = vi.fn();

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
/** Types into a field and leaves it. */
const write = (label: string, value: string) => {
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const tick = (group: string, name: string) => fireEvent.click(within(screen.getByRole('group', { name: group })).getByLabelText(name));
/** Without the ids, which the store makes. */
const withoutIds = (value: unknown) => JSON.parse(JSON.stringify(value), (key, item: unknown) => (key === 'id' ? undefined : item)) as unknown;

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy);
  fetchSpy.mockClear();
  s().hydrate(undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Game Brief panel', () => {
  it('is open to every plan', () => {
    expect(PANEL_DEFINITIONS['game-brief']).toBeDefined();
    expect(PANEL_TIER_REQUIREMENTS).not.toHaveProperty('game-brief');
  });

  it('writes a whole overview, its systems, scenes and entities by hand, without any request', () => {
    render(<GameBriefPanel />);
    press('Create brief');
    expect(document.activeElement).toBe(screen.getByLabelText('Title'));
    write('Title', winFixture.title);
    write('What the game is about', winFixture.description);
    pick('2D or 3D', '2d');
    pick('2D or 3D', '3d');

    press(/^Systems/);
    winFixture.systems.forEach((system, index) => {
      // A new brief has one system already.
      press(index === 0 ? 'World: open' : 'Add system');
      pick('Kind', system.category);
      write('How it works, in a word or two', system.type);
      pick('Priority', 'polish');
      pick('Priority', system.priority);
      for (const [key, value] of Object.entries(system.config)) {
        write('New setting, such as speed', key);
        press('Add');
        write(key, String(value));
      }
      for (const category of system.dependsOn) tick('Needs these first', category.charAt(0).toUpperCase() + category.slice(1));
    });

    press(/^Scenes/);
    press('Main');
    const [scene] = winFixture.scenes;
    write('Scene name', scene.name);
    write('What it is for', scene.purpose);
    for (const category of scene.systems) tick('Systems at work here', category.charAt(0).toUpperCase() + category.slice(1));
    for (const entity of scene.entities) {
      press('Add entity');
      write('Name', entity.name);
      pick('Role', entity.role);
      pick('Shape', entity.appearance);
      for (const category of entity.systems) tick('Systems it uses', category.charAt(0).toUpperCase() + category.slice(1));
    }

    const { title, description, projectType, systems, scenes } = brief();
    expect(withoutIds({ title, description, projectType, systems, scenes })).toEqual(withoutIds({
      title: winFixture.title, description: winFixture.description, projectType: winFixture.projectType,
      systems: winFixture.systems, scenes: winFixture.scenes,
    }));
    expect(s().issues).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('leads from an issue to its field, and drops the issue once it is put right', () => {
    s().createBrief(winFixture);
    s().addItem('scenes', { name: 'Yard', purpose: '', systems: [], entities: [], transitions: [] });
    render(<GameBriefPanel />);
    expect(screen.getByText('1 thing to settle')).toBeInTheDocument();
    press(/has the same name as/);
    const name = screen.getByLabelText<HTMLInputElement>('Scene name');
    expect(document.activeElement).toBe(name);
    expect(name).toHaveAccessibleDescription(/every scene needs its own name/);
    write('Scene name', 'Gate');
    expect(brief().scenes[1]!.name).toBe('Gate');
    expect(screen.queryByText(/to settle/)).toBeNull();
  });

  it.each<[string, Array<string | number>, string]>([
    ['a transition', ['scenes', 0, 'transitions', 0, 'to'], 'To'],
    ['an entity', ['scenes', 0, 'entities', 1, 'name'], 'Name'],
    ['a system', ['systems', 2, 'type'], 'How it works, in a word or two'],
    ['the title', ['title'], 'Title'],
  ])('can reach the field of %s from anywhere', (_what, path, label) => {
    s().createBrief({ ...winFixture, scenes: [{ ...winFixture.scenes[0], transitions: [{ to: 'Gone', trigger: 'exit' }] }] });
    useBriefStore.setState({ issues: [{ path, code: 'SCHEMA', severity: 'error', message: 'look here' }] });
    render(<GameBriefPanel />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Look here' })[0]);
    expect(document.activeElement).toBe(screen.getByLabelText(label));
  });

  it('goes to the nearest part when the field itself is not shown', () => {
    s().createBrief({ ...winFixture, scenes: [{ ...winFixture.scenes[0], entities: [] }] });
    render(<GameBriefPanel />);
    press(/no entity in any scene has role/);
    expect(document.activeElement).toHaveTextContent('Scenes (1)');
  });

  it.each([
    ['Title', 'x'.repeat(201), 'This is over the limit of 200 characters', () => press('Overview')],
    ['How it works, in a word or two', '', 'This cannot be empty.', () => { press('Overview'); press(/^Systems/); press('World: walled-yard'); }],
  ])('refuses a wrong %s with the reason, and changes nothing', (label, value, reason, open) => {
    s().createBrief(winFixture);
    const before = s();
    render(<GameBriefPanel />);
    press('Overview');
    open();
    write(label, value);
    expect(screen.getByLabelText(label)).toBeInvalid();
    expect(screen.getByLabelText(label)).toHaveAccessibleDescription(reason);
    expect(s()).toBe(before);
  });

  it('undoes in the brief alone', () => {
    const undoScene = vi.spyOn(useEditorStore.getState(), 'undo');
    const scene = JSON.stringify(useEditorStore.getState());
    s().createBrief(winFixture);
    render(<GameBriefPanel />);
    write('Title', 'Dusk');
    press('Undo brief change');
    expect(screen.getByLabelText('Title')).toHaveValue(winFixture.title);
    press('Redo brief change');
    expect(screen.getByLabelText('Title')).toHaveValue('Dusk');
    expect(undoScene).not.toHaveBeenCalled();
    expect(JSON.stringify(useEditorStore.getState())).toBe(scene);
  });

  it('asks before it deletes the brief, and Undo brings it back', async () => {
    s().createBrief(winFixture);
    render(<GameBriefPanel />);
    press('Delete brief');
    press('Cancel');
    await act(async () => {});
    expect(brief().title).toBe(winFixture.title);
    press('Delete brief');
    press('Confirm');
    await act(async () => {});
    expect(s().brief).toBeNull();
    expect(screen.getByRole('button', { name: 'Create brief' })).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Game brief' }));
    press('Undo brief change');
    expect(brief()).toEqual(winFixture);
  });

  it('says why the only system stays, and keeps the focus in the list after another is removed', () => {
    s().createBrief(winFixture);
    render(<GameBriefPanel />);
    press(/^Systems/);
    for (const { category, type } of winFixture.systems.slice(1)) {
      press(new RegExp(`^${category}: ${type}`, 'i'));
      press('Remove system');
      expect(document.activeElement).toHaveTextContent('Add system');
    }
    press('Movement: walk');
    press('Remove system');
    expect(brief().systems).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('A brief needs at least one system.');
  });

  it('plans the game from the brief, once it has nothing to settle (idea.FR-1.OP-04)', async () => {
    const openPanel = vi.spyOn(useWorkspaceStore.getState(), 'openPanel');
    s().createBrief({ ...winFixture, scenes: [{ ...winFixture.scenes[0], entities: [] }] });
    render(<GameBriefPanel />);
    await act(async () => press('Build game'));
    expect(screen.getByRole('status')).toHaveTextContent('has things to settle');
    expect(document.activeElement).toHaveTextContent('Scenes (1)');
    expect(useEditorStore.getState().orchestratorStatus).toBe('idle');
    act(() => { s().replaceBrief(winFixture); });
    await act(async () => press('Build game'));
    await waitFor(() => expect(useEditorStore.getState().currentPlan?.gdd).toEqual(winFixture));
    expect(useEditorStore.getState().orchestratorStatus).toBe('awaiting_approval');
    await waitFor(() => expect(openPanel).toHaveBeenCalledWith('orchestrator'));
    expect(screen.getByRole('button', { name: 'A game is being built' })).toBeDisabled();
    expect(fetchSpy).not.toHaveBeenCalled();
    act(() => useEditorStore.getState().resetOrchestrator());
  });

  it('keeps a brief that it cannot read until the author starts a new one', async () => {
    const stored = { ...winFixture, briefVersion: 9 };
    s().hydrate(stored);
    render(<GameBriefPanel />);
    expect(screen.getByRole('alert')).toHaveTextContent('could not be read');
    expect(screen.queryByRole('button', { name: 'Create brief' })).toBeNull();
    press('Start a new brief instead');
    expect(s().serialize()).toEqual(stored);
    press('Confirm');
    await act(async () => {});
    expect(brief().title).toBe('Untitled game');
  });

  it('has names for all its controls, whichever part is open', async () => {
    s().createBrief({ ...winFixture, scenes: [...winFixture.scenes, { ...winFixture.scenes[0], id: 's2', entities: [], transitions: [{ to: 'Yard', trigger: 'exit' }] }] });
    const { container } = render(<><GameBriefPanel /><GameBriefPanel /></>);
    expect((await axe(container)).violations).toEqual([]);
    const panel = within(screen.getAllByTestId('game-brief-panel')[0]);
    for (const names of [[/^Systems/, 'Movement: walk'], [/^Scenes/, 'Yard', 'Lantern (interactable)']]) {
      for (const name of names) fireEvent.click(panel.getAllByRole('button', { name })[0]);
      expect((await axe(container)).violations).toEqual([]);
    }
  });
});
