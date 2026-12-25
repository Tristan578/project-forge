// @vitest-environment node
// The whole path of a file with a real S3 endpoint and real Postgres (PGlite). Runs only
// when a local bucket is running: see docs/operations/project-assets.md.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestHarness, seedUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';

vi.mock('server-only', () => ({}));
const state = vi.hoisted(() => ({ harness: null as unknown as TestHarness }));
vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  getNeonSql: () => state.harness.neonSql,
  queryWithResilience: (run: () => Promise<unknown>) => run(),
}));
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));

import { deleteProject } from '@/lib/projects/service';
import { AssetRefusedError } from '../inspect';
import { beginAssetUpload, completeAssetUpload, listProjectAssets } from '../store';
import { png } from './files';

describe.skipIf(!process.env.ASSET_R2_ENDPOINT)('files in a local bucket', () => {
  beforeAll(async () => { state.harness = await createTestHarness(); });
  afterAll(async () => { await state.harness.close(); });

  async function start(announced: Uint8Array) {
    const user = await seedUser(state.harness.neonSql);
    const projectId = randomUUID();
    await state.harness.neonSql`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${projectId}, ${user.id}, 'Game', '{}'::jsonb)`;
    const begun = await beginAssetUpload(user, projectId, {
      assetId: randomUUID(), kind: 'texture', name: 'wood.png', contentType: 'image/png',
      byteSize: announced.length, sha256: createHash('sha256').update(announced).digest('hex'),
    });
    if (begun.status !== 'upload') throw new Error(begun.status);
    const put = (body: Uint8Array, headers = {}) => fetch(begun.upload.url, {
      method: 'PUT', headers: { ...begun.upload.headers, ...headers }, body: body as BodyInit,
    });
    return { user, projectId, uploadId: begun.uploadId, put };
  }

  it('stores, lists and deletes a file', async () => {
    const image = png(4, 1 + Math.floor(Math.random() * 8000));
    const { user, projectId, uploadId, put } = await start(image);
    expect(await completeAssetUpload(user.id, projectId, uploadId)).toBe('not_found'); // nothing sent yet
    expect((await put(image)).status).toBe(200);
    expect((await put(image)).status).toBe(412);
    expect(await completeAssetUpload(user.id, projectId, uploadId)).toBe('stored');
    // The empty object keeps its place, so the signed address is of no more use.
    expect((await put(image)).status).toBe(412);

    const [file] = (await listProjectAssets(user.id, projectId))!;
    const got = await fetch(file.url);
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(image);

    expect(await deleteProject(user.id, projectId)).toBe('deleted');
    expect((await fetch(file.url)).status).toBe(404);
  });

  it('refuses an upload that is not as signed, and a file that is not an image', async () => {
    const text = new TextEncoder().encode('not an image');
    const { user, projectId, uploadId, put } = await start(text);
    expect((await put(text, { 'content-type': 'text/html' })).status).toBe(403);
    expect((await put(new TextEncoder().encode('not an image, and longer'))).status).toBe(403);
    expect((await put(text)).status).toBe(200);
    await expect(completeAssetUpload(user.id, projectId, uploadId)).rejects.toThrow(AssetRefusedError);
  });
});
