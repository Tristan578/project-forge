vi.mock('@/lib/play/publishedScripts', () => ({ arePublishedScriptsOn: vi.fn(async () => false) }));
vi.mock('server-only', () => ({}));

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db/client';
import { rateLimitPublicRoute } from '@/lib/rateLimit';
import { arePublishedScriptsOn } from '@/lib/play/publishedScripts';

vi.mock('@/lib/db/client');
vi.mock('@/lib/rateLimit', () => ({
  rateLimitPublicRoute: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/db/schema', () => ({
  publishedGames: {
    id: 'id', title: 'title', description: 'description', slug: 'slug',
    userId: 'userId', playCount: 'playCount', status: 'status',
    projectId: 'projectId', version: 'version', cdnBundleKey: 'cdnBundleKey',
  },
  projects: { id: 'id', sceneData: 'sceneData' },
  users: { id: 'id', clerkId: 'clerkId', displayName: 'displayName' },
}));
vi.mock('drizzle-orm', () => ({
  eq: vi.fn((...args: unknown[]) => args),
  and: vi.fn((...args: unknown[]) => args),
  sql: vi.fn(),
}));

// R2 read path (#7580). Default OFF so the existing Postgres-path tests below
// stay on their original code path; the R2 describe flips it on per test.
const isPublishToR2EnabledMock = vi.hoisted(() => vi.fn(() => false));
const readBundleMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/config/assetStorage', () => ({
  isPublishToR2Enabled: () => isPublishToR2EnabledMock(),
}));
vi.mock('@/lib/storage/publishedGameStorage', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/storage/publishedGameStorage')>(),
  readPublishedGameBundle: (...args: unknown[]) => readBundleMock(...args),
}));
vi.mock('@/lib/monitoring/sentry-server', () => ({
  captureException: captureExceptionMock,
}));

/**
 * Creates a mock DB chain that resolves to `data` for select queries
 * and provides update/set/where chain for fire-and-forget updates.
 */
function mockDbChain(data: unknown[] = []) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chain: Record<string, any> = {};
  const methods = ['from', 'where', 'limit', 'select'];
  for (const m of methods) {
    chain[m] = vi.fn().mockReturnValue(chain);
  }
  // Make the chain thenable
  chain.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
    Promise.resolve(data).then(resolve, reject);
  return chain;
}

function mockUpdateChain() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chain: Record<string, any> = {};
  const methods = ['set', 'where'];
  for (const m of methods) {
    chain[m] = vi.fn().mockReturnValue(chain);
  }
  chain.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
    Promise.resolve([]).then(resolve, reject);
  return chain;
}

