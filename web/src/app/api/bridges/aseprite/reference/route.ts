import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withApiMiddleware } from '@/lib/api/middleware';
import { redactedJson } from '@/lib/api/errors';
import { drawPixelArt, PIXEL_ART_LIMITS } from '@/lib/bridges/asepriteDraw';
import { pixelArtFromImage } from '@/lib/bridges/asepriteReference';
import { discoverTool } from '@/lib/bridges/bridgeManager';
import { captureException } from '@/lib/monitoring/sentry-server';
import { withEgressGuard } from '@/lib/security/egressGuard';
import { fetchPublicFile } from '@/lib/security/fetchPublicFile';
import { decodePng } from '@/lib/sprites/decodePng';

/** What a picture may be before it is made small. */
const REFERENCE_LIMITS = {
  // In base64 a third larger, which stays under the 4.5 MB that a request may carry.
  maxSentBytes: 3 * 1024 * 1024,
  maxFetchedBytes: 8 * 1024 * 1024,
  maxSide: 2048,
  fetchTimeoutMs: 10_000,
} as const;

const side = z.number().int().min(1).max(PIXEL_ART_LIMITS.maxSize);
const referenceSchema = z.object({
  image: z.union([
    z.strictObject({ base64: z.string().min(1).max(Math.ceil(REFERENCE_LIMITS.maxSentBytes / 3) * 4) }),
    z.strictObject({ url: z.string().min(1).max(2000) }),
  ]),
  width: side,
  height: side,
  maxColors: z.number().int().min(1).max(PIXEL_ART_LIMITS.maxColors).default(16),
});

const failed = () => redactedJson(
  {
    error: 'The Aseprite operation did not complete. Check that Aseprite is installed and the '
      + 'local bridge is running, then try again.',
  },
  { status: 502 },
);

/**
 * POST: a pixel-art version of a reference picture, drawn in Aseprite (#10274). The picture is a
 * PNG, sent as base64 or behind a public https link. Answers with the sprite as a PNG of exactly
 * `width` x `height` and its palette of at most `maxColors` colours. No model is asked.
 */
async function POST_impl(req: NextRequest) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:bridges-aseprite-reference:${id}`, max: 10, windowSeconds: 60, distributed: false },
    validate: referenceSchema,
  });
  if (mid.error) return mid.error;
  const { image, width, height, maxColors } = mid.body as z.infer<typeof referenceSchema>;

  try {
    // First, so that a server without Aseprite does not fetch pictures for nothing.
    const tool = await discoverTool('aseprite');
    const binaryPath = tool.paths[process.platform as 'darwin' | 'win32' | 'linux'];
    if (tool.status !== 'connected' || !binaryPath) {
      return redactedJson({ error: `Aseprite not available: ${tool.status}` }, { status: 503 });
    }

    const file = 'url' in image
      ? await fetchPublicFile(image.url, {
          contentTypes: ['image/png'],
          maxBytes: REFERENCE_LIMITS.maxFetchedBytes,
          timeoutMs: REFERENCE_LIMITS.fetchTimeoutMs,
        })
      : { ok: true as const, bytes: Buffer.from(image.base64, 'base64') };
    if (!file.ok) return redactedJson({ error: file.error }, { status: 400 });
    const decoded = decodePng(file.bytes, REFERENCE_LIMITS.maxSide);
    if (!decoded.ok) return redactedJson({ error: decoded.error }, { status: 400 });
    const art = pixelArtFromImage(decoded.image, { width, height, maxColors });
    if (!art) return redactedJson({ error: 'Nothing is visible in this picture.' }, { status: 400 });

    const drawn = await drawPixelArt(binaryPath, art);
    if (!drawn.success) {
      // Its text names files of the server, so it goes to Sentry only.
      captureException(new Error('Aseprite did not draw the reference'), {
        route: '/api/bridges/aseprite/reference', detail: drawn.error,
      });
      return failed();
    }
    return redactedJson({
      success: true,
      sprite: { format: 'png', contentType: 'image/png', base64: drawn.png.toString('base64') },
      width,
      height,
      palette: art.palette,
    });
  } catch (error) {
    captureException(error, { route: '/api/bridges/aseprite/reference' });
    return failed();
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const POST = withEgressGuard(POST_impl);
