// @vitest-environment jsdom
/** The Publish button and its dialog (#10653), with the real stores. `publishProject` has tests of its own. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { publishProject, type PublishOutcome } from '@/lib/publishing/publishProject';
import { useEditorStore } from '@/stores/editorStore';
import { usePublishStore } from '@/stores/publishStore';
import { useSaveConflictStore } from '@/stores/saveConflictStore';
import { PublishButton } from '../PublishButton';

vi.mock('@/lib/publishing/publishProject', () => ({ publishProject: vi.fn() }));

let games: object[];
let links: Record<string, object | number>;
const asked: string[] = [];
const PUBLISHED: PublishOutcome = { status: 'published', url: '/play/me/my-game', sceneName: null, note: null };
const open = async () => {
  render(<PublishButton />);
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
  await act(async () => { await Promise.resolve(); });
};
const field = (name: string | RegExp) => screen.getByLabelText<HTMLInputElement>(name);
/** The one in the dialog. The other is behind it. */
const submit = () => screen.getAllByRole('button', { name: 'Publish' }).at(-1)!;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

beforeEach(() => {
  games = [];
  links = {};
  asked.length = 0;
  vi.mocked(publishProject).mockReset().mockResolvedValue(PUBLISHED);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/publish/list') return new Response(JSON.stringify({ publications: games }));
    const slug = new URL(url, 'http://x').searchParams.get('slug')!;
    asked.push(slug);
    const answer = links[slug] ?? { available: true };
    if (typeof answer === 'number') return new Response('{}', { status: answer });
    return new Response(JSON.stringify({ address: `/play/me/${slug}`, ...answer }));
  });
  useEditorStore.setState({ projectId: 'p', projectName: 'My Game', sceneName: 'Level 1', engineMode: 'edit', scenes: [], activeSceneId: 'a' });
  usePublishStore.setState({ publications: [] });
});
afterEach(() => {
  cleanup();
  useSaveConflictStore.setState({ conflict: null });
  vi.unstubAllGlobals();
});

describe('the Publish button', () => {
  it('is off while the game runs, and says why', () => {
    useEditorStore.setState({ engineMode: 'play' });
    render(<PublishButton />);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Publish' }).disabled).toBe(true);
    expect(screen.getByTitle('Stop the game first, then publish')).toBeTruthy();
  });

  it('says what is needed when the game is not in the cloud', async () => {
    useEditorStore.setState({ projectId: null });
    await open();
    expect(screen.getByRole('dialog').textContent).toContain('this game has to be a project in the cloud. You need an account for that');
    expect(screen.getByRole('link', { name: 'Go to your projects' }).getAttribute('href')).toBe('/dashboard');
  });

  it('says so when the person is not signed in, and checks again', async () => {
    links['my-game'] = 401;
    await open();
    expect(await screen.findByText('You are signed out.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in in another tab' }).getAttribute('target')).toBe('_blank');
    expect(submit()).toHaveProperty('disabled', true);
    delete links['my-game'];
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(submit()).toHaveProperty('disabled', false));
  });
});

describe('the link', () => {
  it('fills itself in from the title, and takes a free one', async () => {
    links['cafe-run'] = { available: false, suggestion: 'cafe-run-2' };
    await open();
    expect(field('Link').value).toBe('my-game');
    type('Title', 'Café Run');
    expect(field('Link').value).toBe('cafe-run');
    await waitFor(() => expect(field('Link').value).toBe('cafe-run-2'));
    expect(screen.getByText(`${window.location.origin}/play/me/cafe-run-2`)).toBeTruthy();
    fireEvent.click(submit());
    await waitFor(() => expect(publishProject).toHaveBeenCalled());
    expect(vi.mocked(publishProject).mock.calls[0][0]).toMatchObject({ title: 'Café Run', slug: 'cafe-run-2' });
  });

  it('that the author has typed stays, with a free one to choose', async () => {
    links.mine = { available: false, suggestion: 'mine-2' };
    await open();
    type('Link', 'Mine');
    fireEvent.click(await screen.findByRole('button', { name: 'Use mine-2' }));
    expect(field('Link').value).toBe('mine-2');
    type('Title', 'Another title');
    expect(field('Link').value).toBe('mine-2');
    await waitFor(() => expect(submit()).toHaveProperty('disabled', false));
    // Only the last of several is asked about.
    asked.length = 0;
    for (const link of ['aaa', 'aaab', 'aaabc']) type('Link', link);
    await waitFor(() => expect(asked).toEqual(['aaabc']));
    type('Link', 'a');
    expect(screen.getByText(/3 to 50 lowercase letters/)).toBeTruthy();
    expect(submit()).toHaveProperty('disabled', true);
  });

  it('of a published game stays, with everything else about it', async () => {
    games = [{ projectId: 'other', slug: 'other', title: 'Other', status: 'published' }, { projectId: 'p', slug: 'old', title: 'Old', description: 'Fun', tags: ['maze'], status: 'published' }];
    links.old = { available: true, isThisGame: true };
    await open();
    await waitFor(() => expect(field('Link').value).toBe('old'));
    expect(await screen.findByText(/This replaces the version that people play now/)).toBeTruthy();
    fireEvent.click(submit());
    await waitFor(() => expect(publishProject).toHaveBeenCalled());
    expect(vi.mocked(publishProject).mock.calls[0][0]).toEqual({ title: 'Old', slug: 'old', description: 'Fun', tags: ['maze'], sceneId: undefined });
  });
});

