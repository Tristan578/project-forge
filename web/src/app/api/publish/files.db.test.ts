// @vitest-environment node
// The files of a published game (#10654), from publishing to a visitor and to their end.
// Real Postgres (PGlite), the real routes, and an in-memory bucket.
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHarness, seedUser, type SeededUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';

vi.mock('server-only', () => ({}));
const state = vi.hoisted(() => ({
  harness: null as unknown as TestHarness,
  user: null as unknown as SeededUser,
  deleted: [] as string[],
  /** Runs once, just before the publication is written. */
  beforeCommit: null as (() => PromiseLike<unknown>) | null,
  /** After so many transactions, no more reaches the database. */
  dies: null as number | null,
  /** Runs once, between the statements of a transaction and before the first with this text. */
  between: null as { before: string; run: () => PromiseLike<unknown> } | null,
}));
const bundles = vi.hoisted(() => ({ write: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/storage/publishedGameStorage', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/storage/publishedGameStorage')>(),
  writePublishedGameBundle: bundles.write,
  deletePublishedGameBundle: bundles.remove,
}));
vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  getNeonSql: () => Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => state.harness.neonSql(strings, ...values),
    {
      transaction: async (queries: Parameters<TestHarness['neonSql']['transaction']>[0]) => {
        const change = state.beforeCommit;
        state.beforeCommit = null;
        await change?.();
        if (state.dies === 0) throw new Error('The function has ended');
        if (state.dies !== null) state.dies -= 1;
        const { between } = state;
        const text = ({ queryData }: (typeof queries)[number]) =>
          ('query' in queryData ? queryData : queryData.toParameterizedQuery()).query;
        const at = between ? queries.findIndex((query) => text(query).includes(between.before)) : -1;
        if (!between || at < 0) return state.harness.neonSql.transaction(queries);
        state.between = null;
        // PGlite has one connection, so what another one does in between splits it in two.
        const first = await state.harness.neonSql.transaction(queries.slice(0, at));
        await between.run();
        return [...first, ...await state.harness.neonSql.transaction(queries.slice(at))];
      },
    },
  ),
  queryWithResilience: (run: () => Promise<unknown>) => run(),
}));
vi.mock('@/lib/api/middleware', () => ({
  withApiMiddleware: async (req: { json: () => Promise<unknown> }) => ({
    authContext: { clerkId: state.user.clerkId, user: { id: state.user.id, tier: state.user.tier } },
    body: await req.json(),
  }),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimitPublicRoute: vi.fn(async () => null) }));
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock('@/lib/storage/r2', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/storage/r2')>(),
  presignUpload: async (key: string) => ({ url: key, headers: {} }),
  getSignedDownloadUrl: vi.fn(async (key: string, seconds: number) => 
    `https://bucket.test/${key}?X-Amz-Credential=${process.env.ASSET_R2_ACCESS_KEY_ID ?? ''}%2Fauto&X-Amz-Expires=${seconds}`),
  deleteManyFromR2: async (keys: string[]) => {
    state.deleted.push(...keys.filter((key) => !key.endsWith('.status.json')));
    return { requested: keys.length, deleted: keys.length, failedKeys: [], errors: [] };
  },
}));

import { GET } from '@/app/api/play/[userId]/[slug]/files/route';
import { deleteUserAccount } from '@/lib/auth/user-service';
import { captureException } from '@/lib/monitoring/sentry-server';
import { beginAssetUpload } from '@/lib/projectAssets/store';
import { deleteProject } from '@/lib/projects/service';
import { rateLimitPublicRoute } from '@/lib/rateLimit';
import { POST } from './route';

const sql: TestHarness['neonSql'] = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]) => state.harness.neonSql(strings, ...values),
  { query: undefined, transaction: undefined },
) as never;
const MB = 1024 * 1024;
let ana: SeededUser;
let project: string;

