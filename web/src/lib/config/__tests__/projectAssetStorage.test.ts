// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectAssetTotalLimit } from '../projectAssets';
import { isProjectAssetStorageEnabled, localAssetEndpoint, projectAssetOrigin } from '../projectAssetStorage';
import { buildCspRouteRules } from '@/lib/security/csp';

beforeEach(() => {
  vi.stubEnv('PROJECT_ASSETS_ENABLED', 'true');
  vi.stubEnv('ASSET_R2_ACCOUNT_ID', 'account');
  vi.stubEnv('ASSET_R2_ACCESS_KEY_ID', 'key');
  vi.stubEnv('ASSET_R2_SECRET_ACCESS_KEY', 'secret');
  vi.stubEnv('ASSET_BUCKET_NAME', 'files');
  vi.stubEnv('ASSET_R2_ENDPOINT', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('the switch', () => {
  it('needs the setting and every credential', () => {
    expect(isProjectAssetStorageEnabled()).toBe(true);
    for (const name of ['PROJECT_ASSETS_ENABLED', 'ASSET_R2_ACCOUNT_ID', 'ASSET_R2_SECRET_ACCESS_KEY', 'ASSET_BUCKET_NAME']) {
      vi.stubEnv(name, '');
      expect(isProjectAssetStorageEnabled(), name).toBe(false);
      vi.stubEnv(name, name === 'PROJECT_ASSETS_ENABLED' ? 'true' : 'x');
    }
    vi.stubEnv('PROJECT_ASSETS_ENABLED', '1');
    expect(isProjectAssetStorageEnabled()).toBe(false);
  });
});

describe('the origin in the CSP', () => {
  const policies = () => buildCspRouteRules({ assetOrigin: projectAssetOrigin(), devUnsafeEval: false })
    .flatMap((rule) => rule.headers).filter((header) => header.key === 'Content-Security-Policy').map((header) => header.value);

  /** Whether a source of the policy is a bucket of R2. */
  const isBucket = (source: string) => URL.canParse(source) && /(^|\.)r2\.cloudflarestorage\.com$/.test(new URL(source).hostname);

  it('is the exact bucket, for connections only', () => {
    expect(projectAssetOrigin()).toBe('https://files.account.r2.cloudflarestorage.com');
    const [first] = policies();
    const naming = first.split(';').map((directive) => directive.trim().split(' '))
      .filter(([, ...sources]) => sources.some(isBucket));
    expect(naming.map(([name]) => name)).toEqual(['connect-src']);
    expect(naming[0].at(-1)).toBe('https://files.account.r2.cloudflarestorage.com');
  });
  it('is absent when files are not stored', () => {
    vi.stubEnv('PROJECT_ASSETS_ENABLED', '');
    expect(projectAssetOrigin()).toBeNull();
    expect(policies().flatMap((policy) => policy.split(/[; ]+/)).filter(isBucket)).toEqual([]);
  });
  it('cannot add anything to the header', () => {
    vi.stubEnv('ASSET_BUCKET_NAME', "x; script-src *");
    expect(() => projectAssetOrigin()).toThrow(/not valid/);
  });
});

describe('a local endpoint', () => {
  it('must be on this machine', () => {
    vi.stubEnv('ASSET_R2_ENDPOINT', 'http://localhost:8787/cdn-cgi/local/r2/s3');
    expect(projectAssetOrigin()).toBe('http://localhost:8787');
    vi.stubEnv('ASSET_R2_ENDPOINT', 'https://user:pass@evil.example');
    expect(() => localAssetEndpoint()).toThrow('ASSET_R2_ENDPOINT must be an http(s) URL on localhost');
  });
  it('is ignored in production', () => {
    vi.stubEnv('ASSET_R2_ENDPOINT', 'http://localhost:8787');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_E2E_HOOKS', '');
    expect(localAssetEndpoint()).toBeNull();
  });
});

it('gives an unknown plan the smallest limit', () => {
  expect(projectAssetTotalLimit('constructor')).toBe(projectAssetTotalLimit('starter'));
  expect(projectAssetTotalLimit('pro')).toBeGreaterThan(projectAssetTotalLimit('creator'));
});
