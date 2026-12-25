// @vitest-environment jsdom
/** Leaving the page, and the question itself (#10708). Saving is replaced here. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { downloadOpenScene } from '@/lib/projects/downloadOpenScene';
import { rememberEntitiesBeforePlay, sceneOpened } from '@/lib/scenes/deletedEntities';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { askBeforeLosingWork } from '@/lib/projects/unsavedWork';
import { useEditorStore } from '@/stores/editorStore';
import { dropScriptDrafts, keepScriptDraft } from '@/stores/scriptDraftStore';
import { UnsavedWorkGuard } from '../UnsavedWorkGuard';

const isOpenSceneOnlyHere = vi.hoisted(() => vi.fn(async () => false));
vi.mock('@/lib/projects/cloudScenes', () => ({ isOpenSceneOnlyHere }));
vi.mock('@/lib/projects/saveOpenProject', () => ({ saveOpenProject: vi.fn() }));
vi.mock('@/lib/projects/downloadOpenScene', () => ({ downloadOpenScene: vi.fn() }));

const SAVED = { sceneModified: false, openSceneModified: false, cloudModified: false, cloudSaveStatus: 'idle' as const, engineMode: 'edit' as const };
const unload = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const answer = (name: string) => { fireEvent.click(screen.getByRole('button', { name })); };

beforeEach(() => {
  vi.clearAllMocks();
  useEditorStore.setState({ projectId: 'p', ...SAVED });
  render(<UnsavedWorkGuard />);
});
afterEach(cleanup);

describe('the question', () => {
  it.each([
    ['nothing', {}, true, true],
    ['an edit', { sceneModified: true }, false, false],
    ['an edit that only the recovery copy has', { openSceneModified: true }, false, false],
    ['a save under way', { cloudSaveStatus: 'saving' as const }, false, false],
    ['changes to the rest of the project', { cloudModified: true }, true, false],
  ])('is asked for %s', async (_name, state, sceneGoesOn, projectGoesOn) => {
    useEditorStore.setState(state);
    for (const [scope, goesOn] of [['scene', sceneGoesOn], ['project', projectGoesOn]] as const) {
      const outcome = Promise.resolve(askBeforeLosingWork(scope));
      await act(async () => { await Promise.resolve(); });
      if (!goesOn) answer('Cancel');
      expect(await outcome).toBe(goesOn);
    }
  });

  it('is asked for a scene that only the list in this browser has', async () => {
    isOpenSceneOnlyHere.mockResolvedValueOnce(true);
    const outcome = askBeforeLosingWork('scene');
    fireEvent.click(await screen.findByRole('button', { name: 'Go on without saving' }));
    expect(await outcome).toBe(true);
    expect(saveOpenProject).not.toHaveBeenCalled();
  });

  it.each([['saved', true], ['failed', false], ['cancelled', false]] as const)('saves the project first, and goes on when that %s: %s', async (status, goesOn) => {
    useEditorStore.setState({ sceneModified: true });
    vi.mocked(saveOpenProject).mockResolvedValue({ status, result: { ok: true } } as never);
    const outcome = askBeforeLosingWork('scene');
    await screen.findByRole('dialog');
    answer('Save first');
    expect(await outcome).toBe(goesOn);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([true, false])('makes a file without a project (%s)', async (isMade) => {
    useEditorStore.setState({ projectId: null, sceneModified: true });
    vi.mocked(downloadOpenScene).mockResolvedValue(isMade);
    const outcome = askBeforeLosingWork('scene');
    await screen.findByRole('dialog');
    answer('Download first');
    expect(await outcome).toBe(isMade);
    expect(saveOpenProject).not.toHaveBeenCalled();
  });

  it('says while the game runs which scene is saved', async () => {
    useEditorStore.setState({ sceneModified: true, engineMode: 'play' });
    vi.mocked(saveOpenProject).mockResolvedValue({ status: 'saved', result: { ok: true } });
    const outcome = askBeforeLosingWork('scene');
    expect((await screen.findByRole('dialog')).textContent).toContain('as it was before Play');
    answer('Save first');
    expect(await outcome).toBe(true);
  });

  describe('with script code that is not saved', () => {
    const withObjects = (...ids: string[]) => { useEditorStore.setState({ sceneGraph: { nodes: Object.fromEntries(ids.map((id) => [id, { entityId: id }])), rootIds: ids } as never }); };
    beforeEach(() => {
      withObjects('crate');
      keepScriptDraft('crate', { source: 'new', base: '' });
      vi.mocked(saveOpenProject).mockResolvedValue({ status: 'saved', result: { ok: true } });
      vi.mocked(downloadOpenScene).mockResolvedValue(true);
    });
    afterEach(() => {
      dropScriptDrafts(['crate']);
      sceneOpened();
      withObjects();
    });

    // Saving is replaced here, so the draft is still there after it, as it is after a save during Play.
    it.each([
      ['edit', 'p', 'Save first', true], ['play', 'p', 'Save first', false],
      ['edit', null, 'Download first', true], ['play', null, 'Download first', false],
    ] as const)('in %s mode of project %s goes on after "%s": %s', async (engineMode, projectId, button, goesOn) => {
      useEditorStore.setState({ engineMode, projectId });
      const outcome = askBeforeLosingWork('scene');
      expect((await screen.findByRole('dialog')).textContent!.includes('only be saved after Stop')).toBe(!goesOn);
      answer(button);
      expect(await outcome).toBe(goesOn);
    });

    it('leaves out the code of a deleted object, which no save can take', () => {
      withObjects('other');
      expect(unload()).toBe(false);
      useEditorStore.setState({ engineMode: 'play' });
      expect(unload()).toBe(false);
    });

    it('counts it when the game has deleted the object, which Stop brings back', () => {
      rememberEntitiesBeforePlay(useEditorStore.getState().sceneGraph);
      useEditorStore.setState({ engineMode: 'play' });
      withObjects('other');
      expect(unload()).toBe(true);
    });
  });

  it('lets the assistant wait for the answer before, and says who asks', async () => {
    useEditorStore.setState({ sceneModified: true });
    const first = askBeforeLosingWork('scene');
    const second = askBeforeLosingWork('scene', 'assistant');
    expect((await screen.findByRole('dialog')).textContent).not.toContain('assistant');
    answer('Cancel');
    expect(await first).toBe(false);
    expect((await screen.findByRole('dialog')).textContent).toContain('the assistant wants to put another one in its place');
    answer('Go on without saving');
    expect(await second).toBe(true);
    const project = askBeforeLosingWork('project', 'assistant');
    expect((await screen.findByRole('dialog')).textContent).toContain('the assistant wants to replace them');
    answer('Cancel');
    expect(await project).toBe(false);
  });

  it('is not asked a second time when the answer before it has saved everything', async () => {
    useEditorStore.setState({ sceneModified: true });
    vi.mocked(saveOpenProject).mockImplementation(async () => {
      useEditorStore.setState(SAVED);
      return { status: 'saved', result: { ok: true } };
    });
    const first = askBeforeLosingWork('scene');
    const second = askBeforeLosingWork('scene', 'assistant');
    await screen.findByRole('dialog');
    answer('Save first');
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is not asked about a project that was closed while it waited', async () => {
    useEditorStore.setState({ sceneModified: true });
    const first = askBeforeLosingWork('scene');
    const second = askBeforeLosingWork('scene', 'assistant');
    await screen.findByRole('dialog');
    act(() => { useEditorStore.setState({ projectId: 'other' }); });
    answer('Cancel');
    expect(await first).toBe(false);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await second).toBe(false);
  });

  it('is answered with no when nobody is left to answer', async () => {
    useEditorStore.setState({ sceneModified: true });
    const first = askBeforeLosingWork('scene');
    const second = askBeforeLosingWork('scene');
    await screen.findByRole('dialog');
    cleanup();
    expect(await first).toBe(false);
    expect(await second).toBe(false);
  });

  it.each([
    ['scene', 'others', true],
    ['scene', ['other'], true],
    ['scene', ['open'], false],
    ['project', 'others', false],
    ['project', ['other'], false],
  ] as const)('does not go on over what a save has left out: %s, %j', async (scope, leftOut, goesOn) => {
    useEditorStore.setState({ sceneModified: true, activeSceneId: 'open' });
    vi.mocked(saveOpenProject).mockResolvedValue({ status: 'saved', result: { ok: true, isPartial: true, leftOut: typeof leftOut === 'string' ? leftOut : [...leftOut] } });
    const outcome = askBeforeLosingWork(scope);
    await screen.findByRole('dialog');
    answer('Save first');
    expect(await outcome).toBe(goesOn);
  });

  it.each(['Go on without saving', 'Save first'])('does not go on in another project: %s', async (name) => {
    useEditorStore.setState({ sceneModified: true });
    vi.mocked(saveOpenProject).mockImplementation(async () => {
      useEditorStore.setState({ projectId: 'other' });
      return { status: 'saved', result: { ok: true } };
    });
    const outcome = askBeforeLosingWork('scene');
    await screen.findByRole('dialog');
    if (name !== 'Save first') act(() => { useEditorStore.setState({ projectId: 'other' }); });
    answer(name);
    expect(await outcome).toBe(false);
  });
});

describe('leaving the page', () => {
  it('is stopped by the browser only while something is not saved', () => {
    expect(unload()).toBe(false);
    act(() => { useEditorStore.setState({ cloudModified: true }); });
    expect(unload()).toBe(true);
    cleanup();
    expect(unload()).toBe(false);
  });

  describe('by a link', () => {
    let followed: number;
    const link = (more: Partial<HTMLAnchorElement> = {}) => {
      const element = Object.assign(document.createElement('a'), { href: '/editor/other', textContent: 'Other', ...more });
      element.addEventListener('click', (event) => { followed += 1; event.preventDefault(); });
      document.body.append(element);
      return element;
    };
    beforeEach(() => { followed = 0; });
    afterEach(() => document.querySelectorAll('body > a').forEach((element) => element.remove()));

    it('is asked about, and the link is followed after the answer without a second question', async () => {
      vi.spyOn(performance, 'now').mockReturnValue(10_000);
      useEditorStore.setState({ sceneModified: true });
      const element = link();
      fireEvent.click(element);
      expect(followed).toBe(0);
      await screen.findByRole('dialog');
      answer('Cancel');
      await act(async () => { await Promise.resolve(); });
      expect(followed).toBe(0);
      fireEvent.click(element);
      await screen.findByRole('dialog');
      answer('Go on without saving');
      await waitFor(() => expect(followed).toBe(1));
      expect(unload()).toBe(false);
      // Only this once.
      vi.mocked(performance.now).mockReturnValue(20_000);
      expect(unload()).toBe(true);
      vi.restoreAllMocks();
    });

    it.each([
      ['in another tab', { target: '_blank' }, {}],
      ['with Ctrl', {}, { ctrlKey: true }],
      ['of a download', { download: 'x' }, {}],
      ['within the page', { href: '#there' }, {}],
      ['to write a mail', { href: 'mailto:a@example.test' }, {}],
    ])('is not asked about %s', (_name, more, keys) => {
      useEditorStore.setState({ sceneModified: true });
      fireEvent.click(link(more), keys);
      expect(followed).toBe(1);
    });

    it('is not asked about when everything is saved', () => {
      fireEvent.click(link());
      expect(followed).toBe(1);
    });
  });
});
