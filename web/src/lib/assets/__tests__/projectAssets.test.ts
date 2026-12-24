// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { useEditorStore, AssetMetadata } from '@/stores/editorStore';

vi.mock('@/lib/toast', () => ({
  showError: vi.fn(), showInfo: vi.fn(), showPersistentError: vi.fn(), dismissToast: vi.fn(), showSuccess: vi.fn(),
}));

type Assets = typeof import('../projectAssets');
let assets: Assets;
let files: typeof import('../importFiles');
let toast: typeof import('@/lib/toast');
let current: typeof useEditorStore;

const PROJECT = 'project-1';
const restoreAsset = vi.fn();
const setTilesetImage = vi.fn();
const loadBuffer = vi.fn(async (_id: string, _data: ArrayBuffer) => {});
const releaseBuffer = vi.fn();
const createInstance = vi.fn();
vi.mock('@/lib/audio/audioManager', () => ({ audioManager: { loadBuffer, createInstance, destroyInstance: vi.fn(), releaseBuffer: (id: string) => releaseBuffer(id) } }));
const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const OFF = () => answer(503, { code: 'ASSET_STORAGE_UNAVAILABLE' });

/** A server and a bucket. A test replaces one answer to make something fail. */
const server = {
  list: () => answer(200, { assets: [] as unknown[] }),
  begin: () => answer(200, { status: 'upload', uploadId: 'up-1', upload: { url: 'https://bucket.test/put', headers: { 'if-none-match': '*' } } }),
  put: (): Response => new Response(null, { status: 200 }),
  complete: () => answer(200, { status: 'stored' }),
  get: (_url: string): Response => new Response('bytes', { headers: { 'Content-Type': 'image/png' } }),
};
const healthy = { ...server };
const respond = async (input: string, init?: RequestInit) => {
  if (input.includes('bucket.test')) return init?.method === 'PUT' ? server.put() : server.get(input);
  if (input.includes('/uploads/')) return server.complete();
  return init?.method === 'POST' ? server.begin() : server.list();
};
const fetchMock = vi.fn(respond);

const randomId = () => crypto.randomUUID();
const listed = (assetId: string, over = {}) => ({
  assetId, kind: 'texture', name: `${assetId}.png`, byteSize: 5, url: `https://bucket.test/${assetId}`, ...over,
});
const meta = (id: string, over: Partial<AssetMetadata> = {}): AssetMetadata => ({
  id, name: `${id}.png`, kind: 'texture', fileSize: 5, source: { type: 'upload', filename: `${id}.png` }, ...over,
});
const png = () => new File(['bytes'], 'wood.png', { type: 'image/png' });
const DATA = 'data:image/png;base64,Ynl0ZXM=';
/** Import an image the way every caller does. `send` stands for the engine. */
const importPng = (send: () => { success: boolean; error?: string }) => files.importTexture(
  { loadTexture: send } as never, { name: 'wood.png', data: DATA }, 'crate', 'sprite',
);
const state = () => assets.useProjectAssets.getState();
const key = (id: string, project = PROJECT) => assets.uploadKey(project, id);
const idIn = (uploadKey: string) => uploadKey.split('/')[1];
const retryAll = () => assets.retryUploads(Object.keys(state().failedUploads));
const idle = () => vi.waitFor(() => expect(state().restoring).toBeNull());

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  fetchMock.mockReset().mockImplementation(respond);
  Object.assign(server, healthy);
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  restoreAsset.mockReturnValue({ success: true });
  assets = await import('../projectAssets');
  files = await import('../importFiles');
  toast = await import('@/lib/toast');
  const { useEditorStore: store } = await import('@/stores/editorStore');
  setTilesetImage.mockImplementation((id: string, data: string) =>
    store.setState((s) => ({ tilesetImages: { ...s.tilesetImages, [id]: data } })));
  store.setState({ assetRegistry: {}, tilesets: {}, tilesetImages: {}, entityAudio: {}, restoreAsset, setTilesetImage, requestAssetList: vi.fn() });
  current = store;
});
afterEach(() => vi.unstubAllGlobals());
const scene = (...items: AssetMetadata[]) =>
  current.setState({ assetRegistry: Object.fromEntries(items.map((item) => [item.id, item])) });

async function open(): Promise<void> {
  assets.openProjectAssets(PROJECT);
  assets.projectSceneLoaded();
  await idle();
}

