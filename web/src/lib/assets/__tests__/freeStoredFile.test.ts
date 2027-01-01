// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ID = '0b9f3a52-6d0c-4b1e-9c0e-000000000003';
const mocks = vi.hoisted(() => ({
  open: vi.fn(), scenes: vi.fn(), checkpoints: vi.fn(), copy: vi.fn(), prefabs: vi.fn(), cloud: vi.fn(), kept: vi.fn(),
}));
vi.mock('@/lib/toast', () => ({ showInfo: vi.fn(), showPersistentError: vi.fn() }));
vi.mock('@/stores/editorStore', () => ({ useEditorStore: { getState: vi.fn() } }));
vi.mock('@/stores/slices/sceneSlice', () => ({ requestSceneExport: vi.fn() }));
vi.mock('@/lib/scenes/checkpointRecovery', () => ({ captureCheckpointScene: mocks.open }));
vi.mock('@/lib/scenes/sceneManager', () => ({ loadProjectScenes: mocks.scenes, listCheckpoints: mocks.checkpoints }));
vi.mock('@/lib/scenes/scenesOnlyHere', () => ({ readScenesOnlyHere: mocks.kept }));
vi.mock('@/lib/storage/autoSave', () => ({ loadAutoSaveEntry: mocks.copy }));
vi.mock('@/lib/prefabs/prefabStore', () => ({ listAllPrefabs: mocks.prefabs }));
vi.mock('@/lib/projects/cloudScenes', () => ({ cloudSession: mocks.cloud }));

import { showPersistentError } from '@/lib/toast';
import { freeStoredFile } from '../freeStoredFile';
import { useProjectAssets } from '../projectAssets';

const using = { entities: [{ materialData: { baseColorTexture: ID } }], assets: { [ID]: {} } };
/** Lists the file, as every scene that ever had it does, and does not use it. */
const listing = { entities: [], assets: { [ID]: { id: ID } } };
const entry = (name: string, data: unknown) => ({ id: name, name, data }) as never;
const ask = vi.fn();
/** Storage that cannot be read: it is empty for whoever does not ask for the error. */
const unreadable = (empty: unknown) => (...args: unknown[]) => {
  if (args.at(-1) !== 'throw') return empty;
  throw new Error('unreadable');
};
const fetchMock = vi.fn();
const free = () => freeStoredFile(ID, 'wood.png', ask);

describe('freeStoredFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ask.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', fetchMock.mockResolvedValue(new Response('{}')));
    useProjectAssets.setState({ projectId: 'p1', stored: new Set([ID]), uploading: new Set() });
    mocks.kept.mockReturnValue([]);
    mocks.open.mockResolvedValue(listing);
    mocks.scenes.mockReturnValue({ scenes: [entry('Level 1', listing), entry('Level 2', null)] });
    mocks.checkpoints.mockReturnValue([]);
    mocks.copy.mockResolvedValue(null);
    mocks.prefabs.mockReturnValue([]);
    mocks.cloud.mockReturnValue({ complete: true });
  });

  it('deletes a file that nothing uses, without a question', async () => {
    expect(await free()).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`/api/projects/p1/assets/${ID}`, { method: 'DELETE' });
    expect(useProjectAssets.getState().stored.size).toBe(0);
  });

  it.each<[string, () => void, string]>([
    ['the open scene', () => mocks.open.mockResolvedValue(using), 'the open scene'],
    ['another scene', () => mocks.scenes.mockReturnValue({ scenes: [entry('Level 2', using)] }), 'the saved scene "Level 2"'],
    ['a version kept apart', () => mocks.kept.mockReturnValue([entry('Cave', using)]), 'the version of "Cave" that is only in this browser'],
    ['a checkpoint', () => mocks.checkpoints.mockReturnValue([{ label: 'Before', snapshot: { scenes: [entry('A', using)] } }]), 'the checkpoint "Before"'],
    ['a prefab', () => mocks.prefabs.mockReturnValue([{ name: 'Crate', snapshot: using.entities[0] }]), 'the prefab "Crate"'],
    ['the recovery copy', () => mocks.copy.mockResolvedValue({ sceneJson: JSON.stringify(using) }), 'the recovery copy'],
    ['a scene that could not be read', () => mocks.open.mockRejectedValue(new Error('no engine')), 'the open scene, perhaps'],
    ['a list that could not be read', () => mocks.scenes.mockImplementation(() => { throw new Error('elsewhere'); }), 'the other scenes, perhaps'],
    ['checkpoints that could not be read', () => mocks.checkpoints.mockImplementation(unreadable([])), 'the checkpoints, perhaps'],
    ['prefabs that could not be read', () => mocks.prefabs.mockImplementation(unreadable([])), 'the prefabs, perhaps'],
    ['a recovery copy that could not be read', () => mocks.copy.mockImplementation(async (...args) => unreadable(null)(...args)), 'the recovery copy, perhaps'],
    ['a recovery copy that is damaged', () => mocks.copy.mockResolvedValue({ sceneJson: '{' }), 'the recovery copy, perhaps'],
    ['versions kept apart that could not be read', () => mocks.kept.mockImplementation(unreadable([])), 'versions of scenes that are only in this browser, perhaps'],
    ['scenes that were not loaded', () => mocks.cloud.mockReturnValue({ complete: false }), 'scenes that are not in this browser'],
  ])('names %s and asks first', async (_name, arrange, place) => {
    arrange();
    ask.mockResolvedValueOnce(false);
    expect(await free()).toBe(false);
    expect(ask).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`"wood.png" is still used in ${place}`));
    expect(fetchMock).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce(true);
    expect(await free()).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('keeps the file in the list when the server does not delete it', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 500 }));
    expect(await free()).toBe(false);
    expect(showPersistentError).toHaveBeenCalledOnce();
    expect(useProjectAssets.getState().stored.size).toBe(1);
  });

  it('deletes nothing in a project that was opened while the question was up', async () => {
    mocks.open.mockResolvedValue(using);
    ask.mockImplementation(async () => { useProjectAssets.setState({ projectId: 'p2' }); return true; });
    expect(await free()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('has nothing to do for a file that is not stored', async () => {
    useProjectAssets.setState({ stored: new Set() });
    expect(await free()).toBe(true);
    expect(mocks.open).not.toHaveBeenCalled();
  });
});
