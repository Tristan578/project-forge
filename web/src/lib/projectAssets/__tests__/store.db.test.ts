// @vitest-environment node
// Real Postgres (PGlite) and an in-memory bucket.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHarness, seedUser, type SeededUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';

vi.mock('server-only', () => ({}));

const state = vi.hoisted(() => ({
  harness: null as unknown as TestHarness,
  bucket: new Map<string, Uint8Array>(),
  failDeletes: false,
  failCopies: false,
  /** Called before a file is read. */
  reading: null as ((key: string) => Promise<void> | void) | null,
}));

vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  getNeonSql: () => state.harness.neonSql,
  queryWithResilience: (run: () => Promise<unknown>) => run(),
}));
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock('@/lib/storage/r2', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/storage/r2')>(),
  presignUpload: async (key: string) => ({ url: `https://bucket.test/${key}`, headers: {} }),
  getSignedDownloadUrl: async (key: string) => `https://bucket.test/${key}`,
  readFileFromR2: async (key: string) => {
    await state.reading?.(key);
    const bytes = state.bucket.get(key);
    return bytes ? { bytes, etag: 'etag' } : null;
  },
  emptyInR2: async (key: string) => {
    if (state.failDeletes) throw new Error('down');
    state.bucket.set(key, new Uint8Array(0));
  },
  copyInR2: async (from: string, to: string) => {
    if (state.failCopies) throw new Error('timed out');
    state.bucket.set(to, state.bucket.get(from)!);
  },
  deleteManyFromR2: async (keys: string[]) => {
    if (state.failDeletes) return { requested: keys.length, deleted: 0, failedKeys: keys, errors: ['down'] };
    keys.forEach((key) => state.bucket.delete(key));
    return { requested: keys.length, deleted: keys.length, failedKeys: [], errors: [] };
  },
}));

import { PROJECT_ASSET_LIMITS } from '@/lib/config/projectAssets';
import { AssetRefusedError } from '../inspect';
import { beginAssetUpload, completeAssetUpload, deleteProjectAsset, listProjectAssets, releaseAssetBlobs, type NewAsset } from '../store';
import { deleteUserAccount } from '@/lib/auth/user-service';
import { deleteProject } from '@/lib/projects/service';
import { png } from './files';

const sql = () => state.harness.neonSql;
/** Objects that hold something. */
const objects = () => [...state.bucket.values()].filter(({ length }) => length > 0).length;
let ana: SeededUser;
let ben: SeededUser;

async function seedProject(user: SeededUser): Promise<string> {
  const id = randomUUID();
  await sql()`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${id}, ${user.id}, 'Game', '{}'::jsonb)`;
  return id;
}
const describeFile = (bytes: Uint8Array, over: Partial<NewAsset> = {}): NewAsset => ({
  assetId: randomUUID(), kind: 'texture', name: 'wood.png', contentType: 'image/png',
  byteSize: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), ...over,
});

/** The whole path of one file, as the editor takes it. */
async function store(user: SeededUser, projectId: string, bytes: Uint8Array): Promise<string> {
  const asset = describeFile(bytes);
  const begun = await beginAssetUpload(user, projectId, asset);
  if (begun.status === 'upload') {
    state.bucket.set(`uploads/${begun.uploadId}`, bytes);
    expect(await completeAssetUpload(user.id, projectId, begun.uploadId)).toBe('stored');
  } else {
    expect(begun.status).toBe('stored');
  }
  return asset.assetId;
}
const blobs = () => sql()`SELECT * FROM asset_blobs`;

beforeAll(async () => { state.harness = await createTestHarness(); });
afterAll(async () => { await state.harness.close(); });
beforeEach(async () => {
  await state.harness.truncateAll();
  state.bucket.clear();
  state.reading = null;
  state.failCopies = false;
  state.failDeletes = false;
  ana = await seedUser(sql());
  ben = await seedUser(sql());
});

