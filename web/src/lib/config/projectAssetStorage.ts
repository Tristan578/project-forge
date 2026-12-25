// Relative imports: next.config.ts loads this file, and does not resolve `@/`.
import { e2eHooksEnabled } from '../e2e/testHooks';
import { ASSET_STORAGE_ENV } from './assetStorage';

/**
 * Whether files imported in the editor are stored with their project (#10565).
 *
 * Off unless `PROJECT_ASSETS_ENABLED` is exactly `true`, because the credentials alone
 * do not mean that the bucket is ready: browsers also need its CORS rule. The steps are
 * in `docs/operations/project-assets.md`.
 */
export function isProjectAssetStorageEnabled(): boolean {
  return process.env.PROJECT_ASSETS_ENABLED === 'true' &&
    Object.values(ASSET_STORAGE_ENV).every((name) => Boolean(process.env[name]));
}

/** The bucket's origin for the CSP of pages that load project files, or null when off. */
export function projectAssetOrigin(): string | null {
  if (!isProjectAssetStorageEnabled()) return null;
  const local = localAssetEndpoint();
  if (local) return new URL(local).origin;
  const host = `${process.env[ASSET_STORAGE_ENV.bucketName]}.${process.env[ASSET_STORAGE_ENV.accountId]}.r2.cloudflarestorage.com`;
  // It goes into a header, so refuse anything that is not a plain host name.
  if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error('The asset bucket or account name is not valid in a host name');
  return `https://${host}`;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A local S3 endpoint for development and CI, from `ASSET_R2_ENDPOINT`. Ignored in a real
 * production build, and refused if it is not on this machine.
 */
export function localAssetEndpoint(): string | null {
  const value = process.env.ASSET_R2_ENDPOINT;
  if (!value || !e2eHooksEnabled()) return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  // The value is not echoed: it could hold credentials.
  if (!url || !/^https?:$/.test(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error('ASSET_R2_ENDPOINT must be an http(s) URL on localhost');
  }
  return value;
}
