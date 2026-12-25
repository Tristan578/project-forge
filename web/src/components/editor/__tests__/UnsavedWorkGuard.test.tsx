// @vitest-environment jsdom
/** Leaving the page, and the question itself (#10708). Saving is replaced here. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { downloadOpenScene } from '@/lib/projects/downloadOpenScene';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { askBeforeLosingWork } from '@/lib/projects/unsavedWork';
import { useEditorStore } from '@/stores/editorStore';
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
    vi.mocked(saveOpenProject).mockResolvedValue({ status } as never);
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

  it('offers no save while the game runs, which would save what the game did', async () => {
    useEditorStore.setState({ sceneModified: true, engineMode: 'play' });
    const outcome = askBeforeLosingWork('scene');
    expect((await screen.findByRole('dialog')).textContent).toContain('stop the game first');
    expect(screen.queryByRole('button', { name: 'Save first' })).toBeNull();
    answer('Cancel');
    expect(await outcome).toBe(false);
  });

  it('is answered with no when another one takes its place, or nobody is left to answer', async () => {
    useEditorStore.setState({ sceneModified: true });
    const first = askBeforeLosingWork('scene');
    const second = askBeforeLosingWork('scene');
    expect(await first).toBe(false);
    cleanup();
    expect(await second).toBe(false);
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