describe('storing a file', () => {
  it('keeps the checked bytes under the id that the scene uses', async () => {
    const project = await seedProject(ana);
    const id = await store(ana, project, png(4, 4));
    const listed = await listProjectAssets(ana.id, project);
    expect(listed).toEqual([{
      assetId: id, kind: 'texture', name: 'wood.png', byteSize: png(4, 4).length, url: expect.any(String),
    }]);
    // Only the checked copy is left. An empty object keeps the signed address from taking
    // another file.
    expect(objects()).toBe(1);
    expect(state.bucket.get(new URL(listed![0].url).pathname.slice(1))).toEqual(png(4, 4));
    expect(await sql()`SELECT 1 FROM asset_uploads`).toHaveLength(0);
  });

  it('holds the same content once, and never offers it to someone who only knows its hash', async () => {
    const [mine, second, theirs] = [await seedProject(ana), await seedProject(ana), await seedProject(ben)];
    await store(ana, mine, png(4, 4));
    expect((await beginAssetUpload(ana, second, describeFile(png(4, 4)))).status).toBe('stored');
    expect((await beginAssetUpload(ben, theirs, describeFile(png(4, 4)))).status).toBe('upload');
    await store(ben, theirs, png(4, 4));
    expect(await blobs()).toHaveLength(1);
    expect(objects()).toBe(1);
  });

  it('does not store an image as a model by naming content already stored', async () => {
    const project = await seedProject(ana);
    await store(ana, project, png(4, 4));
    expect((await beginAssetUpload(ana, project, describeFile(png(4, 4), { kind: 'model' }))).status).toBe('upload');
  });

  it.each([
    ['other bytes than announced', png(4, 4), png(5, 5)],
    ['a file that is not an image', new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])],
  ])('refuses %s, and keeps nothing', async (_name, announced, sent) => {
    const project = await seedProject(ana);
    const begun = await beginAssetUpload(ana, project, describeFile(announced));
    if (begun.status !== 'upload') throw new Error(begun.status);
    state.bucket.set(`uploads/${begun.uploadId}`, sent);
    await expect(completeAssetUpload(ana.id, project, begun.uploadId)).rejects.toThrow(AssetRefusedError);
    expect(objects()).toBe(0);
    expect(await blobs()).toHaveLength(0);
    expect(await sql()`SELECT 1 FROM asset_uploads`).toHaveLength(0);
  });

  it('answers as if the project did not exist when it is not theirs', async () => {
    const project = await seedProject(ana);
    expect(await beginAssetUpload(ben, project, describeFile(png(4, 4)))).toEqual({ status: 'not_found' });
    expect(await listProjectAssets(ben.id, project)).toBeNull();
    const begun = await beginAssetUpload(ana, project, describeFile(png(4, 4)));
    if (begun.status !== 'upload') throw new Error(begun.status);
    expect(await completeAssetUpload(ben.id, project, begun.uploadId)).toBe('not_found');
  });
});