describe('publishing', () => {
  it('shows each step, and cannot be closed or sent twice meanwhile', async () => {
    let finish: (outcome: PublishOutcome) => void = () => {};
    vi.mocked(publishProject).mockImplementation((_request, onStep) => {
      onStep!('saving');
      return new Promise((resolve) => { finish = resolve; });
    });
    await open();
    await waitFor(() => expect(submit()).toHaveProperty('disabled', false));
    fireEvent.click(submit());
    expect(screen.getByRole('button', { name: 'Saving…' })).toHaveProperty('disabled', true);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    // The question about a newer version is in front of it.
    act(() => useSaveConflictStore.setState({ conflict: { projectId: 'p' } as never }));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => useSaveConflictStore.setState({ conflict: null }));
    await act(async () => finish({ status: 'stopped', message: 'Nothing was published. No connection.' }));
    expect(screen.getByRole('alert').textContent).toContain('Nothing was published. No connection.');
    expect(field('Title').value).toBe('My Game');
    expect(publishProject).toHaveBeenCalledOnce();
  });

  it('says which scene is published when another one is open, and lets the author choose', async () => {
    useEditorStore.setState({ activeSceneId: 'cave', scenes: [{ id: 'title', name: 'Title', isStartScene: true }, { id: 'cave', name: 'Cave', isStartScene: false }] });
    await open();
    expect(screen.getByText(/You have "Cave" open, but "Title" is what people will play/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Start scene'), { target: { value: 'cave' } });
    expect(screen.queryByText(/is what people will play/)).toBeNull();
    expect(useEditorStore.getState().scenes[0].isStartScene).toBe(true);
    await waitFor(() => expect(submit()).toHaveProperty('disabled', false));
    fireEvent.click(submit());
    await waitFor(() => expect(vi.mocked(publishProject).mock.calls[0]?.[0]).toMatchObject({ sceneId: 'cave' }));
  });

  it.each([true, false])('ends with the link, Copy, and Share where the browser has it (%s)', async (hasShare) => {
    const writeText = vi.fn(async () => {});
    const share = vi.fn(async () => { throw new DOMException('closed', 'AbortError'); });
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText }, ...(hasShare ? { share } : {}) }));
    vi.mocked(publishProject).mockResolvedValue({ ...PUBLISHED, sceneName: 'Title', note: 'Not all scenes.' } as PublishOutcome);
    await open();
    await waitFor(() => expect(submit()).toHaveProperty('disabled', false));
    fireEvent.click(submit());
    const address = `${window.location.origin}/play/me/my-game`;
    expect((await screen.findByRole('link', { name: address })).getAttribute('href')).toBe(address);
    expect(screen.getByRole('dialog').textContent).toContain('Not all scenes.');
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByText('The link is copied.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(address);
    expect(screen.queryByRole('button', { name: 'Share' }) !== null).toBe(hasShare);
    if (!hasShare) return;
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(share).toHaveBeenCalledWith({ title: 'My Game', url: address }));
    expect(screen.queryByText(/could not share/)).toBeNull();
  });
});