describe('opening a project', () => {
  it('gives every stored file to the engine under its id, once', async () => {
    server.list = () => answer(200, { assets: [listed('a'), listed('b', { kind: 'data_texture' })] });
    assets.openProjectAssets(PROJECT);
    expect(fetchMock).not.toHaveBeenCalled();
    assets.projectSceneLoaded();
    assets.projectSceneLoaded();
    await idle();
    // They arrive in any order.
    expect(restoreAsset.mock.calls.sort(([a], [b]) => String(a).localeCompare(String(b)))).toEqual([
      ['a', 'texture', 'data:image/png;base64,Ynl0ZXM='], ['b', 'data_texture', 'data:image/png;base64,Ynl0ZXM='],
    ]);
    expect(state()).toMatchObject({ storage: 'on', stored: new Set(['a', 'b']) });
  });

  it('starts with the files of the open scene, and takes large ones alone', async () => {
    scene(meta('c'));
    server.list = () => answer(200, { assets: [listed('big', { byteSize: 20 * 1024 * 1024 }), listed('b'), listed('c')] });
    await open();
    const order = fetchMock.mock.calls.map(([url]) => url).filter((url) => url.includes('bucket'));
    expect(order.map((url) => url.split('/').pop())).toEqual(['c', 'b', 'big']);
  });

  it('asks for a new address once when one has expired', async () => {
    let lists = 0;
    server.list = () => answer(200, { assets: [listed('a', { url: `https://bucket.test/${(lists += 1)}` })] });
    server.get = (url) => {
      if (url.endsWith('/1')) throw new TypeError('Failed to fetch');
      return healthy.get(url);
    };
    await open();
    expect(restoreAsset).toHaveBeenCalledOnce();
    expect(state().failedRestores).toEqual({});
  });

  it('names a file that fails, and tries it again', async () => {
    server.list = () => answer(200, { assets: [listed('a'), listed('b')] });
    server.get = (url) => (url.endsWith('/a') ? new Response(null, { status: 500 }) : healthy.get(url));
    await open();
    expect(state().failedRestores).toEqual({ a: { name: 'a.png', reason: 'the storage answered 500' } });
    assets.assetPresent('b');
    server.get = healthy.get;
    await assets.restoreFiles();
    expect(state().failedRestores).toEqual({});
    expect(restoreAsset.mock.calls.map(([id]) => id)).toEqual(['b', 'a']);
  });

  it('gives sounds to the browser, and to the entities that wait for them', async () => {
    const byId = randomId();
    current.setState({ entityAudio: { door: { assetId: byId }, lamp: { assetId: 'sfx-creak' } } as never });
    server.list = () => answer(200, { assets: [listed(byId, { kind: 'audio', name: 'sfx-creak' })] });
    await open();
    expect(loadBuffer).toHaveBeenCalledExactlyOnceWith(byId, expect.any(ArrayBuffer));
    expect(restoreAsset).not.toHaveBeenCalled();
    // `lamp` is from a scene that named sounds by file name.
    expect(createInstance.mock.calls.map(([entity, asset]) => [entity, asset])).toEqual([['door', byId], ['lamp', byId]]);
    expect(state().present).toEqual(new Set([byId]));
  });

  it('says so when the browser cannot play a sound', async () => {
    loadBuffer.mockRejectedValueOnce(new Error('decode failed'));
    server.list = () => answer(200, { assets: [listed('a', { kind: 'audio' })] });
    await open();
    expect(state().failedRestores).toEqual({ a: { name: 'a.png', reason: 'the browser cannot play it' } });
  });

  it('gives the tileset panel its image, also for a scene opened later', async () => {
    const [first, second] = [randomId(), randomId()];
    const tileset = (assetId: string) => ({ [assetId]: { assetId, name: 'Dungeon' } });
    current.setState({ tilesets: tileset(first) as never });
    server.list = () => answer(200, { assets: [listed(first), listed(second)] });
    await open();
    expect(setTilesetImage.mock.calls).toEqual([[first, DATA]]);
    current.setState({ tilesets: tileset(second) as never });
    assets.projectSceneLoaded();
    await vi.waitFor(() => expect(setTilesetImage).toHaveBeenLastCalledWith(second, DATA));
    expect(restoreAsset).toHaveBeenCalledTimes(2);
  });

  it('drops what arrives for a project that is no longer open', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.list = () => answer(200, { assets: [listed('a')] });
    fetchMock.mockImplementationOnce(async () => server.list())
      .mockImplementationOnce(async () => { await held; return healthy.get(''); });
    assets.openProjectAssets(PROJECT);
    assets.projectSceneLoaded();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    server.list = healthy.list;
    assets.openProjectAssets('project-2');
    await idle();
    const answered = fetchMock.mock.results[1].value;
    release();
    await answered;
    // A second project opened and read in full leaves the first one time to do harm.
    assets.openProjectAssets('project-2b');
    assets.openProjectAssets('project-2');
    await idle();
    expect(restoreAsset).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ projectId: 'project-2', stored: new Set() });
  });

  it('does not say that files are missing when the list could not be read', async () => {
    server.list = () => answer(500);
    await open();
    expect(state()).toMatchObject({ listFailed: true, storage: 'unknown' });
    scene(meta('a'), meta('b'));
    expect(assets.filesNotStored()).toEqual([]);
    // Only what failed in this tab is known.
    assets.useProjectAssets.setState({ failedUploads: { [key('b')]: { name: 'b.png', reason: 'no', projectId: PROJECT, canRetry: true } } });
    expect(assets.filesNotStored().map(({ id }) => id)).toEqual(['b']);
  });

  it('does not take an answer about the last project for one about this one', async () => {
    server.list = () => answer(200, { assets: [listed('a')] });
    await open();
    server.list = healthy.list;
    assets.openProjectAssets('project-2');
    await idle();
    // The engine answers late. A remix has the ids of its original.
    assets.assetPresent('a');
    assets.restoreFailed('a', 'no');
    assets.modelUnusable('a', 'no', 'a.glb');
    expect(state()).toMatchObject({ present: new Set(), failedRestores: {}, unusable: {} });
    server.list = () => answer(200, { assets: [listed('a')] });
    await assets.restoreFiles();
    assets.assetPresent('a');
    expect(state().present).toEqual(new Set(['a']));
  });

  it('does not let a remix play a sound of its original that it lacks', async () => {
    server.list = () => answer(200, { assets: [listed('a', { kind: 'audio', name: 'a.wav' })] });
    await open();
    expect(loadBuffer).toHaveBeenCalledWith('a', expect.any(ArrayBuffer));
    server.list = healthy.list;
    assets.openProjectAssets('project-2');
    expect(releaseBuffer).toHaveBeenCalledWith('a');
    await idle();

    // The same when the other project is opened while the sound is decoded.
    releaseBuffer.mockClear();
    let decoded = () => {};
    loadBuffer.mockImplementationOnce(() => new Promise<void>((resolve) => { decoded = resolve; }));
    server.list = () => answer(200, { assets: [listed('b', { kind: 'audio', name: 'b.wav' })] });
    assets.openProjectAssets('project-3');
    await vi.waitFor(() => expect(loadBuffer).toHaveBeenLastCalledWith('b', expect.any(ArrayBuffer)));
    server.list = healthy.list;
    assets.openProjectAssets('project-4');
    decoded();
    await vi.waitFor(() => expect(releaseBuffer).toHaveBeenCalledWith('b'));
    expect(state().present).toEqual(new Set());
  });

  it('keeps the sounds when what is open becomes a project', () => {
    assets.assetPresent('a');
    assets.openProjectAssets(PROJECT);
    expect(releaseBuffer).not.toHaveBeenCalled();
  });

  it('still names a model that cannot be shown after another try', async () => {
    server.list = () => answer(200, { assets: [listed('a', { kind: 'model', name: 'a.glb' })] });
    await open();
    assets.assetPresent('a');
    assets.modelUnusable('a', 'It needs an extension.', 'a.glb');
    await assets.restoreFiles();
    expect(state().unusable).toEqual({ a: { name: 'a.glb', reason: 'It needs an extension.' } });
    assets.forgetAsset('a');
    expect(state().unusable).toEqual({});
  });
});

