/** @vitest-environment jsdom */
/** Writing a game brief by hand (idea.FR-1.OP-01, #10177). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'jest-axe';
import { act, cleanup, fireEvent, render, screen, within } from '@/test/utils/componentTestUtils';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import type { GameBrief } from '@/lib/game-creation/briefSchema';
import { PANEL_TIER_REQUIREMENTS } from '@/lib/ai/tierAccess';
import { PANEL_DEFINITIONS } from '@/lib/workspace/panelRegistry';
import { useEditorStore } from '@/stores/editorStore';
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

  it('writes the overview and the systems by hand, without any request', () => {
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

    const { title, description, projectType, systems } = brief();
    expect(withoutIds({ title, description, projectType, systems })).toEqual(withoutIds({
      title: winFixture.title, description: winFixture.description, projectType: winFixture.projectType, systems: winFixture.systems,
    }));
    // There is nobody to move until the scenes are written.
    expect(s().issues.map(({ code }) => code)).toEqual(['MOVEMENT_WITHOUT_PLAYER']);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each<[string, Array<string | number>, string]>([
    ['a system', ['systems', 2, 'type'], 'How it works, in a word or two'],
    ['the title', ['title'], 'Title'],
  ])('can reach the field of %s from anywhere', (_what, path, label) => {
    s().createBrief(winFixture);
    useBriefStore.setState({ issues: [{ path, code: 'SCHEMA', severity: 'error', message: 'look here' }] });
    render(<GameBriefPanel />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Look here' })[0]);
    expect(document.activeElement).toBe(screen.getByLabelText(label));
  });

  it('goes to the nearest part when the field itself is not shown', () => {
    s().createBrief({ ...winFixture, systems: winFixture.systems.map((system) => (system.category === 'camera' ? { ...system, dependsOn: ['camera'] } : system)) });
    render(<GameBriefPanel />);
    press(/form a cycle/);
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Needs these first' }));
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
    s().createBrief(winFixture);
    const { container } = render(<><GameBriefPanel /><GameBriefPanel /></>);
    expect((await axe(container)).violations).toEqual([]);
    const panel = within(screen.getAllByTestId('game-brief-panel')[0]);
    for (const names of [[/^Systems/, 'Movement: walk']]) {
      for (const name of names) fireEvent.click(panel.getAllByRole('button', { name })[0]);
      expect((await axe(container)).violations).toEqual([]);
    }
  });
});
