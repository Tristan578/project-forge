/** @vitest-environment jsdom */
/** Writing a game brief by hand (idea.FR-1.OP-01, #10177). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'jest-axe';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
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

  it('writes the overview by hand, without any request', () => {
    render(<GameBriefPanel />);
    press('Create brief');
    expect(document.activeElement).toBe(screen.getByLabelText('Title'));
    write('Title', winFixture.title);
    write('What the game is about', winFixture.description);
    pick('2D or 3D', '2d');
    pick('2D or 3D', '3d');
    expect(brief()).toMatchObject({ title: winFixture.title, description: winFixture.description, projectType: '3d' });
    expect(s().issues).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['Title', 'x'.repeat(201), 'This is over the limit of 200 characters', () => press('Overview')],
    ['Title', '', 'This cannot be empty.', () => press('Overview')],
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

  it('leads from an issue to its field', () => {
    s().createBrief(winFixture);
    useBriefStore.setState({ issues: [{ path: ['title'], code: 'SCHEMA', severity: 'error', message: 'title: look here' }] });
    render(<GameBriefPanel />);
    press('Overview');
    press('Look here');
    expect(document.activeElement).toBe(screen.getByLabelText('Title'));
    expect(screen.getByLabelText('Title')).toHaveAccessibleDescription('Look here');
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

  it('has names for all its controls, also when it is open twice', async () => {
    s().createBrief(winFixture);
    const { container } = render(<><GameBriefPanel /><GameBriefPanel /></>);
    expect((await axe(container)).violations).toEqual([]);
  });
});
