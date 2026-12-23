/** What the routes for scenes refuse before they ask the database (#10600). */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth/api-auth', () => ({
  authenticateRequest: vi.fn(async () => ({ ok: true, ctx: { clerkId: 'c', user: { id: 'u', tier: 'pro' } } })),
}));
// The limits have tests of their own.
vi.mock('@/lib/rateLimit', async (original) => ({
  ...(await original<typeof import('@/lib/rateLimit')>()), rateLimit: async () => ({ allowed: true, remaining: 1, resetAt: 0 }),
}));
vi.mock('@/lib/projects/scenes', () => ({ saveProject: vi.fn(), storeSceneVersion: vi.fn(), getSceneVersion: vi.fn(), getPublishedScene: vi.fn() }));
vi.mock('@/lib/projects/service', () => ({ getProject: vi.fn(), updateProject: vi.fn(), deleteProject: vi.fn() }));

import { getSceneVersion, saveProject, storeSceneVersion } from '@/lib/projects/scenes';
import { getProject, updateProject } from '@/lib/projects/service';
import { PUT } from './route';
import { GET as GET_SCENE, PUT as PUT_SCENE } from './scenes/[version]/route';

const id = '7d8f3f0e-55c5-4d0e-8a53-0d7b8f4a1c11';
const version = 'a'.repeat(64);
// Of `{ entities: [] }`, worked out outside of this code.
const HASH = createHash('sha256').update('{"entities":[]}').digest('hex');
const request = (body?: unknown) => new NextRequest('http://localhost/x', body === undefined ? {} : { method: 'PUT', body: JSON.stringify(body) });
const put = (body: unknown) => PUT(request(body), { params: Promise.resolve({ id }) }) as Promise<Response>;
const HASH_OPEN = HASH;
const open = { id: 'a', name: 'Main', isStart: true, version: HASH_OPEN };
const other = { id: 'b', name: 'Level', isStart: false, version };
const save = { sceneData: { entities: [], sceneId: 'a', dialogue: '{}' }, openVersion: HASH_OPEN, baseRevision: 3, baseUpdatedAt: 5, saveId: 's', scenes: [open, other] };

beforeEach(() => { vi.clearAllMocks(); });

describe('PUT /api/projects/[id] with all scenes', () => {
  it('answers with the number of the save', async () => {
    vi.mocked(saveProject).mockResolvedValue({ status: 'saved', saveRevision: 4, updatedAt: new Date(0) });
    const response = await put(save);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ saveRevision: 4, updatedAt: '1970-01-01T00:00:00.000Z' });
    expect(saveProject).toHaveBeenCalledWith('u', 'pro', id, save);
    expect(updateProject).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'conflict', saveRevision: 9, saveId: 't', updatedAt: '2026-01-01T00:00:00.000Z' }, 409, 'SAVE_CONFLICT', { saveRevision: 9, saveId: 't', updatedAt: '2026-01-01T00:00:00.000Z' }],
    [{ status: 'missing', versions: [version] }, 409, 'SCENES_MISSING', { versions: [version] }],
    [{ status: 'storage_full' }, 413, 'STORAGE_FULL', undefined],
    [{ status: 'too_big' }, 413, 'PROJECT_TOO_BIG', undefined],
    [{ status: 'list_required' }, 409, 'SCENES_REQUIRED', undefined],
    [{ status: 'not_found' }, 404, 'NOT_FOUND', undefined],
  ] as const)('answers %o', async (result, status, code, details) => {
    vi.mocked(saveProject).mockResolvedValue(result as never);
    const response = await put(save);
    expect(response.status).toBe(status);
    const body = await response.json() as { code?: string; details?: unknown };
    if (status !== 404) expect(body.code).toBe(code);
    expect(body.details).toEqual(details);
  });

  it.each([
    ['a base without an id for the save', { ...save, saveId: undefined }],
    ['a list without a base', { sceneData: save.sceneData, scenes: save.scenes }],
    ['no open scene', { ...save, sceneData: undefined }],
    ['an open scene that is not in the list', { ...save, sceneData: { sceneId: 'z' } }],
    ['an open scene with another version', { ...save, scenes: [{ ...open, version }, other] }],
    ['no version of the open scene', { ...save, openVersion: undefined }],
    ['no time of the base', { ...save, baseUpdatedAt: undefined }],
    ['a hash that is not the open scene\'s', { ...save, openVersion: version, scenes: [{ ...open, version }, other] }],
    ['a NUL character', { ...save, name: 'a\0' }],
    ['half of an emoji', { ...save, scenes: [open, { ...other, name: '\uD83D' }] }],
    ['two scenes with one id', { ...save, scenes: [open, { ...other, id: 'a' }] }],
    ['no start scene', { ...save, scenes: [{ ...open, isStart: false }, other] }],
    ['two start scenes', { ...save, scenes: [open, { ...other, isStart: true }] }],
    ['something else than a version', { ...save, scenes: [open, { ...other, version: 'x' }] }],
  ])('refuses %s', async (_what, body) => {
    expect((await put(body)).status).toBe(422);
    expect(saveProject).not.toHaveBeenCalled();
  });

  it('tells an editor from before to reload', async () => {
    vi.mocked(updateProject).mockResolvedValue(null);
    vi.mocked(getProject).mockResolvedValue({ id } as never);
    const response = await put({ sceneData: {} });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe('EDITOR_OUTDATED');
  });
});