describe('GET /api/play/[userId]/[slug]', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    isPublishToR2EnabledMock.mockReturnValue(false);
  });

  /** Drive the handler with the rows each successive select should resolve to. */
  async function load(rows: unknown[][], slug = 'some-game', userId = 'clerk_1') {
    const select = vi.fn();
    for (const row of rows) select.mockReturnValueOnce(mockDbChain(row));
    vi.mocked(getDb).mockReturnValue({
      select, update: vi.fn().mockReturnValue(mockUpdateChain()),
    } as never);
    const { GET } = await import('./route');
    const res = await GET(new NextRequest('http://localhost/api/play/clerk_1/some-game'), {
      params: Promise.resolve({ userId, slug }),
    });
    return { res, select };
  }

  const creatorRow = { id: 'db-user-1', displayName: 'GameMaker' };
  const publishedRow = {
    id: 'game-1', title: 'A Game', description: 'Fun', slug: 'some-game',
    userId: 'db-user-1', projectId: 'proj-1', version: 3, status: 'published',
    cdnUrl: '/play/clerk_1/some-game', cdnBundleKey: 'games/clerk_1/some-game/x/bundle.json',
    thumbnail: 'data:image/png;base64,AA', playCount: 9, reportCount: 2, flaggedAt: null,
  };

  // Anyone can call this route now, so the answer must not say whether a hidden
  // or unpublished game exists at an address.
  it.each(['unpublished', 'processing', 'flagged'])(
    'answers for a %s game exactly as it does for one that does not exist',
    async (status) => {
      const missing = (await load([[creatorRow], []])).res;
      const hidden = (await load([
        [creatorRow],
        [{ ...publishedRow, status, publishedSceneData: { entities: [] } }],
      ])).res;
      expect(hidden.status).toBe(missing.status);
      expect([...hidden.headers]).toEqual([...missing.headers]);
      expect(await hidden.text()).toBe(await missing.text());
    },
  );

  it('answers for an unknown creator and for a game with no data exactly as for a missing game', async () => {
    const missing = (await load([[creatorRow], []])).res;
    const expected = { status: missing.status, headers: [...missing.headers], body: await missing.text() };
    for (const rows of [[[]], [[creatorRow], [publishedRow], []]]) {
      const { res } = await load(rows);
      expect({ status: res.status, headers: [...res.headers], body: await res.text() }).toEqual(expected);
    }
    expect(expected.status).toBe(404);
    // A game can be published a moment after someone tried its link.
    expect(missing.headers.get('Cache-Control')).toBe('private, no-store');
  });

  // Postgres refuses a NUL in a text parameter, so without this check an
  // anonymous request could turn into a 500 and a Sentry event at will.
  it.each(['a\u0000b', 'a/b', 'a\\b', 'a%b', 'a\nb'])('rejects the unstorable address part %j before the database', async (part) => {
    for (const address of [[part, 'clerk_1'], ['some-game', part]]) {
      const { res, select } = await load([], ...(address as [string, string]));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Game not found' });
      expect(select).not.toHaveBeenCalled();
    }
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it('limits requests per address before doing any work', async () => {
    const refusal = new Response('{}', { status: 429 });
    vi.mocked(rateLimitPublicRoute).mockResolvedValueOnce(refusal as never);
    const { res, select } = await load([]);
    expect(res.status).toBe(429);
    expect(select).not.toHaveBeenCalled();
    expect(rateLimitPublicRoute).toHaveBeenCalledWith(expect.any(NextRequest), 'play-game', 300, 5 * 60 * 1000);
  });

  it('returns only the fields the player uses', async () => {
    const scene = { formatVersion: 3, entities: [] };
    const { res } = await load([[creatorRow], [{ ...publishedRow, publishedSceneData: scene }]]);
    expect(await res.json()).toEqual({
      game: {
        id: 'game-1', title: 'A Game', description: 'Fun', slug: 'some-game',
        version: 3, creatorName: 'GameMaker', sceneData: scene, scripts: false, missing: false,
      },
    });
  });

  it('sends the menus only while published games show them, and never the ones of other scenes', async () => {
    const gameUi = JSON.stringify({ screens: [{ id: 'a', name: 'Menu', sceneIds: null }, { id: 'secret', name: 'Secret', sceneIds: ['other'] }] });
    const snapshot = { formatVersion: 3, entities: [], sceneId: 'main', gameUi };
    const get = async () => (await (await load([[creatorRow], [{ ...publishedRow, publishedSceneData: snapshot }]])).res.json()).game;
    const off = await get();
    expect([off.sceneData, off.missing]).toEqual([{ formatVersion: 3, entities: [] }, true]);
    vi.mocked(arePublishedScriptsOn).mockResolvedValueOnce(true);
    const on = await get();
    expect([on.sceneData.sceneId, on.missing]).toEqual(['main', false]);
    expect(JSON.parse(on.sceneData.gameUi).screens.map(({ id }: { id: string }) => id)).toEqual(['a']);
  });

  it('says whether published games run their scripts, from the switch', async () => {
    vi.mocked(arePublishedScriptsOn).mockResolvedValueOnce(true);
    const { res } = await load([[creatorRow], [{ ...publishedRow, publishedSceneData: { formatVersion: 3, entities: [] } }]]);
    expect((await res.json()).game).toMatchObject({ scripts: true, missing: false });
  });

  it.each(['r2', 'postgres', 'legacy project'])(
    'leaves out the upload names and AI prompts that the editor recorded (%s)',
    async (source) => {
      const scene = {
        formatVersion: 3,
        tilesets: { t1: { assetId: 't1', name: 'jane-doe-tiles', tiles: [] }, t2: null },
        // Editor-only data that is saved in the same object.
        prefabInstances: [{ instanceId: 'i1', prefabId: 'my private prompt', entityId: 'e1' }],
        prefabDefinitions: [{ id: 'p1', name: 'jane-doe-prefab' }],
        musicArrangement: { tracks: [], clips: [{ sourceUrl: 'jane-doe-song.mp3' }] },
        // The engine writes the file name to both places when a model is imported.
        entities: [
          { entityId: 'e1', name: 'Hero', assetRef: { assetId: 'a1', assetName: 'jane-doe-scan.glb', assetType: 'gltf_model' } },
          { entityId: 'e2', name: 'Light', assetRef: null },
          null,
        ],
        assets: {
          a1: { id: 'a1', name: 'jane-doe-scan.glb', kind: 'gltf_model', file_size: 1, source: { type: 'upload', filename: 'jane-doe-scan.glb' } },
          a2: { id: 'a2', name: 'x', kind: 'texture', file_size: 1, source: { type: 'generated', provider: 'p', prompt: 'my private prompt' } },
        },
      };
      isPublishToR2EnabledMock.mockReturnValue(source === 'r2');
      if (source === 'r2') readBundleMock.mockResolvedValue({ sceneData: scene });
      const row = { ...publishedRow, publishedSceneData: source === 'postgres' ? scene : null };
      const { res } = await load([[creatorRow], [row], ...(source === 'legacy project' ? [[{ sceneData: scene }]] : [])]);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain('jane-doe');
      expect(text).not.toContain('private prompt');
      expect(JSON.parse(text).game.sceneData).toEqual({
        formatVersion: 3,
        tilesets: { t1: { assetId: 't1', tiles: [] }, t2: null },
        entities: [
          { entityId: 'e1', name: 'Hero', assetRef: { assetId: 'a1', assetName: '', assetType: 'gltf_model' } },
          scene.entities[1],
          null,
        ],
      });
    },
  );

  // A new engine field that is not sent would be missing only in published games.
  it('sends every field the engine reads, except those left out on purpose', async () => {
    const rust = readFileSync(path.resolve(process.cwd(), '../engine/src/core/scene_file.rs'), 'utf8');
    const body = rust.slice(rust.indexOf('pub struct SceneFile {')).split('\n}')[0];
    const fields = [...body.matchAll(/^\s+pub (\w+):/gm)].map((m) => m[1].replace(/_(\w)/g, (_, c: string) => c.toUpperCase()));
    expect(fields).toContain('entities');
    const scene = Object.fromEntries([...fields, 'tilesets', 'editorOnly'].map((key) => [key, key === 'entities' ? [] : {}]));
    const { res } = await load([[creatorRow], [{ ...publishedRow, publishedSceneData: scene }]]);
    const sent = Object.keys((await res.json()).game.sceneData);
    // gameUi: the player does not draw it yet.
    const withheld = ['assets', 'gameUi'];
    expect(sent.toSorted()).toEqual([...new Set([...fields, 'tilesets'])].filter((key) => !withheld.includes(key)).toSorted());
  });

  it('returns 404 when user is not found', async () => {
    const userChain = mockDbChain([]);

    const mockDb = {
      select: vi.fn().mockReturnValue(userChain),
    };
    vi.mocked(getDb).mockReturnValue(mockDb as never);

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/play/clerk_unknown/my-game');
    const res = await GET(req, { params: Promise.resolve({ userId: 'clerk_unknown', slug: 'my-game' }) });
    const data = await res.json();

    expect(res.status).toBe(404);
    expect(data.error).toBe('Game not found');
  });

  it('returns 404 when game is not found', async () => {
    const userChain = mockDbChain([{ id: 'db-user-1', displayName: 'TestUser' }]);
    const gameChain = mockDbChain([]);

    const mockDb = {
      select: vi.fn()
        .mockReturnValueOnce(userChain)
        .mockReturnValueOnce(gameChain),
    };
    vi.mocked(getDb).mockReturnValue(mockDb as never);

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/play/clerk_1/nonexistent');
    const res = await GET(req, { params: Promise.resolve({ userId: 'clerk_1', slug: 'nonexistent' }) });
    const data = await res.json();

    expect(res.status).toBe(404);
    expect(data.error).toBe('Game not found');
  });

  it('returns 404 when game is not published', async () => {
    const userChain = mockDbChain([{ id: 'db-user-1', displayName: 'TestUser' }]);
    const gameChain = mockDbChain([{
      id: 'game-1', title: 'Draft Game', description: 'WIP',
      slug: 'draft-game', userId: 'db-user-1', status: 'draft',
      projectId: 'proj-1', version: 1,
    }]);

    const mockDb = {
      select: vi.fn()
        .mockReturnValueOnce(userChain)
        .mockReturnValueOnce(gameChain),
    };
    vi.mocked(getDb).mockReturnValue(mockDb as never);

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/play/clerk_1/draft-game');
    const res = await GET(req, { params: Promise.resolve({ userId: 'clerk_1', slug: 'draft-game' }) });
    const data = await res.json();

    expect(res.status).toBe(404);
    expect(data.error).toBe('Game not found');
  });

  it('returns 404 when project scene data is missing', async () => {
    const userChain = mockDbChain([{ id: 'db-user-1', displayName: 'TestUser' }]);
    const gameChain = mockDbChain([{
      id: 'game-1', title: 'Test Game', description: 'Fun game',
      slug: 'test-game', userId: 'db-user-1', status: 'published',
      projectId: 'proj-missing', version: 1,
    }]);
    const projectChain = mockDbChain([]);

    const mockDb = {
      select: vi.fn()
        .mockReturnValueOnce(userChain)
        .mockReturnValueOnce(gameChain)
        .mockReturnValueOnce(projectChain),
      update: vi.fn().mockReturnValue(mockUpdateChain()),
    };
    vi.mocked(getDb).mockReturnValue(mockDb as never);

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/play/clerk_1/test-game');
    const res = await GET(req, { params: Promise.resolve({ userId: 'clerk_1', slug: 'test-game' }) });
    const data = await res.json();

    expect(res.status).toBe(404);
    expect(data.error).toBe('Game not found');
  });

  it('returns game data with scene data on success', async () => {
    const sceneData = { entities: [], metadata: {}, sceneId: 's', gameUi: JSON.stringify({ screens: [{ id: 'a', sceneIds: null }, { id: 'secret', sceneIds: ['other'] }] }) };
    const userChain = mockDbChain([{ id: 'db-user-1', displayName: 'GameMaker' }]);
    const gameChain = mockDbChain([{
      id: 'game-1', title: 'Awesome Game', description: 'Play it!',
      slug: 'awesome-game', userId: 'db-user-1', status: 'published',
      projectId: 'proj-1', version: 3,
    }]);
    const projectChain = mockDbChain([{ sceneData }]);

    const mockDb = {
      select: vi.fn()
        .mockReturnValueOnce(userChain)
        .mockReturnValueOnce(gameChain)
        .mockReturnValueOnce(projectChain),
      update: vi.fn().mockReturnValue(mockUpdateChain()),
    };
    vi.mocked(getDb).mockReturnValue(mockDb as never);

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/play/clerk_1/awesome-game');
    const res = await GET(req, { params: Promise.resolve({ userId: 'clerk_1', slug: 'awesome-game' }) });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.game.id).toBe('game-1');
    expect(data.game.title).toBe('Awesome Game');
    expect(data.game.slug).toBe('awesome-game');
    expect(data.game.version).toBe(3);
    expect(data.game.creatorName).toBe('GameMaker');
    // Published games do not run their scripts in this test, and then their menus are not sent either.
    expect(data.game).toMatchObject({ sceneData: { entities: [], metadata: {} }, scripts: false, missing: true });
    expect(JSON.stringify(data)).not.toContain('gameUi');
  });

  it('serves scene data from the R2 bundle and does NOT query projects when the read succeeds', async () => {
    isPublishToR2EnabledMock.mockReturnValue(true);
    const bundleScene = { entities: [{ id: 'from-r2' }], metadata: { source: 'r2' } };
    readBundleMock.mockResolvedValue({
      sceneData: bundleScene,
      manifest: { version: 2, publishedAt: 'x', slug: 'cdn-game', userId: 'clerk_1' },
    });

    const userChain = mockDbChain([{ id: 'db-user-1', displayName: 'GameMaker' }]);
    const gameChain = mockDbChain([{
      id: 'game-1', title: 'CDN Game', description: 'Fast!',
      slug: 'cdn-game', userId: 'db-user-1', status: 'published',
      projectId: 'proj-1', version: 2, cdnBundleKey: 'games/clerk_1/cdn-game/bundle.json',
    }]);
    // No project chain: if the route queried projects this would be undefined
    // and the test would surface it.
    const select = vi.fn().mockReturnValueOnce(userChain).mockReturnValueOnce(gameChain);
    const mockDb = { select, update: vi.fn().mockReturnValue(mockUpdateChain()) };
    vi.mocked(getDb).mockReturnValue(mockDb as never);

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/play/clerk_1/cdn-game');
    const res = await GET(req, { params: Promise.resolve({ userId: 'clerk_1', slug: 'cdn-game' }) });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.game.sceneData).toEqual(bundleScene);
    expect(readBundleMock).toHaveBeenCalledWith('games/clerk_1/cdn-game/bundle.json', 'clerk_1', 'cdn-game', 2);
    // Two selects only (user + game). A third would mean it fell back to the
    // projects.sceneData query despite a successful R2 read.
    expect(select).toHaveBeenCalledTimes(2);
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it('falls back to Postgres sceneData and logs to Sentry when the R2 read fails', async () => {
    isPublishToR2EnabledMock.mockReturnValue(true);
    readBundleMock.mockRejectedValue(new Error('NoSuchKey'));

    const dbScene = { entities: [{ id: 'from-postgres' }] };
    const userChain = mockDbChain([{ id: 'db-user-1', displayName: 'GameMaker' }]);
    const gameChain = mockDbChain([{
      id: 'game-1', title: 'CDN Game', description: 'Fallback',
      slug: 'cdn-game', userId: 'db-user-1', status: 'published',
      projectId: 'proj-1', version: 2, cdnBundleKey: 'games/clerk_1/cdn-game/bundle.json',
    }]);
    const projectChain = mockDbChain([{ sceneData: dbScene }]);
    const select = vi.fn()
      .mockReturnValueOnce(userChain)
      .mockReturnValueOnce(gameChain)
      .mockReturnValueOnce(projectChain);
    const mockDb = { select, update: vi.fn().mockReturnValue(mockUpdateChain()) };
    vi.mocked(getDb).mockReturnValue(mockDb as never);

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/play/clerk_1/cdn-game');
    const res = await GET(req, { params: Promise.resolve({ userId: 'clerk_1', slug: 'cdn-game' }) });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.game.sceneData).toEqual(dbScene);
    expect(readBundleMock).toHaveBeenCalledTimes(1);
    // Three selects: user + game + the projects fallback query.
    expect(select).toHaveBeenCalledTimes(3);
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    const ctx = captureExceptionMock.mock.calls[0][1] as { stage?: string; slug?: string };
    expect(ctx.stage).toBe('r2-bundle-read');
    expect(ctx.slug).toBe('cdn-game');
  });

  it('stays on the Postgres path when the row has no bundle key even if R2 is enabled', async () => {
    isPublishToR2EnabledMock.mockReturnValue(true);
    const dbScene = { entities: [] };
    const userChain = mockDbChain([{ id: 'db-user-1', displayName: 'GameMaker' }]);
    const gameChain = mockDbChain([{
      id: 'game-1', title: 'Legacy Game', description: 'No bundle',
      slug: 'legacy', userId: 'db-user-1', status: 'published',
      projectId: 'proj-1', version: 1, cdnBundleKey: null,
    }]);
    const projectChain = mockDbChain([{ sceneData: dbScene }]);
    const select = vi.fn()
      .mockReturnValueOnce(userChain)
      .mockReturnValueOnce(gameChain)
      .mockReturnValueOnce(projectChain);
    const mockDb = { select, update: vi.fn().mockReturnValue(mockUpdateChain()) };
    vi.mocked(getDb).mockReturnValue(mockDb as never);

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/play/clerk_1/legacy');
    const res = await GET(req, { params: Promise.resolve({ userId: 'clerk_1', slug: 'legacy' }) });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.game.sceneData).toEqual(dbScene);
    expect(readBundleMock).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])('uses the published snapshot rather than an unpublished project when storage enabled=%s', async (enabled) => {
    isPublishToR2EnabledMock.mockReturnValue(enabled);
    readBundleMock.mockRejectedValue(new Error('R2 unavailable'));
    const publishedSceneData = { entities: [{ id: 'published' }] };
    const select = vi.fn()
      .mockReturnValueOnce(mockDbChain([{ id: 'db-user-1', displayName: 'Creator' }]))
      .mockReturnValueOnce(mockDbChain([{
        id: 'game-1', userId: 'db-user-1', slug: 'snapshot-game', status: 'published',
        title: 'Snapshot', version: 2, projectId: 'project-1',
        cdnBundleKey: 'games/clerk_1/snapshot-game/7179eeca-ffba-48b3-9897-c598813a8bd5/bundle.json',
        publishedSceneData,
      }]));
    vi.mocked(getDb).mockReturnValue({ select, update: vi.fn().mockReturnValue(mockUpdateChain()) } as never);
    const { GET } = await import('./route');
    const response = await GET(new NextRequest('http://localhost/api/play/clerk_1/snapshot-game'), {
      params: Promise.resolve({ userId: 'clerk_1', slug: 'snapshot-game' }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).game.sceneData).toEqual(publishedSceneData);
    expect(select).toHaveBeenCalledTimes(2);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it.each(['r2', 'postgres'])('redacts secret-shaped content from the %s snapshot response', async (source) => {
    const secret = 'sk-ant-api03-0123456789abcdefghijKLMNOPQRSTUVWXYZ';
    const scene = { entities: [], metadata: { diagnostic: secret } };
    isPublishToR2EnabledMock.mockReturnValue(source === 'r2');
    readBundleMock.mockResolvedValue({ sceneData: scene });
    const select = vi.fn()
      .mockReturnValueOnce(mockDbChain([{ id: 'db-user-1' }]))
      .mockReturnValueOnce(mockDbChain([{
        id: 'game-1', status: 'published', slug: 'secret-game', version: 1,
        cdnBundleKey: 'private-key', publishedSceneData: scene,
      }]));
    vi.mocked(getDb).mockReturnValue({ select, update: vi.fn().mockReturnValue(mockUpdateChain()) } as never);
    const { GET } = await import('./route');
    const response = await GET(new NextRequest('http://localhost/api/play/clerk_1/secret-game'), {
      params: Promise.resolve({ userId: 'clerk_1', slug: 'secret-game' }),
    });
    const payload = await response.text();
    expect(response.status).toBe(200);
    expect(payload).not.toContain(secret);
    expect(JSON.parse(payload).game.sceneData.metadata.diagnostic).toContain('REDACTED');
  });

  it('checks publication status before touching object storage', async () => {
    isPublishToR2EnabledMock.mockReturnValue(true);
    const select = vi.fn()
      .mockReturnValueOnce(mockDbChain([{ id: 'db-user-1' }]))
      .mockReturnValueOnce(mockDbChain([{
        id: 'game-1', status: 'flagged', cdnBundleKey: 'private-object',
        publishedSceneData: { entities: [] },
      }]));
    vi.mocked(getDb).mockReturnValue({ select } as never);
    const { GET } = await import('./route');
    const response = await GET(new NextRequest('http://localhost/api/play/clerk_1/held'), {
      params: Promise.resolve({ userId: 'clerk_1', slug: 'held' }),
    });
    expect(response.status).toBe(404);
    expect(readBundleMock).not.toHaveBeenCalled();
  });

  it.each([[], 'invalid', 5])('does not serve malformed stored snapshots %#', async (publishedSceneData) => {
    const select = vi.fn()
      .mockReturnValueOnce(mockDbChain([{ id: 'db-user-1' }]))
      .mockReturnValueOnce(mockDbChain([{ id: 'game-1', status: 'published', publishedSceneData }]));
    vi.mocked(getDb).mockReturnValue({ select } as never);
    const { GET } = await import('./route');
    const response = await GET(new NextRequest('http://localhost/api/play/clerk_1/game'), {
      params: Promise.resolve({ userId: 'clerk_1', slug: 'game' }),
    });
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe('Failed to load game');
  });

  it('returns 500 when an unexpected error occurs', async () => {
    vi.mocked(getDb).mockImplementation(() => {
      throw new Error('DB connection failed');
    });

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/play/clerk_1/test');
    const res = await GET(req, { params: Promise.resolve({ userId: 'clerk_1', slug: 'test' }) });
    const data = await res.json();

    expect(res.status).toBe(500);
    expect(data.error).toBe('Failed to load game');
  });
});
