// @vitest-environment node
// The locks of stored files, with real connections to a real Postgres. PGlite has only one,
// so `store.db.test.ts` would pass without them. Runs where the engine-journeys job of
// ci.yml has set up its database, and is skipped everywhere else.
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { describe, expect, it, vi } from 'vitest';
import { applyE2eNeonEndpointOverride } from '@/lib/db/e2eNeonEndpoint';
import * as schema from '@/lib/db/schema';

const bucket = vi.hoisted(() => new Map<string, Uint8Array>());
const reading = vi.hoisted(() => ({ now: 0, most: 0, takes: 0 }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db/client', () => ({
  getNeonSql: () => sql,
  getDb: () => drizzle(sql, { schema }),
  // Postgres ends one of two transactions that wait for each other. The real one retries too.
  queryWithResilience: async (run: () => Promise<unknown>) => run().catch((error: { code?: string }) => {
    if (error.code !== '40P01') throw error;
    return run();
  }),
}));
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock('@/lib/storage/r2', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/storage/r2')>(),
  presignUpload: async (key: string) => ({ url: key, headers: {} }),
  readFileFromR2: async (key: string) => {
    reading.most = Math.max(reading.most, (reading.now += 1));
    await sleep(reading.takes);
    reading.now -= 1;
    return { bytes: bucket.get(key)!, etag: 'etag' };
  },
  copyInR2: async (from: string, to: string) => { bucket.set(to, bucket.get(from)!); },
  emptyInR2: async (key: string) => { bucket.set(key, new Uint8Array(0)); },
  deleteManyFromR2: async (keys: string[]) => {
    keys.forEach((key) => bucket.delete(key));
    return { requested: keys.length, deleted: keys.length, failedKeys: [], errors: [] };
  },
}));

import { deleteProject } from '@/lib/projects/service';
import { beginAssetUpload, completeAssetUpload } from '../store';
import { png } from './files';

const available = Boolean(process.env.E2E_NEON_HTTP_ENDPOINT);
if (available) applyE2eNeonEndpointOverride();
const sql = neon(available ? process.env.DATABASE_URL! : 'postgres://x:x@localhost/x');

const MB = 1024 * 1024;
const ROUNDS = 25;

async function seed(): Promise<{ user: { id: string; tier: string }; project: string }> {
  const [id, project] = [randomUUID(), randomUUID()];
  await sql`INSERT INTO users (id, clerk_id, email, tier) VALUES (${id}::uuid, ${id}, ${`${id}@example.test`}, 'starter')`;
  await sql`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${project}::uuid, ${id}::uuid, 'Game', '{}'::jsonb)`;
  return { user: { id, tier: 'starter' }, project };
}

const describeFile = (bytes: Uint8Array) => ({
  assetId: randomUUID(), kind: 'texture' as const, name: 'wood.png', contentType: 'image/png',
  byteSize: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
});

/** Reserve room, and put the bytes there. */
async function send({ user, project }: Awaited<ReturnType<typeof seed>>, bytes: Uint8Array): Promise<() => ReturnType<typeof completeAssetUpload>> {
  const begun = await beginAssetUpload(user, project, describeFile(bytes));
  if (begun.status !== 'upload') throw new Error(begun.status);
  bucket.set(`uploads/${begun.uploadId}`, bytes);
  return () => completeAssetUpload(user.id, project, begun.uploadId);
}

/** An image that no other test has stored. */
let width = 0;
const newImage = () => png(1 + (width += 1), 1 + (Date.now() % 8000));

// Skipped is green. In the job that sets the database up, it must not be.
it.runIf(process.env.LOCK_TESTS_REQUIRED === 'true')('has the database that CI sets up for it', () => {
  expect(available, 'E2E_NEON_HTTP_ENDPOINT is not set').toBe(true);
});

describe.skipIf(!available)('two connections', () => {
  it('cannot reserve more than the plan holds', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { user, project } = await seed();
      const results = await Promise.all(Array.from({ length: 25 }, () => beginAssetUpload(user, project, {
        ...describeFile(newImage()), byteSize: 50 * MB, sha256: createHash('sha256').update(randomUUID()).digest('hex'),
      })));
      expect(results.filter(({ status }) => status === 'upload')).toHaveLength(10);
    }
  }, 60_000);

  it('cannot check more than two files of one person', async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await seed();
      const completions = await Promise.all(Array.from({ length: 8 }, () => send(owner, newImage())));
      Object.assign(reading, { most: 0, takes: 100 });
      const results = await Promise.all(completions.map((complete) => complete()));
      expect(results.filter((status) => status === 'stored')).toHaveLength(2);
      expect(results.filter((status) => status === 'busy')).toHaveLength(6);
      expect(reading.most).toBe(2);
    }
    reading.takes = 0;
  }, 60_000);

  // Without the lock on its hash, content could be deleted while another project links it.
  it('keep content that one project gets while another gives it up', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      // Each round starts the deletion a little later against the check.
      reading.takes = round;
      const [ana, ben] = [await seed(), await seed()];
      const image = newImage();
      await (await send(ana, image))();
      const complete = await send(ben, image);
      const [status] = await Promise.all([complete(), deleteProject(ana.user.id, ana.project)]);
      expect(status).toBe('stored');
      const [row] = await sql`
        SELECT b.deleting_at, b.object_key FROM project_assets pa JOIN asset_blobs b ON b.id = pa.blob_id
        WHERE pa.project_id = ${ben.project}::uuid`;
      expect(row.deleting_at).toBeNull();
      expect(bucket.get(row.object_key as string)).toEqual(image);
    }
  }, 120_000);

  it('leave nothing behind when a project goes while it gets a file', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      reading.takes = round;
      const ana = await seed();
      const image = newImage();
      const complete = await send(ana, image);
      await Promise.all([complete().catch(() => {}), deleteProject(ana.user.id, ana.project)]);
      const left = await sql`SELECT object_key FROM asset_blobs WHERE sha256 = ${describeFile(image).sha256}`;
      expect(left).toEqual([]);
      expect([...bucket].filter(([key, bytes]) => key.startsWith('blobs/') && bytes === image)).toEqual([]);
    }
  }, 120_000);
});
