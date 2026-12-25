// @vitest-environment jsdom
/** What happens between the click on Publish and the game (#10651). The save and the server are replaced here. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudSaveResult } from '@/lib/projects/cloudSave';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { captureCanvasThumbnail } from '@/lib/thumbnail/captureCanvas';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { usePublishStore } from '@/stores/publishStore';
import { isPublishing, publishProject } from '../publishProject';

vi.mock('@/lib/projects/saveOpenProject', () => ({ saveOpenProject: vi.fn() }));
vi.mock('@/lib/thumbnail/captureCanvas', () => ({ captureCanvasThumbnail: vi.fn(async () => 'data:image/png;base64,x') }));

const publishGame = vi.fn();
const setStartScene = vi.fn((id: string) => {
  useEditorStore.setState(({ scenes }) => ({ scenes: scenes.map((scene) => ({ ...scene, isStartScene: scene.id === id })) }));
  return true;
});
const saved = (more: Partial<CloudSaveResult> = {}) => {
  vi.mocked(saveOpenProject).mockResolvedValue({ status: 'saved', result: { ok: true, savedAt: 'now', revision: 7, ...more } });
};
const start = () => useEditorStore.getState().scenes.find(({ isStartScene }) => isStartScene)?.id;
const GAME = { projectId: 'p', title: 'Game', slug: 'game' };

beforeEach(() => {
  vi.clearAllMocks();
  saved();
  publishGame.mockReset().mockResolvedValue({ url: '/play/me/game' });
  usePublishStore.setState({ publishGame, publishError: null });
  useEditorStore.setState({
    projectId: 'p', engineMode: 'edit', activeSceneId: 'title', setStartScene,
    scenes: [{ id: 'title', name: 'Title', isStartScene: true }, { id: 'cave', name: 'Cave', isStartScene: false }],
  });
});

describe('publishing', () => {
  it('saves first, and publishes that save with a picture of the open scene', async () => {
    const steps: string[] = [];
    publishGame.mockImplementation(async () => {
      expect(saveOpenProject).toHaveBeenCalledExactlyOnceWith({ quiet: true });
      expect(isPublishing()).toBe(true);
      return { url: '/play/me/game' };
    });
    expect(await publishProject({ ...GAME, tags: ['x'] }, (step) => steps.push(step))).toEqual({ status: 'published', url: '/play/me/game', sceneName: 'Title', note: null });
    expect(steps).toEqual(['saving', 'publishing']);
    expect(isPublishing()).toBe(false);
    expect(publishGame).toHaveBeenCalledExactlyOnceWith('p', 'Game', 'game', undefined, ['x'], 'title', { thumbnail: 'data:image/png;base64,x', thumbnailSceneId: 'title', saveRevision: 7 });
  });

  it('publishes no conversation that the person was not told about', async () => {
    useDialogueStore.getState().loadTrees({});
    const known = useDialogueStore.getState().addTree('Known', 'Halt!');
    expect(await publishProject({ ...GAME, conversations: [known] })).toMatchObject({ status: 'published' });
    expect(publishGame.mock.lastCall![6]).toMatchObject({ linesArePublic: true });
    publishGame.mockClear();
    useDialogueStore.getState().addTree('Secret', 'Nobody knows');
    expect(await publishProject({ ...GAME, conversations: [known] })).toEqual({ status: 'stopped', message: expect.stringContaining('"Secret" would be published too') });
    expect(publishGame).not.toHaveBeenCalled();
    useDialogueStore.getState().loadTrees({});
  });

  it('makes the chosen scene the start scene in the same save, and takes no picture of another one', async () => {
    vi.mocked(saveOpenProject).mockImplementation(async () => {
      expect(start()).toBe('cave');
      return { status: 'saved', result: { ok: true, revision: 8 } };
    });
    expect(await publishProject({ ...GAME, sceneId: 'cave' })).toMatchObject({ status: 'published', sceneName: 'Cave' });
    expect(captureCanvasThumbnail).not.toHaveBeenCalled();
    expect(publishGame.mock.calls[0].slice(5)).toEqual(['cave', { saveRevision: 8 }]);
    expect(start()).toBe('cave');
  });

  it.each([
    ['the save fails', () => vi.mocked(saveOpenProject).mockResolvedValue({ status: 'failed', message: 'Signed out.' }), 'Nothing was published. Signed out.'],
    ['the author keeps both versions', () => vi.mocked(saveOpenProject).mockResolvedValue({ status: 'cancelled' }), 'has a newer version'],
    ['the save has only the open scene', () => saved({ isPartial: true, leftOut: 'others', message: 'No room.' }), 'The scene "Cave", which the game starts with, could not be saved as you have it here. No room.'],
  ])('stops, and leaves the start scene as it was, when %s', async (_name, arrange, message) => {
    arrange();
    expect(await publishProject({ ...GAME, sceneId: 'cave' })).toEqual({ status: 'stopped', message: expect.stringContaining(message) });
    expect(publishGame).not.toHaveBeenCalled();
    expect(start()).toBe('title');
  });

  it('stops when the browser has another version of the scene that the save left out', async () => {
    saved({ isPartial: true, leftOut: ['cave'], message: 'Left out: "Cave".' });
    expect(await publishProject({ ...GAME, sceneId: 'cave' })).toMatchObject({ status: 'stopped' });
    expect(publishGame).not.toHaveBeenCalled();
    // That it is the start scene now is in the save all the same.
    expect(start()).toBe('cave');
  });

  it.each([['others' as const], [['cave']]])('goes on when what was left out (%s) is not in the game, and says so', async (leftOut) => {
    saved({ isPartial: true, leftOut, message: 'Not all.' });
    expect(await publishProject(GAME)).toMatchObject({ status: 'published', note: 'Not all.' });
  });

  it('stops when the start scene cannot be stored, or the game starts while the picture is taken', async () => {
    setStartScene.mockReturnValueOnce(false);
    expect(await publishProject({ ...GAME, sceneId: 'cave' })).toMatchObject({ status: 'stopped', message: expect.stringContaining('could not store the new start scene') });
    vi.mocked(captureCanvasThumbnail).mockImplementationOnce(async () => { useEditorStore.setState({ engineMode: 'play' }); return null; });
    expect(await publishProject(GAME)).toMatchObject({ status: 'stopped', message: expect.stringContaining('Stop the game first') });
    expect(saveOpenProject).not.toHaveBeenCalled();
  });

  it('stops when another project is opened, at any moment before it is published', async () => {
    const other = () => useEditorStore.setState({ projectId: 'other' });
    const stopped = { status: 'stopped', message: expect.stringContaining('Another project was opened') };
    other();
    expect(await publishProject(GAME)).toEqual(stopped);
    useEditorStore.setState({ projectId: 'p' });
    vi.mocked(captureCanvasThumbnail).mockImplementationOnce(async () => { other(); return null; });
    expect(await publishProject(GAME)).toEqual(stopped);
    expect(saveOpenProject).not.toHaveBeenCalled();
    useEditorStore.setState({ projectId: 'p' });
    vi.mocked(saveOpenProject).mockImplementationOnce(async () => { other(); return { status: 'saved', result: { ok: true, revision: 1 } }; });
    expect(await publishProject(GAME)).toEqual(stopped);
    expect(publishGame).not.toHaveBeenCalled();
  });

  it('does not take the start scene for one that is gone', async () => {
    expect(await publishProject({ ...GAME, sceneId: 'deleted' })).toMatchObject({ status: 'stopped', message: expect.stringContaining('not in the project any more') });
    expect(saveOpenProject).not.toHaveBeenCalled();
  });

  it('ends after an error that nobody expected', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    vi.mocked(saveOpenProject).mockRejectedValue(new Error('x'));
    expect(await publishProject(GAME)).toMatchObject({ status: 'stopped' });
  });

  it('says why the server refused, and does nothing in Play or without a project', async () => {
    publishGame.mockImplementation(async () => { usePublishStore.setState({ publishError: 'Too big.' }); return null; });
    expect(await publishProject(GAME)).toEqual({ status: 'stopped', message: 'Nothing was published. Too big.' });
    vi.mocked(saveOpenProject).mockClear();
    useEditorStore.setState({ engineMode: 'paused' });
    expect(await publishProject(GAME)).toMatchObject({ message: expect.stringContaining('Stop the game first') });
    useEditorStore.setState({ engineMode: 'edit', projectId: null });
    expect(await publishProject(GAME)).toMatchObject({ message: expect.stringContaining('Another project was opened') });
    expect(saveOpenProject).not.toHaveBeenCalled();
  });
});