describe('/api/projects/[id]/scenes/[version]', () => {
  const params = (target: { id: string; version: string }) => ({ params: Promise.resolve(target) });

  it('stores and returns content', async () => {
    vi.mocked(storeSceneVersion).mockResolvedValue('stored');
    expect((await PUT_SCENE(request({ data: { entities: [] } }), params({ id, version: HASH }))).status).toBe(204);
    expect(storeSceneVersion).toHaveBeenCalledWith('u', 'pro', id, HASH, { entities: [] });
    vi.mocked(getSceneVersion).mockResolvedValue({ data: { entities: [] } });
    expect(await (await GET_SCENE(request(), params({ id, version }))).json()).toEqual({ data: { entities: [] } });
  });

  it('works out the hash itself, and says which limit was hit', async () => {
    const answer = async (data: unknown, target = HASH) => {
      const response = await PUT_SCENE(request({ data }), params({ id, version: target })) as Response;
      return [response.status, ((await response.json()) as { code: string }).code];
    };
    expect(await answer({ entities: ['other'] })).toEqual([422, 'WRONG_VERSION']);
    expect(await answer({ entities: ['\uD83D'] })).toEqual([422, 'BAD_TEXT']);
    expect(await answer({ entities: ['x'.repeat(4_400_000)] })).toEqual([413, 'SCENE_TOO_BIG']);
    expect(storeSceneVersion).not.toHaveBeenCalled();
    vi.mocked(storeSceneVersion).mockResolvedValue('storage_full');
    expect(await answer({ entities: [] })).toEqual([413, 'STORAGE_FULL']);
  });

  it('answers 404 for what this person does not have, and for anything that is not an id', async () => {
    vi.mocked(storeSceneVersion).mockResolvedValue('not_found');
    vi.mocked(getSceneVersion).mockResolvedValue(null);
    expect((await PUT_SCENE(request({ data: { entities: [] } }), params({ id, version: HASH }))).status).toBe(404);
    expect((await GET_SCENE(request(), params({ id, version }))).status).toBe(404);
    vi.clearAllMocks();
    expect((await GET_SCENE(request(), params({ id: 'x', version }))).status).toBe(404);
    expect((await PUT_SCENE(request({ data: {} }), params({ id, version: 'x' }))).status).toBe(404);
    expect(getSceneVersion).not.toHaveBeenCalled();
    expect(storeSceneVersion).not.toHaveBeenCalled();
  });
});
