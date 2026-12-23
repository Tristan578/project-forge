import {
  S3Client,
  PutObjectCommand,
  CopyObjectCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { ASSET_STORAGE_ENV } from '@/lib/config/assetStorage';
import { localAssetEndpoint } from '@/lib/config/projectAssetStorage';

let client: S3Client | null = null;

function getR2Client(): S3Client {
  if (client) return client;

  const accountId = process.env[ASSET_STORAGE_ENV.accountId];
  const accessKeyId = process.env[ASSET_STORAGE_ENV.accessKeyId];
  const secretAccessKey = process.env[ASSET_STORAGE_ENV.secretAccessKey];

  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error(
      `R2 storage not configured. Set ${ASSET_STORAGE_ENV.accountId}, ${ASSET_STORAGE_ENV.accessKeyId}, ${ASSET_STORAGE_ENV.secretAccessKey}.`
    );
  }

  const local = localAssetEndpoint();
  client = new S3Client({
    region: 'auto',
    endpoint: local ?? `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: local !== null,
    credentials: { accessKeyId, secretAccessKey },
  });

  return client;
}

function getBucket(): string {
  const bucket = process.env[ASSET_STORAGE_ENV.bucketName];
  if (!bucket) throw new Error(`${ASSET_STORAGE_ENV.bucketName} not configured`);
  return bucket;
}

/**
 * The CDN host for asset URLs, with any configured scheme normalised away.
 *
 * `CDN_URL` is documented as a bare hostname, and both sides of this module have
 * to agree on that. They did not: `uploadToR2` unconditionally prepended
 * `https://`, so a value like `https://cdn.example.com` minted
 * `https://https://cdn.example.com/<key>`. That URL still parses, but its host
 * is `https`, so `resolveOwnedAssetKey` could never match it back to a key and
 * every later cleanup for that asset silently no-opped, orphaning the object in
 * R2. Normalising in one place is what keeps the mint and the match symmetric.
 *
 * Returns '' when unset or unparseable; callers treat that as "not configured".
 */
function getCdnHost(): string {
  const raw = (process.env.CDN_URL ?? '').trim();
  if (!raw) return '';
  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`).host;
  } catch {
    return '';
  }
}

/**
 * Upload a file buffer to R2.
 * Returns the public CDN URL and the storage key.
 * Throws if CDN_URL is not configured, since callers treat the URL as absolute.
 */
export async function uploadToR2(
  key: string,
  body: Buffer | Uint8Array | ReadableStream<Uint8Array>,
  contentType: string
): Promise<{ url: string; key: string }> {
  const r2 = getR2Client();
  const bucket = getBucket();

  const cdn = getCdnHost();
  if (!cdn) {
    throw new Error(
      'CDN_URL not configured, or not a parseable host. Cannot produce a valid asset URL without it.'
    );
  }

  await r2.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );

  const url = `https://${cdn}/${key}`;

  return { url, key };
}

/**
 * Bound the complete operation, including body consumption. The explicit race
 * also releases the request when a transport does not honor AbortSignal.
 */
async function withR2Deadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 3000,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('R2 operation timed out'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Write a private object without deriving or advertising a public CDN URL.
 *
 * @param key Exact destination key already validated by the caller.
 * @param body Bytes to write to the configured private assets bucket.
 * @param contentType MIME type recorded with the object.
 * @returns Resolves after creation; an existing key is never overwritten and no CDN URL is generated.
 * @throws On configuration, conditional-write, transport, or three-second deadline failure.
 */
export async function putPrivateObjectToR2(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  await withR2Deadline((abortSignal) => getR2Client().send(
    new PutObjectCommand({
      Bucket: getBucket(), Key: key, Body: body, ContentType: contentType,
      CacheControl: 'private, no-store',
      IfNoneMatch: '*',
    }),
    { abortSignal },
  ));
}

/** Reading, checking and copying a file of up to 50 MB takes longer than the default. */
const FILE_TIMEOUT_MS = 30_000;

/** What a presigned upload must send. */
export interface PresignedUpload {
  url: string;
  headers: Record<string, string>;
}

/**
 * Sign an upload of exactly one file, straight from a browser.
 *
 * Every header is part of the signature, so the URL cannot be used for another type or
 * size, or twice. The SDK leaves `content-type` unsigned and moves the checksum into the
 * URL unless told otherwise.
 *
 * @param key Destination, chosen by the server.
 * @param file What the browser says it will send. Check the object again after the upload.
 * @param file.sha256 Lower-case hex.
 */
export async function presignUpload(
  key: string,
  file: { contentType: string; byteSize: number; sha256: string },
): Promise<PresignedUpload> {
  const checksum = Buffer.from(file.sha256, 'hex').toString('base64');
  const url = await getSignedUrl(
    getR2Client(),
    new PutObjectCommand({
      Bucket: getBucket(), Key: key, ContentType: file.contentType, ContentLength: file.byteSize,
      IfNoneMatch: '*', ChecksumSHA256: checksum,
    }),
    {
      expiresIn: 300,
      signableHeaders: new Set(['host', 'content-type', 'content-length', 'if-none-match', 'x-amz-checksum-sha256']),
      unhoistableHeaders: new Set(['x-amz-checksum-sha256']),
    },
  );
  return {
    url,
    headers: { 'content-type': file.contentType, 'if-none-match': '*', 'x-amz-checksum-sha256': checksum },
  };
}

/** Replace an object with an empty one, or write an empty one where there is none. */
export async function emptyInR2(key: string): Promise<void> {
  await withR2Deadline((abortSignal) => getR2Client().send(
    new PutObjectCommand({ Bucket: getBucket(), Key: key, Body: '', ContentType: 'application/octet-stream' }),
    { abortSignal },
  ));
}

/**
 * Read a whole object of at most `maxBytes`.
 * @returns Its bytes, and the ETag to name in {@link copyInR2}; null when there is no such object.
 * @throws When it is larger, or on a storage failure.
 */
export async function readFileFromR2(
  key: string, maxBytes: number,
): Promise<{ bytes: Uint8Array; etag: string } | null> {
  return withR2Deadline(async (abortSignal) => {
    try {
      const object = await getR2Client().send(new GetObjectCommand({ Bucket: getBucket(), Key: key }), { abortSignal });
      if (!object.Body || !object.ETag) throw new Error('R2 object returned no readable body');
      if ((object.ContentLength ?? Infinity) > maxBytes) throw new Error('R2 object is larger than allowed');
      return { bytes: await object.Body.transformToByteArray(), etag: object.ETag };
    } catch (error) {
      if (error instanceof Error && error.name === 'NoSuchKey') return null;
      throw error;
    }
  }, FILE_TIMEOUT_MS);
}

/** Copy an object, unless it has changed since `etag` was read. */
export async function copyInR2(from: string, to: string, etag: string, contentType: string): Promise<void> {
  await withR2Deadline((abortSignal) => getR2Client().send(
    new CopyObjectCommand({
      Bucket: getBucket(), Key: to, CopySource: `${getBucket()}/${from}`, CopySourceIfMatch: etag,
      ContentType: contentType, MetadataDirective: 'REPLACE',
    }),
    { abortSignal },
  ), FILE_TIMEOUT_MS);
}

/** Read a small JSON object through authenticated S3 access within three seconds.
 *
 * @param key Exact object key already validated for ownership by the caller.
 * @returns The complete response body as text; JSON parsing belongs to the caller.
 * @throws On configuration, missing/unreadable object, transport, or three-second deadline failure.
 */
export async function getObjectFromR2(key: string): Promise<string> {
  return withR2Deadline(async (abortSignal) => {
    const response = await getR2Client().send(
      new GetObjectCommand({ Bucket: getBucket(), Key: key }),
      { abortSignal },
    );
    const body = response.Body;
    if (!body || typeof body.transformToString !== 'function') {
      throw new Error('R2 object returned no readable body');
    }
    return body.transformToString();
  });
}

/**
 * S3/R2 hard limit on how many keys a single DeleteObjects request accepts.
 * Cloudflare R2 implements the S3 DeleteObjects API with the same 1000-key cap.
 */
const R2_DELETE_BATCH_SIZE = 1000;

/**
 * Ceiling on how many keys one best-effort sweep will attempt.
 *
 * 5000 keys = 5 DeleteObjects round-trips, which fits comfortably inside a
 * serverless function budget. Without a ceiling, a seller with a pathological
 * number of assets would turn account deletion into an unbounded loop and blow
 * the function timeout — which, because the DB transaction commits first, would
 * abort the sweep at an arbitrary point with no record of what was left behind.
 * Anything past the ceiling is reported via `truncated` so the caller can log
 * it for reconciliation instead.
 */
export const MAX_R2_SWEEP_KEYS = 5000;

export interface R2DeleteSweepResult {
  /** Keys actually attempted (after de-duplication and truncation). */
  requested: number;
  /** Keys R2 reported as removed (a missing key counts as removed). */
  deleted: number;
  /** Keys R2 refused or that a transport failure took down with them. */
  failedKeys: string[];
  /** Human-readable failure reasons, for logging to monitoring. */
  errors: string[];
  /** True when the input exceeded MAX_R2_SWEEP_KEYS and the tail was skipped. */
  truncated: boolean;
}

/**
 * Best-effort batch delete of many R2 objects.
 *
 * This function NEVER throws — not on a misconfigured client, not on a network
 * failure, not on a per-key S3 error. Callers use it on the tail end of
 * user-facing destructive operations (account deletion, asset replacement)
 * where an object-storage hiccup must not fail the operation the user asked
 * for: an orphaned object costs storage, whereas a half-failed account deletion
 * costs the user their account in an undefined state. Every failure is returned
 * in `failedKeys`/`errors` so the caller can log it to monitoring, and the keys
 * remain enumerable by the `assets/{sellerId}/` prefix for later reconciliation.
 *
 * Batching: keys are de-duplicated, capped at MAX_R2_SWEEP_KEYS, and sent in
 * DeleteObjects requests of at most R2_DELETE_BATCH_SIZE keys each — so the
 * number of round-trips is bounded by construction (≤5), never one request
 * per object.
 */
export async function deleteManyFromR2(keys: string[]): Promise<R2DeleteSweepResult> {
  const unique = Array.from(
    new Set(keys.filter((key): key is string => typeof key === 'string' && key.length > 0))
  );
  const truncated = unique.length > MAX_R2_SWEEP_KEYS;
  const target = truncated ? unique.slice(0, MAX_R2_SWEEP_KEYS) : unique;

  const result: R2DeleteSweepResult = {
    requested: target.length,
    deleted: 0,
    failedKeys: [],
    errors: [],
    truncated,
  };

  if (target.length === 0) return result;

  let r2: S3Client;
  let bucket: string;
  try {
    r2 = getR2Client();
    bucket = getBucket();
  } catch (error: unknown) {
    // R2 not configured (e.g. a preview deploy without storage credentials).
    // Report, do not throw — the caller's operation must still succeed.
    result.failedKeys = target;
    result.errors.push(error instanceof Error ? error.message : String(error));
    return result;
  }

  for (let i = 0; i < target.length; i += R2_DELETE_BATCH_SIZE) {
    const batch = target.slice(i, i + R2_DELETE_BATCH_SIZE);
    try {
      const response = await withR2Deadline((abortSignal) => r2.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
        { abortSignal },
      ));
      const batchErrors = (response as { Errors?: { Key?: string; Code?: string; Message?: string }[] } | undefined)
        ?.Errors ?? [];
      for (const failure of batchErrors) {
        result.failedKeys.push(failure.Key ?? '<unknown key>');
        result.errors.push(
          `${failure.Key ?? '<unknown key>'}: ${failure.Code ?? 'Error'} ${failure.Message ?? ''}`.trim()
        );
      }
      result.deleted += batch.length - batchErrors.length;
    } catch (error: unknown) {
      result.failedKeys.push(...batch);
      result.errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  return result;
}

/**
 * Resolve a stored asset URL to the R2 key we are allowed to act on.
 *
 * Returns null unless the URL parses, is served from the configured CDN host,
 * and its key sits under the owning seller's own `assets/{sellerId}/{assetId}/`
 * prefix — the exact shape `buildAssetKey` produces.
 *
 * The prefix check is a security boundary, not a tidiness check: sellers can
 * set `previewUrl` / `assetFileUrl` to an arbitrary string via
 * PATCH /api/marketplace/seller/assets/[id], so trusting the stored URL would
 * let one seller point at another seller's key and have us delete it (or mint a
 * signed download URL for it).
 */
export function resolveOwnedAssetKey(
  url: string | null | undefined,
  sellerId: string,
  assetId: string
): string | null {
  if (!url || !sellerId || !assetId) return null;

  const cdnHost = getCdnHost();
  if (!cdnHost) {
    // Distinct from a URL that merely fails to match: this is a fault on our
    // side, and it makes cleanup no-op for every asset of every seller. Staying
    // silent here is what turns one bad env var into unbounded orphaned objects.
    console.warn(
      '[r2] CDN_URL is unset or unparseable — cannot resolve owned asset keys, so asset cleanup will delete nothing.'
    );
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!parsed.host || parsed.host !== cdnHost) return null;

  // `new URL()` already normalises away any `..` segments in the path.
  const key = parsed.pathname.replace(/^\/+/, '');
  if (!key.startsWith(`assets/${sellerId}/${assetId}/`)) return null;

  return key;
}

/**
 * Suffix of the JSON sidecar the asset post-processing Worker writes back beside
 * every object created in the asset bucket.
 *
 * `infra/asset-postprocess/worker.mjs` (`STATUS_SUFFIX`) consumes bucket-wide
 * R2 object-create notifications for `spawnforge-assets` — the same bucket this
 * module writes marketplace uploads to — and PUTs a `<key>.status.json` record
 * next to each artifact it validates. The sidecar therefore:
 *   - lives under the same `assets/{sellerId}/{assetId}/` prefix as the object,
 *   - is keyed to the uploading seller, and
 *   - is recorded nowhere in Postgres.
 *
 * So a sweep driven off DB rows has to derive it. Without that, deleting a
 * marketplace object leaves its sidecar behind forever, and account deletion
 * leaves per-user JSON in the bucket after the account is gone.
 */
export const ASSET_STATUS_SIDECAR_SUFFIX = '.status.json';

/**
 * Expand object keys to also cover each key's status sidecar.
 *
 * Each input key is followed immediately by `<key>.status.json`. A key that is
 * already a sidecar is passed through unchanged rather than growing a second
 * suffix. Deleting a sidecar that was never written is a no-op in R2, so it is
 * always safe to ask for one.
 */
export function withStatusSidecars(keys: string[]): string[] {
  const expanded: string[] = [];
  for (const key of keys) {
    expanded.push(key);
    if (!key.endsWith(ASSET_STATUS_SIDECAR_SUFFIX)) {
      expanded.push(`${key}${ASSET_STATUS_SIDECAR_SUFFIX}`);
    }
  }
  return expanded;
}

/**
 * Check if a file exists in R2.
 * Returns false only for NotFound errors; rethrows all other errors.
 */
export async function existsInR2(key: string): Promise<boolean> {
  const r2 = getR2Client();
  const bucket = getBucket();

  try {
    await r2.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (error: unknown) {
    const isNotFound =
      (error instanceof Error && error.name === 'NotFound') ||
      (typeof error === 'object' && error !== null && '$metadata' in error &&
        (error as { $metadata: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404);
    if (isNotFound) return false;
    throw error;
  }
}

/**
 * Generate a time-limited signed download URL for a private R2 object.
 * Default expiry: 1 hour.
 */
export async function getSignedDownloadUrl(
  key: string,
  expiresInSeconds = 3600
): Promise<string> {
  const r2 = getR2Client();
  const bucket = getBucket();

  return getSignedUrl(
    r2,
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { expiresIn: expiresInSeconds }
  );
}

/**
 * Build a deterministic storage key for marketplace assets.
 * Format: assets/{sellerId}/{assetId}/{type}/{filename}
 */
export function buildAssetKey(
  sellerId: string,
  assetId: string,
  filename: string,
  type: 'file' | 'preview'
): string {
  const sanitized = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `assets/${sellerId}/${assetId}/${type}/${sanitized}`;
}
