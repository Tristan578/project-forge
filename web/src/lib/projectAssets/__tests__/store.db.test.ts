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
    const bytes = state.bucket.get(key);
    return bytes ? { bytes, etag: 'etag' } : null;
  },
  copyInR2: async (from: string, to: string) => { state.bucket.set(to, state.bucket.get(from)!); },
  deleteManyFromR2: async (keys: string[]) => {
    if (state.failDeletes) return { requested: keys.length, deleted: 0, failedKeys: keys, errors: ['down'] };
    keys.forEach((key) => state.bucket.delete(key));
    return { requested: keys.length, deleted: keys.length, failedKeys: [], errors: [] };
  },
}));

import { PROJECT_ASSET_LIMITS } from '@/lib/config/projectAssets';
import { AssetRefusedError } from '../inspect';
import { beginAssetUpload, completeAssetUpload, listProjectAssets, releaseAssetBlobs, type NewAsset } from '../store';
import { deleteUserAccount } from '@/lib/auth/user-service';
import { deleteProject } from '@/lib/projects/service';
import { png } from './files';

const sql = () => state.harness.neonSql;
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
    expect(await completeAssetUpload(user.id, projectId, begun.uploadId)).toBe(true);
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
    // Only the checked copy is left.
    expect([...state.bucket.keys()]).toEqual([new URL(listed![0].url).pathname.slice(1)]);
    expect(await sql()`SELECT 1 FROM asset_uploads`).toHaveLength(0);
  });

  it('holds the same content once, and never offers it to someone who only knows its hash', async () => {
    const [mine, second, theirs] = [await seedProject(ana), await seedProject(ana), await seedProject(ben)];
    await store(ana, mine, png(4, 4));
    expect((await beginAssetUpload(ana, second, describeFile(png(4, 4)))).status).toBe('stored');
    expect((await beginAssetUpload(ben, theirs, describeFile(png(4, 4)))).status).toBe('upload');
    await store(ben, theirs, png(4, 4));
    expect(await blobs()).toHaveLength(1);
    expect(state.bucket.size).toBe(1);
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
    expect(state.bucket.size).toBe(0);
    expect(await blobs()).toHaveLength(0);
    expect(await sql()`SELECT 1 FROM asset_uploads`).toHaveLength(0);
  });

  it('answers as if the project did not exist when it is not theirs', async () => {
    const project = await seedProject(ana);
    expect(await beginAssetUpload(ben, project, describeFile(png(4, 4)))).toEqual({ status: 'not_found' });
    expect(await listProjectAssets(ben.id, project)).toBeNull();
    const begun = await beginAssetUpload(ana, project, describeFile(png(4, 4)));
    if (begun.status !== 'upload') throw new Error(begun.status);
    expect(await completeAssetUpload(ben.id, project, begun.uploadId)).toBe(false);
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
    expect(state.bucket.size).toBe(1);
    expect(await deleteProject(ben.id, theirs)).toBe('deleted');
    expect(state.bucket.size).toBe(0);
    expect(await blobs()).toHaveLength(0);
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
    expect(state.bucket.size).toBe(1);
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
    expect(state.bucket.size).toBe(1);
    expect(await listProjectAssets(ben.id, theirs)).toHaveLength(1);
  });
});