describe('limits', () => {
  const MB = 1024 * 1024;
  const claim = (byteSize: number) => describeFile(png(1, 1), { byteSize, sha256: randomUUID().replaceAll('-', '').repeat(2) });

  it('counts uploads in progress, until they expire', async () => {
    const project = await seedProject(ana);
    for (let i = 0; i < 10; i += 1) {
      expect((await beginAssetUpload(ana, project, claim(50 * MB))).status).toBe('upload');
    }
    expect(await beginAssetUpload(ana, project, claim(1))).toEqual({
      status: 'over_quota', usedBytes: 500 * MB, limitBytes: 500 * MB,
    });
    await sql()`UPDATE asset_uploads SET expires_at = now() - interval '1 second'`;
    expect((await beginAssetUpload(ana, project, claim(1))).status).toBe('upload');
  });

  it('counts a file that is tried again once', async () => {
    const project = await seedProject(ana);
    const file = claim(50 * MB);
    for (let i = 0; i < 11; i += 1) {
      expect((await beginAssetUpload(ana, project, file)).status).toBe('upload');
    }
  });

  it('counts a replaced upload until its object is empty', async () => {
    const project = await seedProject(ana);
    const first = claim(50 * MB);
    const begun = await beginAssetUpload(ana, project, first);
    if (begun.status !== 'upload') throw new Error(begun.status);
    state.bucket.set(`uploads/${begun.uploadId}`, png(4, 4));
    const again = () => beginAssetUpload(ana, project, { ...claim(460 * MB), assetId: first.assetId });

    // The signed address of the first one still works, and accepts nothing over an object.
    state.failDeletes = true;
    expect(await again()).toMatchObject({ status: 'over_quota', usedBytes: 50 * MB });
    expect(await completeAssetUpload(ana.id, project, begun.uploadId)).toBe('not_found');
    state.failDeletes = false;
    expect((await again()).status).toBe('upload');
    expect(state.bucket.get(`uploads/${begun.uploadId}`)).toHaveLength(0);
  });

  it('checks two files of one person at a time, and each file once', async () => {
    const project = await seedProject(ana);
    const uploads = await Promise.all([4, 5, 6].map(async (size) => {
      const begun = await beginAssetUpload(ana, project, describeFile(png(size, 4)));
      if (begun.status !== 'upload') throw new Error(begun.status);
      state.bucket.set(`uploads/${begun.uploadId}`, png(size, 4));
      return begun.uploadId;
    }));
    let open = () => {};
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let reads = 0;
    state.reading = () => { reads += 1; return gate; };
    const complete = (index: number) => completeAssetUpload(ana.id, project, uploads[index]);
    const [first, second] = [complete(0), complete(1)];
    await vi.waitFor(() => expect(reads).toBe(2));
    expect(await complete(0)).toBe('busy');
    expect(await complete(2)).toBe('busy');
    expect(reads).toBe(2);
    open();
    expect([await first, await second, await complete(2)]).toEqual(['stored', 'stored', 'stored']);
  });

  it('lets a file be tried again when the check broke off, or its bytes were not there', async () => {
    const project = await seedProject(ana);
    const begun = await beginAssetUpload(ana, project, describeFile(png(4, 4)));
    if (begun.status !== 'upload') throw new Error(begun.status);
    expect(await completeAssetUpload(ana.id, project, begun.uploadId)).toBe('not_found');
    state.bucket.set(`uploads/${begun.uploadId}`, png(4, 4));
    state.reading = () => { throw new Error('storage is down'); };
    await expect(completeAssetUpload(ana.id, project, begun.uploadId)).rejects.toThrow('storage is down');
    state.reading = null;
    // As if the function had died while it held the claim.
    await sql()`UPDATE asset_uploads SET claimed_at = now()`;
    expect(await completeAssetUpload(ana.id, project, begun.uploadId)).toBe('busy');
    await sql()`UPDATE asset_uploads SET claimed_at = now() - interval '2 minutes'`;
    expect(await completeAssetUpload(ana.id, project, begun.uploadId)).toBe('stored');
  });

  // The storage can finish a copy that nobody waits for any longer.
  it('keeps a row for a copy that failed, so that its object can be found', async () => {
    const project = await seedProject(ana);
    const begun = await beginAssetUpload(ana, project, describeFile(png(4, 4)));
    if (begun.status !== 'upload') throw new Error(begun.status);
    state.bucket.set(`uploads/${begun.uploadId}`, png(4, 4));
    state.failCopies = true;
    await expect(completeAssetUpload(ana.id, project, begun.uploadId)).rejects.toThrow('timed out');
    expect((await blobs()).map((row) => row.deleting_at !== null)).toEqual([true]);
    state.failCopies = false;
    expect(await completeAssetUpload(ana.id, project, begun.uploadId)).toBe('stored');
    expect(await blobs()).toHaveLength(2);
    expect(await listProjectAssets(ana.id, project)).toHaveLength(1);
  });

  it('counts a file once per person, and does not count remixed files', async () => {
    const [one, two] = [await seedProject(ana), await seedProject(ana)];
    await store(ana, one, png(4, 4));
    await store(ana, two, png(4, 4));
    await store(ana, one, png(5, 5));
    await sql()`UPDATE project_assets SET origin = 'remix' WHERE blob_id IN
      (SELECT id FROM asset_blobs WHERE sha256 = ${createHash('sha256').update(png(5, 5)).digest('hex')})`;
    const refused = await beginAssetUpload(ana, one, claim(500 * MB));
    expect(refused).toMatchObject({ status: 'over_quota', usedBytes: png(4, 4).length });
  });

  it('stops at the number of files in a project', async () => {
    const project = await seedProject(ana);
    await store(ana, project, png(4, 4));
    await sql()`INSERT INTO project_assets (project_id, asset_id, blob_id, kind, name)
      SELECT ${project}::uuid, gen_random_uuid(), b.id, 'texture', 'copy'
      FROM asset_blobs b, generate_series(2, ${PROJECT_ASSET_LIMITS.filesPerProject}::int)`;
    expect(await beginAssetUpload(ana, project, claim(1))).toEqual({ status: 'too_many_files' });
    expect(await beginAssetUpload(ana, project, describeFile(png(4, 4)))).toEqual({ status: 'too_many_files' });
  });
});

