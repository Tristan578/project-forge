// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { useEditorStore, AssetMetadata } from '@/stores/editorStore';

vi.mock('@/lib/toast', () => ({
  showError: vi.fn(), showInfo: vi.fn(), showPersistentError: vi.fn(), dismissToast: vi.fn(), showSuccess: vi.fn(),
}));

type Assets = typeof import('../projectAssets');
let assets: Assets;
let toast: typeof import('@/lib/toast');
let current: typeof useEditorStore;

const PROJECT = 'project-1';
const restoreAsset = vi.fn();
const importAudio = vi.fn();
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

const listed = (assetId: string, over = {}) => ({
  assetId, kind: 'texture', name: `${assetId}.png`, byteSize: 5, url: `https://bucket.test/${assetId}`, ...over,
});
const meta = (id: string, over: Partial<AssetMetadata> = {}): AssetMetadata => ({
  id, name: `${id}.png`, kind: 'texture', fileSize: 5, source: { type: 'upload', filename: `${id}.png` }, ...over,
});
const png = () => new File(['bytes'], 'wood.png', { type: 'image/png' });
const state = () => assets.useProjectAssets.getState();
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
  toast = await import('@/lib/toast');
  const { useEditorStore: store } = await import('@/stores/editorStore');
  store.setState({ assetRegistry: {}, restoreAsset, importAudio, requestAssetList: vi.fn() });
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
    assets.useProjectAssets.setState({ failedUploads: { b: { name: 'b.png', reason: 'no' } } });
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
    assets.importProjectFile(png(), 'texture', send);
    const id = (send.mock.calls[0] as unknown as [string])[0];
    expect(state().uploading).toEqual(new Set([id]));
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
    assets.importProjectFile(png(), 'texture', () => ({ success: false, error: 'no' }));
    expect(state().uploading.size).toBe(0);
  });

  it('keeps a failed file for a retry, with the reason from the server', async () => {
    await open();
    server.complete = () => answer(422, { code: 'ASSET_REFUSED', error: 'The image is damaged.' });
    assets.importProjectFile(png(), 'texture', () => ({ success: true }));
    await assets.uploadsSettled();
    expect(Object.values(state().failedUploads)).toEqual([{ name: 'wood.png', reason: 'The image is damaged.' }]);
    expect(toast.showPersistentError).toHaveBeenCalledWith(
      '"wood.png" is not stored with your project: The image is damaged.', expect.anything());
    server.complete = healthy.complete;
    assets.retryUploads();
    await assets.uploadsSettled();
    expect(state().failedUploads).toEqual({});
    expect(state().stored.size).toBe(1);
  });

  it('waits while the server checks other files, or has had many requests', async () => {
    await open();
    let tries = 0;
    server.complete = () => ((tries += 1) < 3 ? answer(429, { code: ['UPLOAD_BUSY', 'RATE_LIMITED'][tries - 1] }) : healthy.complete());
    assets.importProjectFile(png(), 'texture', () => ({ success: true }));
    await assets.uploadsSettled();
    expect(tries).toBe(3);
    expect(state().stored.size).toBe(1);
  }, 10_000);

  it('drops a failed file that is deleted from the scene, also while it is sent', async () => {
    await open();
    server.complete = () => answer(422, { code: 'ASSET_REFUSED', error: 'No.' });
    const ids: string[] = [];
    const importOne = () => assets.importProjectFile(png(), 'texture', (id) => { ids.push(id!); return { success: true }; });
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

  it('deletes the stored copy of a file which was deleted while it was sent, or says that it could not', async () => {
    await open();
    let id = '';
    const importAndDelete = async () => {
      assets.importProjectFile(png(), 'texture', (given) => { id = given!; return { success: true }; });
      assets.forgetAsset(id);
      await assets.uploadsSettled();
    };
    fetchMock.mockImplementation(async (url, init) => (init?.method === 'DELETE' ? answer(200) : respond(url, init)));
    await importAndDelete();
    expect(fetchMock).toHaveBeenLastCalledWith(`/api/projects/${PROJECT}/assets/${id}`, { method: 'DELETE' });
    await vi.waitFor(() => expect(state().stored.size).toBe(0));
    expect(toast.showInfo).not.toHaveBeenCalled();

    fetchMock.mockImplementation(async (url, init) => (init?.method === 'DELETE' ? answer(500) : respond(url, init)));
    await importAndDelete();
    await vi.waitFor(() => expect(toast.showInfo).toHaveBeenCalledExactlyOnceWith(assets.STILL_STORED_NOTICE));
    expect(state().stored).toEqual(new Set([id]));
  });

  it('does not take the end of an upload for the list', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementationOnce(async () => { await held; return server.list(); });
    server.list = () => answer(200, { assets: [listed('a')] });
    scene(meta('a'));
    assets.openProjectAssets(PROJECT);
    assets.projectSceneLoaded();
    assets.importProjectFile(png(), 'texture', () => ({ success: true }));
    await assets.uploadsSettled();
    expect(state().storage).toBe('on');
    expect(assets.filesNotStored()).toEqual([]);
    release();
    await idle();
    scene(meta('a'), meta('b'));
    expect(assets.filesNotStored().map((file) => file.id)).toEqual(['b']);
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
    for (let i = 0; i < 12; i += 1) assets.importProjectFile(png(), 'texture', () => ({ success: true }));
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
    assets.importProjectFile(png(), 'texture', send);
    assets.importProjectFile(png(), 'texture', send);
    expect(send.mock.calls).toEqual([[undefined], [undefined]]);
    expect(toast.showInfo).toHaveBeenCalledExactlyOnceWith('Files you import here will not survive a reload.');
    expect(state().uploading.size).toBe(0);
  });

  it('learns it from an upload that comes before the list', async () => {
    server.begin = OFF;
    assets.openProjectAssets(PROJECT);
    assets.importProjectFile(png(), 'texture', () => ({ success: true }));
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
    await assets.importAgain('old', png());
    expect(restoreAsset).toHaveBeenCalledWith('old', 'texture', 'data:image/png;base64,Ynl0ZXM=');
    await assets.uploadsSettled();
    expect(assets.filesNotStored().map(({ id }) => id)).toEqual(['sound']);
    await assets.importAgain('sound', new File(['bytes'], 'other.wav'));
    expect(importAudio).toHaveBeenCalledWith('Ynl0ZXM=', 'jump.wav', 'sound');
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
