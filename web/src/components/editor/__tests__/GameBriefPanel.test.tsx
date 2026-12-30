/** @vitest-environment jsdom */
/** Writing a game brief by hand (idea.FR-1.OP-01, #10177). */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'jest-axe';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test/utils/componentTestUtils';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import type { GameBrief } from '@/lib/game-creation/briefSchema';
import { FALLBACK_SCHEMA } from '@/lib/game-creation/types';
import { PANEL_TIER_REQUIREMENTS } from '@/lib/ai/tierAccess';
import { PANEL_DEFINITIONS } from '@/lib/workspace/panelRegistry';
import { TOKEN_COSTS } from '@/lib/tokens/pricing';
import { useEditorStore } from '@/stores/editorStore';
import { useUserStore } from '@/stores/userStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { openBrief } from '@/lib/game-creation/briefSceneData';
import sandboxFixture from '@/lib/game-creation/__fixtures__/idea-score3-v1-sandbox.json';
import winFixture from '@/lib/game-creation/__fixtures__/idea-score3-v1-win.json';
import type * as CompletionModeModule from '../CompletionModeSection';
import { CompletionModePicker } from '../CompletionModeSection';
import { GameBriefPanel } from '../GameBriefPanel';

vi.mock('../CompletionModeSection', async (original) => {
  const real = await original<typeof CompletionModeModule>();
  return { ...real, CompletionModePicker: vi.fn(real.CompletionModePicker) };
});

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Game Brief panel', () => {
  it('is open to every plan', () => {
    expect(PANEL_DEFINITIONS['game-brief']).toBeDefined();
    expect(PANEL_TIER_REQUIREMENTS).not.toHaveProperty('game-brief');
  });

  // idea.FR-1.OP-02 (#10181)
  it('is the only editor of a design: nothing imports the old one, and no genre is asked for', () => {
    const src = resolve(process.cwd(), 'src');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file));
    expect(files.length).toBeGreaterThan(1000);
    const imports = /(?:from|import\(|mock\()\s*'[^']*\/(?:gddGenerator|GDDPanel)'/;
    expect(files.filter((file) => imports.test(readFileSync(resolve(src, file), 'utf8')))).toEqual([]);

    s().createBrief(winFixture);
    const { container } = render(<GameBriefPanel />);
    for (const name of ['Overview', /^Systems/, /^Scenes/, /^Assets/, 'How it ends', 'How it feels', /^Constraints/, 'Limits', 'Write it with AI']) {
      if (screen.getByRole('button', { name }).getAttribute('aria-expanded') !== 'true') press(name);
      expect(container).not.toHaveTextContent(/genre/i);
    }
  });

  it('writes the whole example by hand, without any request', () => {
    render(<GameBriefPanel />);
    press('Create brief');
    expect(document.activeElement).toBe(screen.getByLabelText('Title'));
    write('Title', winFixture.title);
    write('What the game is about', winFixture.description);
    write('How it looks', winFixture.styleDirective);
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

    press(/^Assets/);
    for (const asset of winFixture.assetManifest) {
      press('Add asset');
      pick('Type', asset.type);
      write('What it shows, or sounds like', asset.description);
      pick('For', asset.entityRef);
      write('Style', asset.styleDirective);
      pick('Priority', asset.priority);
      write('Stand-in until it is there, such as primitive:sphere', asset.fallback);
    }
    press('How it ends');
    fireEvent.click(screen.getByRole('radio', { name: 'Win' }));
    press('How it feels');
    write('Mood', winFixture.feelDirective.mood);
    pick('Pace', winFixture.feelDirective.pacing);
    pick('Weight of movement', winFixture.feelDirective.weight);
    write('The game in one line', winFixture.feelDirective.oneLiner);
    press(/^Constraints/);
    for (const constraint of winFixture.constraints) {
      write('New constraint', constraint);
      press('Add');
    }
    press('Limits');
    write('Tokens to spend, at most', String(winFixture.budgets.tokenCeiling));

    expect(withoutIds(brief())).toEqual(withoutIds(winFixture));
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

  describe('open questions (idea.FR-1.OP-01)', () => {
    const DECISION = { id: 'd1', path: 'feelDirective.pacing', question: 'How fast is it?', options: ['fast', 'slow'] };
    beforeEach(() => {
      s().createBrief({ ...winFixture, openDecisions: [DECISION] });
      render(<GameBriefPanel />);
      press(/open decision about/i);
      expect(document.activeElement).toBe(screen.getByRole('group', { name: 'How fast is it?' }));
    });

    it.each([
      ['fast', 'fast'],
      ['Leave it as it is', winFixture.feelDirective.pacing],
    ])('%s: the question goes, and one Undo asks again', (answer, pacing) => {
      press(answer);
      expect(brief()).toMatchObject({ openDecisions: [], feelDirective: { pacing } });
      expect(screen.queryByText(/to settle/)).toBeNull();
      expect(document.activeElement).toHaveTextContent('Overview');
      press('Undo brief change');
      expect(brief().openDecisions).toEqual([DECISION]);
      expect(brief().feelDirective).toEqual(winFixture.feelDirective);
    });
  });

  it('refuses a stand-in from the web, and reports an asset for an entity that is gone', () => {
    s().createBrief(winFixture);
    render(<GameBriefPanel />);
    press(/^Assets/);
    press(/^3D model/);
    const label = 'Stand-in until it is there, such as primitive:sphere';
    const before = s();
    write(label, 'http://example.com/a.png');
    const words = FALLBACK_SCHEMA.safeParse('http://example.com/a.png').error!.issues[0].message;
    expect(screen.getByLabelText(label)).toHaveAccessibleDescription(words);
    expect(s()).toBe(before);
    act(() => { s().removeItem({ sceneId: 'scene-yard' }, 'ent-lantern'); });
    press(/names no entity in any scene/);
    expect(document.activeElement).toBe(screen.getByLabelText('For'));
    expect(screen.getByLabelText('For')).toBeInvalid();
    pick('For', 'Keeper');
    expect(s().issues).toEqual([]);
  });

  it('takes the ending from the same control as the scene, as one step (idea.FR-1.OP-04)', () => {
    s().createBrief(winFixture);
    render(<GameBriefPanel />);
    press('How it ends');
    expect(CompletionModePicker).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'Sandbox' }));
    expect(brief().completionMode).toBe('sandbox');
    expect(useEditorStore.getState().sceneGraph.completionMode).toBeUndefined();
    press('Undo brief change');
    expect(brief()).toEqual(winFixture);
  });

  it('changes and removes a constraint, and says which text it means', () => {
    s().createBrief(winFixture);
    const change = vi.spyOn(s(), 'setConstraint');
    render(<GameBriefPanel />);
    press(/^Constraints/);
    write('Constraint 2', 'Two scenes');
    press('Remove constraint 1');
    expect(brief().constraints).toEqual(['Two scenes']);
    expect(document.activeElement).toBe(screen.getByLabelText('New constraint'));
    // The store refuses it if the text at that place is another one by now.
    expect(change.mock.calls).toEqual([[1, 'One scene', 'Two scenes'], [0, 'No enemies', undefined]]);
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

  // idea.FR-1.OP-03 (#10184)
  describe('what it would cost', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const later = () => act(() => { vi.advanceTimersByTime(300); });

    it('follows each change a moment later, without a request, and says nothing about time', () => {
      s().createBrief(winFixture);
      const { container } = render(<GameBriefPanel />);
      const cost = () => Number(/(\d+) tokens/.exec(screen.getByText(/^Likely cost to build/).textContent)![1]);
      const before = cost();
      const add = () => s().addItem({ sceneId: 'scene-yard' }, { name: 'Wall', role: 'decoration', systems: [], appearance: 'primitive:cube' });
      act(() => { add(); add(); add(); });
      expect(cost()).toBe(before);
      later();
      expect(cost()).toBe(before + 3 * TOKEN_COSTS.plan_entity_setup);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(container).not.toHaveTextContent(/\b(second|minute|hour)s?\b/i);
    });

    it('is not there while the brief has issues', () => {
      s().createBrief(winFixture);
      s().updateItem('systems', 'sys-input', { dependsOn: ['movement'] });
      s().updateItem('systems', 'sys-movement', { dependsOn: ['input'] });
      render(<GameBriefPanel />);
      expect(screen.getByText('Fix 1 issue to estimate the cost.')).toBeInTheDocument();
      expect(screen.queryByText(/^Likely cost/)).toBeNull();
    });
  });

  // idea.FR-1.OP-03 (#10185)
  it('says when the brief is over a limit, leads there, and takes a wrong or an empty one', () => {
    s().createBrief(winFixture);
    render(<GameBriefPanel />);
    press('Limits');
    write('Systems, at most', '3');
    press('Overview');
    press(/^The number of systems is 4, and the limit is 3/);
    expect(document.activeElement).toBe(screen.getByLabelText('Systems, at most'));
    write('Systems, at most', 'many');
    expect(screen.getByLabelText('Systems, at most')).toHaveAccessibleDescription('This must be a whole number, 0 or more.');
    expect(brief().budgets?.maxSystems).toBe(3);
    write('Systems, at most', '');
    expect(brief().budgets?.maxSystems).toBeUndefined();
    expect(screen.queryByText(/to settle/)).toBeNull();
  });

  it('names the assets that are too many for the plan of the account, as soon as it is known', () => {
    s().createBrief({ ...winFixture, budgets: undefined, assetManifest: Array.from({ length: 6 }, (_, i) => ({ ...winFixture.assetManifest[0], id: `a${i}`, description: `Lantern ${i}` })) });
    render(<GameBriefPanel />);
    expect(screen.queryByText(/to settle/)).toBeNull();
    act(() => useUserStore.setState({ tier: 'starter', profileLoaded: true }));
    expect(screen.getByRole('button', { name: /These would be left out: "Lantern 5"/ })).toBeInTheDocument();
    act(() => useUserStore.setState({ tier: 'pro' }));
    expect(screen.queryByText(/to settle/)).toBeNull();
    useUserStore.setState(useUserStore.getInitialState(), true);
  });

  it('locks a part against the AI, and a scene with what is in it', () => {
    s().createBrief(winFixture);
    render(<GameBriefPanel />);
    press(/^Systems/);
    press('Movement: walk');
    fireEvent.click(screen.getByLabelText('Keep the AI from changing this system'));
    expect(brief().lockedIds).toEqual(['sys-movement']);
    expect(screen.getByRole('status')).toHaveTextContent('Locked. You can still change it.');
    expect(screen.getByRole('button', { name: 'Movement: walk (locked)' })).toBeInTheDocument();
    write('How it works, in a word or two', 'run');
    expect(brief().systems[0]!.type).toBe('run');
    fireEvent.click(screen.getByLabelText('Keep the AI from changing this system'));
    expect(brief().lockedIds).toEqual([]);

    press(/^Scenes/);
    press('Yard');
    fireEvent.click(screen.getByLabelText('Keep the AI from changing this scene and what is in it'));
    press('Lantern (interactable) (locked)');
    expect(screen.getByLabelText('Keep the AI from changing this entity')).toBeChecked();
    expect(screen.getByLabelText('Keep the AI from changing this entity')).toBeDisabled();
  });

  describe('written by the assistant (idea.FR-1.OP-02)', () => {
    /** As /api/game/decompose sends it: no ids on the parts. */
    const design = { ...withoutIds(sandboxFixture) as object, id: 'from-ai' };
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const ask = async () => {
      fireEvent.change(screen.getByLabelText('Your idea'), { target: { value: 'A yard with lanterns' } });
      await act(async () => press('Generate from idea'));
    };
    beforeEach(() => {
      s().createBrief(winFixture);
      render(<GameBriefPanel />);
      press('Write it with AI');
    });

    it('takes the place of the draft as one step, and is edited like any other', async () => {
      fetchSpy.mockResolvedValueOnce(reply({ gdd: design }));
      await ask();
      expect(fetchSpy).toHaveBeenCalledExactlyOnceWith('/api/game/decompose', expect.objectContaining({
        body: JSON.stringify({ prompt: 'A yard with lanterns', projectType: '3d' }),
      }));
      expect(withoutIds(brief())).toEqual(withoutIds(design));
      expect(s().issues.filter(({ severity }) => severity === 'error')).toEqual([]);
      write('Title', 'Mine now');
      expect(brief().title).toBe('Mine now');
      press('Undo brief change');
      press('Undo brief change');
      expect(brief()).toEqual(winFixture);
    });

    it.each([
      [403, { error: 'TIER_REQUIRED', message: 'This feature requires one of: hobbyist' }, 'You can write the whole brief by hand'],
      [403, { error: 'We could not verify this request came from your browser. Please refresh the page and try again.', code: 'BOT_CHECK' }, 'We could not verify'],
      [403, { error: 'ACCOUNT_BANNED', message: 'Your account has been suspended.' }, 'Your account has been suspended.'],
      [402, { error: 'Not enough tokens' }, 'Not enough tokens'],
      [500, { error: 'decomposition_failed', message: 'Failed to generate game design. Please try again.' }, 'Please try again.'],
      [200, { gdd: { title: 'x' } }, 'could not be used'],
    ])('says what to do after an answer of %i, and keeps the draft', async (status, body, words) => {
      fetchSpy.mockResolvedValueOnce(reply(body, status));
      await ask();
      expect(screen.getByRole('alert')).toHaveTextContent(words);
      expect(brief()).toEqual(winFixture);
      expect(screen.getByRole('button', { name: 'Generate from idea' })).toBeEnabled();
    });

    it('does not ask for a design while a part is locked, and names the lock', async () => {
      act(() => { s().setLocked('sys-movement', true); });
      const locked = brief();
      await ask();
      expect(screen.getByRole('alert')).toHaveTextContent('cannot replace this brief while parts of it are locked: "walk".');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(brief()).toBe(locked);
    });

    it('shows at once that it works, and throws away what comes after Cancel', async () => {
      let arrive!: (response: Response) => void;
      fetchSpy.mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }));
      fireEvent.change(screen.getByLabelText('Your idea'), { target: { value: 'A yard' } });
      press('Generate from idea');
      expect(screen.getByRole('button', { name: 'Writing the brief…' })).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent('is writing the brief');
      press('Cancel');
      expect((fetchSpy.mock.calls[0][1] as RequestInit).signal!.aborted).toBe(true);
      await act(async () => arrive(reply({ gdd: design })));
      expect(brief()).toEqual(winFixture);
      expect(screen.getByRole('status')).toHaveTextContent('Stopped. Your brief is unchanged.');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('is thrown away when another project was opened meanwhile, also with the panel closed', async () => {
      let arrive!: (response: Response) => void;
      fetchSpy.mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }));
      fireEvent.change(screen.getByLabelText('Your idea'), { target: { value: 'A yard' } });
      press('Generate from idea');
      cleanup();
      openBrief({ gameBrief: { ...winFixture, title: 'Another project' } });
      await act(async () => arrive(reply({ gdd: design })));
      expect(brief().title).toBe('Another project');
    });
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
    for (const names of [[/^Systems/, 'Movement: walk'], [/^Scenes/, 'Yard', 'Lantern (interactable)'], [/^Assets/, /^3D model/], ['How it ends'], ['How it feels'], [/^Constraints/], ['Limits'], ['Write it with AI']]) {
      for (const name of names) fireEvent.click(panel.getAllByRole('button', { name })[0]);
      expect((await axe(container)).violations).toEqual([]);
    }
  });
});
