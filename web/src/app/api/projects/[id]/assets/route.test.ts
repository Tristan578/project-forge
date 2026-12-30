// @vitest-environment node
import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { AssetRefusedError } from '@/lib/projectAssets/inspect';

const mocks = vi.hoisted(() => ({
  enabled: true, denied: null as Response | null, begin: vi.fn(), complete: vi.fn(), list: vi.fn(), remove: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/config/projectAssetStorage', () => ({ isProjectAssetStorageEnabled: () => mocks.enabled }));
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/projectAssets/store', () => ({
  beginAssetUpload: mocks.begin, completeAssetUpload: mocks.complete, listProjectAssets: mocks.list,
  deleteProjectAsset: mocks.remove,
}));
vi.mock('@/lib/auth/api-auth', () => ({
  authenticateRequest: async () => mocks.denied
    ? { ok: false, response: mocks.denied }
    : { ok: true, ctx: { clerkId: 'clerk_1', user: { id: 'user-1', tier: 'starter' } } },
}));
vi.mock('@/lib/rateLimit', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/rateLimit')>(),
  rateLimit: async () => ({ allowed: true, remaining: 1, resetAt: Date.now() + 1000 }),
}));

import { GET, POST } from './route';
import { DELETE } from './[assetId]/route';
import { POST as COMPLETE } from './uploads/[uploadId]/route';

const PROJECT = '0b9f3a52-6d0c-4b1e-9c0e-000000000001';
const UPLOAD = '0b9f3a52-6d0c-4b1e-9c0e-000000000002';
const file = {
  assetId: '0b9f3a52-6d0c-4b1e-9c0e-000000000003', kind: 'texture', name: 'wood.png',
  contentType: 'image/png', byteSize: 5, sha256: 'ab'.repeat(32),
};
const request = (body?: unknown) => new NextRequest('http://localhost:3000/api/projects/x/assets', body === undefined
  ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
const at = (id = PROJECT) => ({ params: Promise.resolve({ id }) });
const upload = (id = PROJECT, uploadId = UPLOAD) => ({ params: Promise.resolve({ id, uploadId }) });

const one = (id = PROJECT, assetId = file.assetId) => ({ params: Promise.resolve({ id, assetId }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.enabled = true;
  mocks.denied = null;
});

it('answers nothing without a sign-in', async () => {
  mocks.denied = NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  for (const answer of [await GET(request(), at()), await POST(request(file), at()), await COMPLETE(request({}), upload()), await DELETE(request(), one())]) {
    expect(answer.status).toBe(401);
  }
  expect(mocks.begin).not.toHaveBeenCalled();
});

it('says that files are not stored here when that is off', async () => {
  mocks.enabled = false;
  for (const answer of [await GET(request(), at()), await POST(request(file), at()), await COMPLETE(request({}), upload()), await DELETE(request(), one())]) {
    expect(answer.status).toBe(503);
    expect((await answer.json()).code).toBe('ASSET_STORAGE_UNAVAILABLE');
  }
});

it.each([
  ['a file over 50 MB', { byteSize: 50 * 1024 * 1024 + 1 }], ['an empty file', { byteSize: 0 }],
  ['a kind it does not know', { kind: 'script' }], ['a hash that is not one', { sha256: 'AB' }],
  ['a type that could split a header', { contentType: 'image/png\r\nx: y' }], ['an id that is not a UUID', { assetId: '../x' }],
])('refuses %s', async (_name, change) => {
  const answer = await POST(request({ ...file, ...change }), at());
  expect(answer.status).toBeGreaterThanOrEqual(400);
  expect(answer.status).toBeLessThan(500);
  expect(mocks.begin).not.toHaveBeenCalled();
});

it('returns the address to upload to', async () => {
  const result = { status: 'upload', uploadId: UPLOAD, upload: { url: 'https://x.test/?a=b', headers: {} } };
  mocks.begin.mockResolvedValue(result);
  const answer = await POST(request(file), at());
  expect(await answer.json()).toEqual(result);
  expect(answer.headers.get('cache-control')).toBe('private, no-store');
  expect(mocks.begin).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1', tier: 'starter' }), PROJECT, file);
});

it('explains a full plan and a full project', async () => {
  mocks.begin.mockResolvedValue({ status: 'over_quota', usedBytes: 490 * 1024 * 1024, limitBytes: 500 * 1024 * 1024 });
  const full = await POST(request(file), at());
  expect(full.status).toBe(403);
  expect(await full.json()).toMatchObject({
    code: 'STORAGE_LIMIT', error: 'Your plan stores 500 MB, and 490 MB are in use. Delete files or projects you do not need, or upgrade.',
  });
  mocks.begin.mockResolvedValue({ status: 'too_many_files' });
  expect((await (await POST(request(file), at())).json()).error).toBe('A project can hold 2000 files.');
});

it('answers 404 for a project or an upload that is not theirs', async () => {
  mocks.begin.mockResolvedValue({ status: 'not_found' });
  mocks.list.mockResolvedValue(null);
  mocks.complete.mockResolvedValue(false);
  for (const answer of [
    await GET(request(), at()), await POST(request(file), at()), await COMPLETE(request({}), upload()),
    await GET(request(), at('nonsense')), await COMPLETE(request({}), upload(PROJECT, 'nonsense')),
  ]) expect(answer.status).toBe(404);
});

it('gives the reason when a file is refused, and hides any other failure', async () => {
  mocks.complete.mockRejectedValue(new AssetRefusedError('The image is damaged.'));
  const refused = await COMPLETE(request({}), upload());
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ code: 'ASSET_REFUSED', error: 'The image is damaged.' });
  mocks.complete.mockRejectedValue(new Error('host db.internal refused'));
  const failed = await COMPLETE(request({}), upload());
  expect(failed.status).toBe(500);
  expect(await failed.text()).not.toContain('db.internal');
});

it('deletes one file of the person who asks', async () => {
  mocks.remove.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('secret'));
  expect((await DELETE(request(), one())).status).toBe(200);
  expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('user-1', PROJECT, file.assetId);
  expect((await DELETE(request(), one())).status).toBe(404);
  const failed = await DELETE(request(), one());
  expect(failed.status).toBe(500);
  expect(await failed.text()).not.toContain('secret');
  expect((await DELETE(request(), one(PROJECT, 'x'))).status).toBe(404);
  expect(mocks.remove).toHaveBeenCalledTimes(3);
});