describe('importing', () => {
  it('imports at once, and stores the file under the same id', async () => {
    await open();
    const send = vi.fn(() => ({ success: true }));
    importPng(send);
    const id = (send.mock.calls[0] as unknown as string[])[4];
    expect(send).toHaveBeenCalledWith(DATA, 'wood.png', 'crate', 'sprite', id);
    expect(state().uploading).toEqual(new Set([key(id)]));
    expect(assets.hasUnfinishedUploads()).toBe(true);
    await assets.uploadsSettled();
    expect(state().stored).toEqual(new Set([id]));
    expect(assets.hasUnfinishedUploads()).toBe(false);
    const [, begin] = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(begin!.body as string)).toEqual({
      assetId: id, kind: 'texture', name: 'wood.png', contentType: 'image/png', byteSize: 5,
      sha256: '277089d91c0bdf4f2e6862ba7e4a07605119431f5d13f726dd352b06f1b206a9',
    });
  });

  it('does not store what the engine refused', async () => {
    await open();
    expect(importPng(() => ({ success: false, error: 'no' }))).toMatchObject({ success: false, error: 'no' });
    expect(state().uploading.size).toBe(0);
  });

  it('keeps a failed file for a retry, with the reason from the server', async () => {
    await open();
    server.complete = () => answer(422, { code: 'ASSET_REFUSED', error: 'The image is damaged.' });
    importPng(() => ({ success: true }));
    await assets.uploadsSettled();
    expect(Object.values(state().failedUploads)).toEqual([{ name: 'wood.png', reason: 'The image is damaged.', projectId: PROJECT, canRetry: true }]);
    expect(toast.showPersistentError).toHaveBeenCalledWith(
      '"wood.png" is not stored with your project: The image is damaged. It stays in this tab. You can retry or download it in the Assets panel.',
      expect.anything());
    server.complete = healthy.complete;
    retryAll();
    await assets.uploadsSettled();
    expect(state().failedUploads).toEqual({});
    expect(state().stored.size).toBe(1);
  });

  it('waits while the server checks other files, or has had many requests', async () => {
    await open();
    let tries = 0;
    server.complete = () => ((tries += 1) < 3 ? answer(429, { code: ['UPLOAD_BUSY', 'RATE_LIMITED'][tries - 1] }) : healthy.complete());
    importPng(() => ({ success: true }));
    await assets.uploadsSettled();
    expect(tries).toBe(3);
    expect(state().stored.size).toBe(1);
  }, 10_000);

  it('drops a failed file that is deleted from the scene, also while it is sent', async () => {
    await open();
    server.complete = () => answer(422, { code: 'ASSET_REFUSED', error: 'No.' });
    const ids: string[] = [];
    const importOne = () => {
      importPng(() => ({ success: true }));
      ids.push(idIn([...state().uploading].at(-1)!));
    };
    importOne();
    await assets.uploadsSettled();
    expect(assets.hasUnfinishedUploads()).toBe(true);
    assets.forgetAsset(ids[0]);
    expect(assets.hasUnfinishedUploads()).toBe(false);
    importOne();
    assets.forgetAsset(ids[1]);
    await assets.uploadsSettled();
    expect(assets.hasUnfinishedUploads()).toBe(false);
    expect(toast.showPersistentError).toHaveBeenCalledOnce();
  });

  it('says that a file which was deleted while it was sent is stored after all', async () => {
    await open();
    importPng(() => ({ success: true }));
    const id = idIn([...state().uploading][0]);
    assets.forgetAsset(id);
    await assets.uploadsSettled();
    expect(state().stored).toEqual(new Set([id]));
    expect(toast.showInfo).toHaveBeenCalledExactlyOnceWith(assets.STILL_STORED_NOTICE);
  });

  it('does not take the end of an upload for the list', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementationOnce(async () => { await held; return server.list(); });
    server.list = () => answer(200, { assets: [listed('a')] });
    scene(meta('a'));
    assets.openProjectAssets(PROJECT);
    assets.projectSceneLoaded();
    importPng(() => ({ success: true }));
    await assets.uploadsSettled();
    expect(state().storage).toBe('on');
    expect(assets.filesNotStored()).toEqual([]);
    release();
    await idle();
    scene(meta('a'), meta('b'));
    expect(assets.filesNotStored().map((file) => file.id)).toEqual(['b']);
  });

  // A generated file was paid for, and is nowhere but in this tab.
  it('does not lose a file that found no room, whatever is opened next', async () => {
    await open();
    const usage = { usedBytes: 500, limitBytes: 500 };
    server.begin = () => answer(403, { code: 'STORAGE_LIMIT', error: 'Your plan is full.', details: usage });
    importPng(() => ({ success: true }));
    await assets.uploadsSettled();
    expect(state().usage).toEqual(usage);
    const [id] = Object.keys(state().failedUploads);

    assets.closeProjectAssets();
    expect(assets.hasUnfinishedUploads()).toBe(true);
    assets.openProjectAssets('project-2');
    expect(state().failedUploads[id]).toEqual({ name: 'wood.png', reason: 'Your plan is full.', projectId: PROJECT, canRetry: true });

    const click = vi.fn();
    const link = { click, href: '', download: '' };
    vi.stubGlobal('document', { createElement: () => link });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    assets.downloadUnstoredFile(id);
    expect(click).toHaveBeenCalledOnce();
    expect(link).toMatchObject({ href: 'blob:x', download: 'wood.png' });

    // It goes to the project it was made in.
    server.begin = healthy.begin;
    fetchMock.mockClear();
    retryAll();
    await assets.uploadsSettled();
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/projects/${PROJECT}/assets`);
    expect(assets.hasUnfinishedUploads()).toBe(false);
    expect(state().stored.size).toBe(0);
  });

  // A remix has the ids of its original.
  it('stores a file of this project while the last one stores another under the same id', async () => {
    await open();
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      if (input.startsWith(`/api/projects/${PROJECT}/`)) await held;
      return respond(input, init);
    });
    const file = { name: 'a.png', kind: 'texture', data: DATA } as const;
    assets.keepFile('a', file);
    assets.openProjectAssets('project-2');
    assets.keepFile('a', file);
    await vi.waitFor(() => expect(state().stored).toEqual(new Set(['a'])));
    expect(state().uploading).toEqual(new Set([key('a')]));
    release();
    await assets.uploadsSettled();
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain(`/api/projects/${PROJECT}/assets`);
    expect(assets.hasUnfinishedUploads()).toBe(false);
  });

  it.each([['on', () => healthy.complete()], ['off', () => healthy.complete()], ['on', () => answer(422, { error: 'No.' })]] as const)(
    'has a sky that was just imported, with storage %s', async (storage, complete) => {
      if (storage === 'off') server.list = OFF;
      server.complete = complete;
      await open();
      const { assetId } = files.importSky({ setCustomSkybox: () => ({ success: true }) }, { name: 'dawn.png', data: DATA });
      await assets.uploadsSettled();
      expect(state().present).toEqual(new Set([assetId]));
      expect(files.importSky({ setCustomSkybox: () => ({ success: false, error: 'no' }) }, { name: 'dawn.png', data: DATA }).success).toBe(false);
      expect(state().present.size).toBe(1);
    });

  it('keeps a generated sound that the engine refuses, for a download and not for a retry', async () => {
    await open();
    const setAudio = vi.fn();
    const sink = files.generatedAudioSink({ importAudio: () => ({ success: false, error: 'too long' }), setAudio } as never);
    const { attachGeneratedAudio } = await import('@/lib/generate/attachGeneratedAudio');
    expect(() => attachGeneratedAudio({ kind: 'sfx', prompt: 'boom', audioBase64: 'Ynl0ZXM=', entityId: 'crate', sink }))
      .toThrow('could not be imported: too long. You can download it in the Assets panel.');
    expect(setAudio).not.toHaveBeenCalled();
    expect(Object.values(state().failedUploads)).toEqual([
      { name: 'sfx-boom', reason: 'the editor could not use it: too long', projectId: PROJECT, canRetry: false }]);
    expect(assets.hasUnfinishedUploads()).toBe(true);
    const link = { click: vi.fn(), href: '', download: '' };
    vi.stubGlobal('document', { createElement: () => link });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    assets.downloadUnstoredFile(Object.keys(state().failedUploads)[0]);
    expect(link.click).toHaveBeenCalledOnce();
  });

  it.each([
    ['\x89PNG\r\n\x1a\n', '.png'], ['\xff\xd8\xff', '.jpg'], ['glTF', '.glb'], ['{"asset"', '.gltf'], ['RIFF', '.wav'],
    ['OggS', '.ogg'], ['fLaC', '.flac'], ['ID3', '.mp3'],
  ])('downloads a file without an ending that starts with %j as %s', async (start, ending) => {
    await open();
    assets.keepForDownload({ name: 'music-calm', kind: 'audio', data: btoa(`${start} and more`) }, 'no');
    const link = { click: vi.fn(), href: '', download: '' };
    vi.stubGlobal('document', { createElement: () => link });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    assets.downloadUnstoredFile(Object.keys(state().failedUploads)[0]);
    expect(link.download).toBe(`music-calm${ending}`);
  });

  it('knows how much of the plan is in use', async () => {
    server.list = () => answer(200, { assets: [], storage: { usedBytes: 100, limitBytes: 500 } });
    await open();
    importPng(() => ({ success: true }));
    await assets.uploadsSettled();
    expect(state().usage).toEqual({ usedBytes: 105, limitBytes: 500 });
  });

  it('sends a few files at a time', async () => {
    await open();
    let now = 0;
    let most = 0;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return input.includes('/uploads/') ? server.complete() : server.begin();
      most = Math.max(most, (now += 1));
      await gate;
      now -= 1;
      return server.put();
    });
    let openGate = () => {};
    const gate = new Promise<void>((resolve) => { openGate = resolve; });
    for (let i = 0; i < 12; i += 1) importPng(() => ({ success: true }));
    await vi.waitFor(() => expect(now).toBe(4));
    openGate();
    await assets.uploadsSettled();
    expect(state().stored.size).toBe(12);
    expect(most).toBe(4);
  });
});

describe('where files are not stored', () => {
  it('says so once, and still imports', async () => {
    server.list = OFF;
    await open();
    expect(state().storage).toBe('off');
    const send = vi.fn(() => ({ success: true }));
    importPng(send);
    importPng(send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(toast.showInfo).toHaveBeenCalledExactlyOnceWith('Files you import here will not survive a reload.');
    expect(state().uploading.size).toBe(0);
  });

  it('learns it from an upload that comes before the list', async () => {
    server.begin = OFF;
    assets.openProjectAssets(PROJECT);
    importPng(() => ({ success: true }));
    await assets.uploadsSettled();
    expect(state()).toMatchObject({ storage: 'off', failedUploads: {}, stored: new Set() });
    expect(toast.showInfo).toHaveBeenCalledOnce();
  });
});

describe('files from before they were stored', () => {
  it('come back under the id that the scene uses, and are stored', async () => {
    await open();
    scene(meta('old'), meta('sound', { kind: 'audio', name: 'jump.wav' }));
    expect(assets.filesNotStored().map(({ id }) => id)).toEqual(['old', 'sound']);
    await assets.importAgain({ id: 'old', name: 'old.png', kind: 'texture' }, png());
    expect(restoreAsset).toHaveBeenCalledWith('old', 'texture', 'data:image/png;base64,Ynl0ZXM=');
    await assets.uploadsSettled();
    expect(assets.filesNotStored().map(({ id }) => id)).toEqual(['sound']);
    await assets.importAgain({ id: 'sound', name: 'jump.wav', kind: 'audio' }, new File(['bytes'], 'other.wav'));
    expect(loadBuffer).toHaveBeenCalledWith('sound', expect.any(ArrayBuffer));
    await assets.uploadsSettled();
    expect(assets.filesNotStored()).toEqual([]);
  });

  it.each([['texture', true], ['skybox', false]] as const)('include a %s that no entity has', async (kind, isTileset) => {
    await open();
    const id = randomId();
    if (isTileset) current.setState({ tilesets: { [id]: { assetId: id, name: 'Dungeon' } } as never });
    await assets.importAgain({ id, name: 'Dungeon', kind }, png());
    expect(restoreAsset).toHaveBeenCalledWith(id, kind, DATA);
    expect(setTilesetImage.mock.calls).toEqual(isTileset ? [[id, DATA]] : []);
    await assets.uploadsSettled();
    expect(state().stored).toEqual(new Set([id]));
  });

  it('include the images of tilesets and the sky, which the engine does not list', () => {
    const [tiles, sky] = [randomId(), randomId()];
    const environment = current.getState().environment;
    current.setState({
      tilesets: { [tiles]: { assetId: tiles, name: 'Dungeon' }, tileset_1: { assetId: 'tileset_1', name: 'Old' } } as never,
      environment: { ...environment, skyboxAssetId: sky },
    });
    expect(assets.sceneFiles(current.getState())).toEqual([
      { id: tiles, name: 'Dungeon', kind: 'texture' }, { id: sky, name: 'Sky image', kind: 'skybox' },
    ]);
  });

  it('are told of once', async () => {
    await open();
    expect(assets.shouldTellNotStored([{ id: 'a' }])).toBe(true);
    expect(assets.shouldTellNotStored([{ id: 'a' }])).toBe(false);
    expect(assets.shouldTellNotStored([{ id: 'a' }, { id: 'b' }])).toBe(true);
  });

  it('are named after a save', () => {
    const files = ['a', 'b', 'c', 'd'].map((name) => ({ name }));
    expect(assets.filesNotStoredMessage(files.slice(0, 1))).toBe('Your scene is saved, but one file is not: "a". It will be missing when you reopen it.');
    expect(assets.filesNotStoredMessage(files)).toBe('Your scene is saved, but 4 files are not: "a", "b", "c" and 1 more. They will be missing when you reopen it.');
  });
});