describe('deleting', () => {
  it('keeps a file while any project uses it, then deletes it', async () => {
    const [mine, theirs] = [await seedProject(ana), await seedProject(ben)];
    await store(ana, mine, png(4, 4));
    await store(ben, theirs, png(4, 4));
    expect(await deleteProject(ana.id, mine)).toBe('deleted');
    expect(objects()).toBe(1);
    expect(await deleteProject(ben.id, theirs)).toBe('deleted');
    expect(objects()).toBe(0);
    expect(await blobs()).toHaveLength(0);
  });

  it('frees the storage of one deleted file', async () => {
    const project = await seedProject(ana);
    const [wood, stone] = [await store(ana, project, png(4, 4)), await store(ana, project, png(5, 5))];
    expect(await deleteProjectAsset(ben.id, project, wood)).toBe(false);
    expect(await blobs()).toHaveLength(2);

    expect(await deleteProjectAsset(ana.id, project, wood)).toBe(true);
    expect((await listProjectAssets(ana.id, project))!.map(({ assetId }) => assetId)).toEqual([stone]);
    expect(objects()).toBe(1);
    expect(await blobs()).toHaveLength(1);
    expect(await deleteProjectAsset(ana.id, project, wood)).toBe(false);
  });

  it('keeps the content of a deleted file that another file still has', async () => {
    const [here, other] = [await seedProject(ana), await seedProject(ana)];
    const deleted = await store(ana, here, png(4, 4));
    const twin = await store(ana, here, png(4, 4));
    const kept = await store(ana, other, png(4, 4));
    expect(await deleteProjectAsset(ana.id, here, deleted)).toBe(true);
    expect(await deleteProjectAsset(ana.id, here, twin)).toBe(true);
    expect((await listProjectAssets(ana.id, other))!.map(({ assetId }) => assetId)).toEqual([kept]);
    expect(await blobs()).toMatchObject([{ deleting_at: null }]);
    expect(objects()).toBe(1);
  });

  it('knows the object of a deleted file that the storage did not delete', async () => {
    const project = await seedProject(ana);
    const wood = await store(ana, project, png(4, 4));
    state.failDeletes = true;
    expect(await deleteProjectAsset(ana.id, project, wood)).toBe(true);
    expect((await blobs())[0].deleting_at).not.toBeNull();
  });

  it('remembers an object that could not be deleted, and does not use it again', async () => {
    const project = await seedProject(ana);
    await store(ana, project, png(4, 4));
    state.failDeletes = true;
    expect(await deleteProject(ana.id, project)).toBe('deleted');
    const [left] = await blobs();
    expect(left.deleting_at).not.toBeNull();

    state.failDeletes = false;
    await store(ana, await seedProject(ana), png(4, 4));
    expect(await blobs()).toHaveLength(2);
    await releaseAssetBlobs([left.id as string]);
    expect(await blobs()).toHaveLength(1);
    expect(objects()).toBe(1);
  });

  // If the function dies after the commit, only the mark tells that the object is unused.
  it('marks unused content in the transaction that deletes the project or the account', async () => {
    const marks = async () => (await blobs()).map((row) => row.deleting_at !== null).sort();
    for (const remove of [(id: string) => deleteProject(ana.id, id), () => deleteUserAccount(ana.id)]) {
      const [mine, theirs] = [await seedProject(ana), await seedProject(ben)];
      await store(ana, mine, png(4, 4));
      await store(ana, mine, png(5, 5));
      await store(ben, theirs, png(4, 4));
      const transaction = state.harness.neonSql.transaction.bind(state.harness.neonSql);
      let after: boolean[] = [];
      const spy = vi.spyOn(state.harness.neonSql, 'transaction').mockImplementationOnce(async (statements) => {
        const results = await transaction(statements);
        after = await marks();
        return results;
      });
      await remove(mine);
      spy.mockRestore();
      expect(after).toEqual([false, true]);
      expect(await marks()).toEqual([false]);
      await deleteProject(ben.id, theirs);
    }
  });

  it('stores nothing when the project goes while its file is checked', async () => {
    const project = await seedProject(ana);
    const begun = await beginAssetUpload(ana, project, describeFile(png(4, 4)));
    if (begun.status !== 'upload') throw new Error(begun.status);
    state.bucket.set(`uploads/${begun.uploadId}`, png(4, 4));
    state.reading = async () => { state.reading = null; await deleteProject(ana.id, project); state.bucket.set(`uploads/${begun.uploadId}`, png(4, 4)); };
    expect(await completeAssetUpload(ana.id, project, begun.uploadId)).toBe('not_found');
    expect(objects()).toBe(0);
    expect(await blobs()).toHaveLength(0);
  });

  it('keeps one object when two people send the same new file at once', async () => {
    const [mine, theirs] = [await seedProject(ana), await seedProject(ben)];
    const [a, b] = [await beginAssetUpload(ana, mine, describeFile(png(4, 4))), await beginAssetUpload(ben, theirs, describeFile(png(4, 4)))];
    if (a.status !== 'upload' || b.status !== 'upload') throw new Error('both should upload');
    for (const { uploadId } of [a, b]) state.bucket.set(`uploads/${uploadId}`, png(4, 4));
    expect(await completeAssetUpload(ana.id, mine, a.uploadId)).toBe('stored');
    expect(await completeAssetUpload(ben.id, theirs, b.uploadId)).toBe('stored');
    expect(objects()).toBe(1);
    expect(await blobs()).toHaveLength(1);
  });

  it('removes the files of a deleted account, but not those that others use', async () => {
    const [mine, theirs] = [await seedProject(ana), await seedProject(ben)];
    await store(ana, mine, png(4, 4));
    await store(ana, mine, png(5, 5));
    await store(ben, theirs, png(4, 4));
    const begun = await beginAssetUpload(ana, mine, describeFile(png(6, 6)));
    if (begun.status !== 'upload') throw new Error(begun.status);
    state.bucket.set(`uploads/${begun.uploadId}`, png(6, 6));
    await deleteUserAccount(ana.id);
    expect(await sql()`SELECT 1 FROM users WHERE id = ${ana.id}`).toHaveLength(0);
    expect(objects()).toBe(1);
    expect(await listProjectAssets(ben.id, theirs)).toHaveLength(1);
  });
});