interface Stored { assetId: string; blobId: string; key: string }
/** A stored file of the project. With `blobId`, content that is stored already. */
async function store(over: { projectId?: string; assetId?: string; blobId?: string; kind?: string; size?: number; origin?: string } = {}): Promise<Stored> {
  const assetId = over.assetId ?? randomUUID();
  const blobId = over.blobId ?? randomUUID();
  const key = `blobs/${blobId}`;
  if (!over.blobId) {
    await sql`INSERT INTO asset_blobs (id, sha256, byte_size, content_type, object_key)
      VALUES (${blobId}, ${blobId}, ${over.size ?? 10}, 'audio/mpeg', ${key})`;
  }
  await sql`INSERT INTO project_assets (project_id, asset_id, blob_id, kind, name, origin)
    VALUES (${over.projectId ?? project}, ${assetId}, ${blobId}, ${over.kind ?? 'audio'}, 'secret name.mp3', ${over.origin ?? 'upload'})`;
  return { assetId, blobId, key };
}
const remove = ({ assetId }: Stored) => sql`DELETE FROM project_assets WHERE asset_id = ${assetId}`;

/** A scene whose list names all of these files, and whose objects use the first of them. */
const sceneWith = (used: string[], listed: string[] = used) => ({
  formatVersion: 3,
  assets: Object.fromEntries(listed.map((id) => [id, { id, name: `${id.slice(0, 4)}.mp3`, kind: 'audio' }])),
  entities: used.map((assetId) => ({ entityId: randomUUID(), audioData: { assetId } })),
});
const saveScene = (scene: object) => sql`UPDATE projects SET scene_data = ${JSON.stringify(scene)}::jsonb WHERE id = ${project}`;

