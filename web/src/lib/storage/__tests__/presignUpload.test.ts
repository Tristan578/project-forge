// @vitest-environment node
// The real signer: nothing is sent, and what it signs is the point.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { redactSecrets } from '@/lib/security/redactSecrets';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('ASSET_R2_ACCOUNT_ID', 'account');
  vi.stubEnv('ASSET_R2_ACCESS_KEY_ID', '0123456789abcdef0123456789abcdef');
  vi.stubEnv('ASSET_R2_SECRET_ACCESS_KEY', 'secret');
  vi.stubEnv('ASSET_BUCKET_NAME', 'files');
});
afterEach(() => vi.unstubAllEnvs());

it('signs every header that limits the upload', async () => {
  const { presignUpload } = await import('../r2');
  const { url, headers } = await presignUpload('uploads/1', { contentType: 'image/png', byteSize: 5, sha256: '00'.repeat(32) });
  const signed = new URL(url);
  expect(signed.origin + signed.pathname).toBe('https://files.account.r2.cloudflarestorage.com/uploads/1');
  expect(signed.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host;if-none-match;x-amz-checksum-sha256');
  expect(signed.searchParams.get('X-Amz-Expires')).toBe('300');
  expect(signed.searchParams.has('x-amz-checksum-sha256')).toBe(false);
  expect(headers).toEqual({
    'content-type': 'image/png', 'if-none-match': '*', 'x-amz-checksum-sha256': Buffer.alloc(32).toString('base64'),
  });
  // Every answer of the API passes through this; a changed URL would be refused.
  expect(redactSecrets({ url })).toEqual({ url });
});