async function publish(over: object = {}) {
  const response = await POST({
    json: async () => ({ projectId: project, title: 'My game', slug: 'my-game', ...over }), headers: new Headers(),
  } as never);
  return { status: response.status, body: await response.json() };
}
async function visit(query = 'version=1', owner = ana.clerkId, slug = 'my-game') {
  const response = await GET(new NextRequest(`http://localhost/api/play/${owner}/${slug}/files?${query}`), {
    params: Promise.resolve({ userId: owner, slug }),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, body: JSON.parse(text) };
}
const visibleIds = async (query?: string) => (await visit(query)).body.files?.map(({ id }: { id: string }) => id);
const gameRows = () => sql`SELECT asset_id, blob_id FROM published_game_assets ORDER BY asset_id`;

beforeAll(async () => { state.harness = await createTestHarness(); });
afterAll(async () => { await state.harness.close(); });
beforeEach(async () => {
  await state.harness.truncateAll();
  vi.clearAllMocks();
  Object.assign(state, { deleted: [], beforeCommit: null, dies: null, between: null });
  bundles.write.mockResolvedValue({ key: 'games/me/my-game/1/bundle.json' });
  ana = state.user = await seedUser(state.harness.neonSql, { tier: 'creator' });
  project = randomUUID();
  await sql`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${project}, ${ana.id}, 'Game', '{}'::jsonb)`;
});

describe('a visitor', () => {
  it('gets the files that the game uses, and nothing about the others', async () => {
    // It is in every signed address. If the egress guard took it out, no file would load.
    vi.stubEnv('ASSET_R2_ACCESS_KEY_ID', '0123456789abcdef0123456789abcdef');
    const [used, unused] = [await store(), await store()];
    await saveScene(sceneWith([used.assetId], [used.assetId, unused.assetId]));
    expect((await publish()).status).toBe(200);
    const { status, body, text, headers } = await visit();
    expect(status).toBe(200);
    expect(body).toEqual({
      files: [{ id: used.assetId, kind: 'audio', contentType: 'audio/mpeg', size: 10, 
        url: `https://bucket.test/${used.key}?X-Amz-Credential=0123456789abcdef0123456789abcdef%2Fauto&X-Amz-Expires=300` }],
      next: null,
    });
    expect(text).not.toContain('secret');
    expect(headers.get('cache-control')).toBe('private, no-store');
    vi.unstubAllEnvs();
  });

  it('gets a sound that only a script names, in whatever case', async () => {
    const sound = await store();
    await saveScene({
      ...sceneWith([], [sound.assetId]),
      entities: [{ entityId: 'a', scriptData: { source: `forge.audio.playOneShot('${sound.assetId.toUpperCase()}');` } }],
    });
    await publish();
    expect(await visibleIds()).toEqual([sound.assetId]);
  });

  it('gets no address for a game that is not public, or that somebody else has', async () => {
    const file = await store();
    await saveScene(sceneWith([file.assetId]));
    await publish();
    const ben = await seedUser(state.harness.neonSql);
    expect((await visit('version=1', ben.clerkId)).status).toBe(404);
    expect((await visit('version=1', ana.clerkId, 'other')).status).toBe(404);
    for (const status of ['unpublished', 'flagged', 'processing']) {
      await sql`UPDATE published_games SET status = ${status}::publish_status`;
      // Another version must not tell that it exists.
      for (const version of [1, 2]) {
        const { status: code, body } = await visit(`version=${version}`);
        expect([code, body]).toEqual([404, { error: 'Game not found' }]);
      }
    }
  });

  it('has to say which version the scene is, and gets no files of another', async () => {
    const file = await store();
    await saveScene(sceneWith([file.assetId]));
    await publish();
    await publish();
    expect((await visit('version=1')).body.code).toBe('OTHER_VERSION');
    expect((await visit('version=1')).status).toBe(409);
    expect(await visibleIds('version=2')).toEqual([file.assetId]);
    for (const query of ['', 'version=', 'version=2.0', 'version=-1', 'version=0', 'version=2a', 'version=99999999999', 'version=2&after=x']) {
      expect((await visit(query)).status, query).toBe(400);
    }
  });

  it('gets many files in pages', async () => {
    const files = await Promise.all(Array.from({ length: 205 }, () => store()));
    await saveScene(sceneWith(files.map(({ assetId }) => assetId)));
    await publish();
    const pages: string[][] = [];
    for (let next: string | null = ''; next !== null;) {
      const { body } = await visit(`version=1${next && `&after=${next}`}`);
      pages.push(body.files.map(({ id }: { id: string }) => id));
      next = body.next;
    }
    expect(pages.map(({ length }) => length)).toEqual([100, 100, 5]);
    expect(pages.flat()).toEqual(files.map(({ assetId }) => assetId).sort());
  });

  it('is told that a game without files has none, also one from before', async () => {
    await publish();
    expect((await visit()).body).toEqual({ files: [], next: null });
  });

  it('may ask as often as for the game', async () => {
    await visit();
    expect(rateLimitPublicRoute).toHaveBeenCalledWith(expect.anything(), 'play-files', 300, 300_000);
    vi.mocked(rateLimitPublicRoute).mockResolvedValueOnce(new Response('{}', { status: 429 }) as never);
    expect((await visit()).status).toBe(429);
  });
});

describe('publishing', () => {
  it('names the files that are not stored, and goes on without them only when told to', async () => {
    const here = await store();
    const [gone, tiles, sky, object, unused] = Array.from({ length: 5 }, () => randomUUID());
    const scene = sceneWith([here.assetId, gone], [here.assetId, gone, unused]);
    await saveScene({
      ...scene,
      entities: [...scene.entities, { entityId: object, parentId: object }],
      tilesets: { [tiles]: { assetId: tiles, name: 'Dungeon' } },
      environment: { skyboxAssetId: sky },
    });
    const { status, body } = await publish();
    expect(status).toBe(409);
    expect(body).toMatchObject({ code: 'FILES_NOT_STORED', error: expect.stringContaining('3 files that are not stored') });
    expect(body.missingFiles).toEqual([
      { id: gone, name: `${gone.slice(0, 4)}.mp3` }, { id: tiles, name: 'Dungeon' }, { id: sky, name: 'Sky image' }]);
    expect(await sql`SELECT 1 FROM published_games`).toHaveLength(0);

    // Agreeing to some of them is not agreeing to all.
    expect((await publish({ withoutFiles: [gone, sky] })).body.missingFiles).toEqual([{ id: tiles, name: 'Dungeon' }]);
    expect((await publish({ withoutFiles: [gone.toUpperCase(), tiles, sky] })).status).toBe(200);
    expect(await visibleIds()).toEqual([here.assetId]);
  });

  it('refuses more than a visitor should download, and counts the same content once', async () => {
    const first = await store({ size: 200 * MB });
    const same = await store({ blobId: first.blobId });
    await saveScene(sceneWith([first.assetId, same.assetId]));
    expect((await publish()).body.publication.fileBytes).toBe(200 * MB);
    const second = await store({ size: 51 * MB });
    await saveScene(sceneWith([first.assetId, second.assetId]));
    const { status, body } = await publish();
    expect(status).toBe(413);
    expect(body).toMatchObject({ code: 'GAME_FILES_TOO_BIG', error: expect.stringContaining('251 MB') });
  });

  it('keeps what the game had when the project changes, until it is published again', async () => {
    const [first, second] = [await store(), await store()];
    await saveScene(sceneWith([first.assetId]));
    await publish();
    await saveScene(sceneWith([second.assetId]));
    await remove(first);
    expect(await visibleIds()).toEqual([first.assetId]);
    expect(state.deleted).toEqual([]);

    await publish();
    expect(await visibleIds('version=2')).toEqual([second.assetId]);
    // Only the game had it.
    expect(state.deleted).toEqual([first.key]);
    expect((await sql`SELECT id FROM asset_blobs`).map(({ id }) => id)).toEqual([second.blobId]);
  });

  it('gives an id the content that it has now', async () => {
    const old = await store();
    await saveScene(sceneWith([old.assetId]));
    await publish();
    await remove(old);
    const now = await store({ assetId: old.assetId });
    await publish();
    expect(await gameRows()).toEqual([{ asset_id: old.assetId, blob_id: now.blobId }]);
    expect(state.deleted).toEqual([old.key]);
  });

  it('publishes nothing when a file goes at the last moment, and says which', async () => {
    const [stays, goes] = [await store(), await store()];
    await saveScene(sceneWith([stays.assetId, goes.assetId]));
    state.beforeCommit = () => remove(goes);
    const { status, body } = await publish();
    expect([status, body.code]).toEqual([409, 'FILES_NOT_STORED']);
    expect(body.missingFiles.map(({ id }: { id: string }) => id)).toEqual([goes.assetId]);
    expect(await sql`SELECT 1 FROM published_games`).toHaveLength(0);
    expect(await gameRows()).toEqual([]);
  });

  it('leaves no copy of the scene behind when it is refused at the last moment', async () => {
    vi.stubEnv('PUBLISH_TO_R2', 'true');
    const file = await store();
    await saveScene(sceneWith([file.assetId]));
    state.beforeCommit = () => remove(file);
    expect((await publish()).body.code).toBe('FILES_NOT_STORED');
    vi.unstubAllEnvs();
    expect(bundles.write).toHaveBeenCalledOnce();
    expect(bundles.remove).toHaveBeenCalledExactlyOnceWith('games/me/my-game/1/bundle.json', ana.clerkId, 'my-game');
  });

  it('marks what the game no longer uses with the publication, so that it is found if the function ends then', async () => {
    const [first, second] = [await store(), await store()];
    await saveScene(sceneWith([first.assetId]));
    await publish();
    await remove(first);
    await saveScene(sceneWith([second.assetId]));
    state.dies = 1;
    expect((await publish()).status).toBe(200);
    expect(state.deleted).toEqual([]);
    const marked = await sql`SELECT id FROM asset_blobs WHERE deleting_at IS NOT NULL`;
    expect(marked).toEqual([{ id: first.blobId }]);
  });

  it('can go without a file whose id no standard allows, as old scenes have', async () => {
    const old = '11111111-2222-0333-0444-555555555555';
    await saveScene(sceneWith([old]));
    vi.stubEnv('PROJECT_ASSETS_ENABLED', 'false');
    const { body } = await publish();
    vi.unstubAllEnvs();
    expect(body).toMatchObject({ missingFiles: [{ id: old, name: '1111.mp3' }], canImport: false });
    expect((await publish({ withoutFiles: [old] })).status).toBe(200);
  });

  it('tries again when a file was replaced at the last moment', async () => {
    const old = await store();
    await saveScene(sceneWith([old.assetId]));
    let now: Stored | undefined;
    state.beforeCommit = async () => {
      await remove(old);
      now = await store({ assetId: old.assetId });
    };
    expect((await publish()).status).toBe(200);
    expect(await gameRows()).toEqual([{ asset_id: old.assetId, blob_id: now!.blobId }]);
  });

  it('changes nothing for a request that loses against another', async () => {
    const [first, second] = [await store(), await store()];
    await saveScene(sceneWith([first.assetId]));
    await publish();
    await saveScene(sceneWith([second.assetId]));
    state.beforeCommit = async () => { expect((await publish()).status).toBe(200); };
    const { status, body } = await publish();
    expect(status).toBe(409);
    expect(body.code).toBeUndefined();
    expect(await visibleIds('version=2')).toEqual([second.assetId]);
  });
});

describe('the end of a file', () => {
  it.each([
    ['the project', () => deleteProject(ana.id, project, { deletePublished: true })],
    ['the account', () => deleteUserAccount(ana.id)],
  ])('comes with %s, also when only the game had it', async (_name, end) => {
    const [shared, own] = [await store(), await store()];
    const ben = await seedUser(state.harness.neonSql);
    const other = randomUUID();
    await sql`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${other}, ${ben.id}, 'Other', '{}'::jsonb)`;
    await store({ projectId: other, blobId: shared.blobId });
    await saveScene(sceneWith([shared.assetId, own.assetId]));
    await publish();
    await remove(own);
    await remove(shared);
    await end();
    expect(captureException).not.toHaveBeenCalled();
    expect(state.deleted).toEqual([own.key]);
    expect((await sql`SELECT id, deleting_at FROM asset_blobs`)).toEqual([{ id: shared.blobId, deleting_at: null }]);
    expect(await gameRows()).toEqual([]);
  });

  it('does not come while a game of somebody else has it', async () => {
    const file = await store();
    await saveScene(sceneWith([file.assetId]));
    await publish();
    // The same content in a project of Ben, who then deletes it.
    const ben = await seedUser(state.harness.neonSql);
    const other = randomUUID();
    await sql`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${other}, ${ben.id}, 'Other', '{}'::jsonb)`;
    await store({ projectId: other, blobId: file.blobId });
    await remove(file);
    await deleteProject(ben.id, other);
    expect(state.deleted).toEqual([]);
    expect(await sql`SELECT deleting_at FROM asset_blobs`).toEqual([{ deleting_at: null }]);
  });

  it('comes with the account for a file that arrives while that is being deleted', async () => {
    const early = await store();
    let late: Stored | undefined;
    state.between = { before: 'FOR UPDATE', run: async () => { late = await store(); } };
    await deleteUserAccount(ana.id);
    expect(state.deleted.sort()).toEqual([early.key, late!.key].sort());
    expect(await sql`SELECT 1 FROM asset_blobs`).toHaveLength(0);
  });

  it('does not have to be sent again while only a game of this person has it', async () => {
    const file = await store({ size: 240 * MB });
    await saveScene(sceneWith([file.assetId]));
    await sql`UPDATE asset_blobs SET content_type = 'image/png'`;
    await publish();
    await remove(file);
    const [{ sha256 }] = await sql`SELECT sha256 FROM asset_blobs`;
    const again = {
      assetId: randomUUID(), kind: 'texture' as const, name: 'a.png', contentType: 'image/png', byteSize: 240 * MB, sha256: sha256 as string,
    };
    expect(await beginAssetUpload({ ...ana, tier: 'starter' }, project, again)).toEqual({ status: 'stored' });
    // Another person who knows the hash gets nothing by it.
    const ben = await seedUser(state.harness.neonSql);
    const other = randomUUID();
    await sql`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${other}, ${ben.id}, 'Other', '{}'::jsonb)`;
    expect((await beginAssetUpload({ ...ben, tier: 'starter' }, other, again)).status).toBe('upload');
  });

  it('is when it stops counting for the plan', async () => {
    // A plan of 500 MB. A file that does not fit is told how much is in use.
    const ben = { ...ana, tier: 'starter' };
    const used = async () => {
      const result = await beginAssetUpload(ben, (await sql`SELECT id FROM projects LIMIT 1`)[0].id as string, {
        assetId: randomUUID(), kind: 'texture', name: 'a', contentType: 'image/png', byteSize: 501 * MB, sha256: randomUUID(),
      });
      return result.status === 'over_quota' ? result.usedBytes : result.status;
    };
    const [file, remixed] = [await store({ size: 40 }), await store({ size: 7, origin: 'remix' })];
    await saveScene(sceneWith([file.assetId, remixed.assetId]));
    await publish();
    // Once, though the project and the game both have it.
    expect(await used()).toBe(40);
    await remove(file);
    await remove(remixed);
    expect(await used()).toBe(40);
    await deleteProject(ana.id, project, { deletePublished: true });
    await sql`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${randomUUID()}, ${ana.id}, 'Next', '{}'::jsonb)`;
    expect(await used()).toBe(0);
  });
});
