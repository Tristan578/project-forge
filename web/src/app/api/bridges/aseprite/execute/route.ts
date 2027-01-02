import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiMiddleware } from '@/lib/api/middleware';
import { executeOperation } from '@/lib/bridges/asepriteBridge';
import { decodeInputSprite, INPUT_SPRITE_LIMITS } from '@/lib/bridges/asepriteInput';
import type { SheetFrame } from '@/lib/bridges/asepriteDraw';
import { discoverTool } from '@/lib/bridges/bridgeManager';
import type { BridgeToolConfig } from '@/lib/bridges/types';
import { ALLOWED_TEMPLATES } from '@/lib/bridges/luaTemplates';
import { captureException } from '@/lib/monitoring/sentry-server';
import { BRIDGE_CACHE_TTL_MS } from '@/lib/config/timeouts';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';

/**
 * Template params that name files on the server. The templates hand them to
 * `saveAs` / `app.open`, so taking them from a client let a caller choose where
 * the server writes and what it opens (#10271). Clients may not send them; the
 * server generates every path itself and deletes the files afterwards.
 */
const SERVER_PATH_PARAMS = new Set(['outputPath', 'inputPath', 'outputPng', 'outputJson']);

/**
 * The operations this route runs, and the only ones it advertises. An explicit
 * list rather than `ALLOWED_TEMPLATES` minus exclusions, so a template added
 * later is not exposed to clients by default.
 */
const ROUTE_OPERATIONS = [
  'createSprite', 'createAnimation', 'editSprite', 'applyPalette', 'exportSheet',
] as const;
const ROUTE_OPERATION_SET: ReadonlySet<string> = new Set(ROUTE_OPERATIONS);
const ALLOWED_LIST = ROUTE_OPERATIONS.join(', ');

/**
 * Templates only server code may run. `drawFrames` needs server-generated
 * output paths and is reached through `drawPixelArt`, which validates the pixel
 * data and returns the sheet.
 */
const SERVER_ONLY_TEMPLATES = new Set(['drawFrames']);

/**
 * Templates that begin with `app.open("{{inputPath}}")`. The client may not
 * name that path (above): it sends the sprite's bytes, and the server writes
 * them to a temp file of its own for Aseprite to open (#10283).
 */
const INPUT_SPRITE_TEMPLATES = new Set(['editSprite', 'applyPalette', 'exportSheet']);

/**
 * Size limits for what a client may ask Aseprite to build. The template
 * loader's numeric check (0-99999) exists to reject non-numbers, not to bound
 * work: 99999 x 99999 x 99999 frames passes it. The route returns the saved
 * file's bytes, so every byte Aseprite writes is read into memory and sent
 * back; both the request and the file are capped here. (Not exported: a
 * Next.js route file may export only route handlers and config.)
 */
const SPRITE_LIMITS = {
  maxDimension: INPUT_SPRITE_LIMITS.maxDimension,
  maxFrames: INPUT_SPRITE_LIMITS.maxFrames,
  maxOutputBytes: 8 * 1024 * 1024,
} as const;

const SIZE_PARAMS: Record<string, number> = {
  width: SPRITE_LIMITS.maxDimension,
  height: SPRITE_LIMITS.maxDimension,
  newWidth: SPRITE_LIMITS.maxDimension,
  newHeight: SPRITE_LIMITS.maxDimension,
  frameCount: SPRITE_LIMITS.maxFrames,
};

function oversizedParams(params: Record<string, unknown>): string[] {
  return Object.entries(SIZE_PARAMS)
    .filter(([key, max]) => key in params && Number(params[key]) > max)
    .map(([key, max]) => `${key} (max ${max})`);
}

const asepriteExecuteSchema = z.object({
  operation: z.string().min(1).max(100),
  params: z.record(z.string(), z.unknown()).nullish(),
  // The form `createSprite` returns, so its answer can be sent straight back.
  sprite: z.object({ base64: z.string() }).nullish(),
});

/** A path of the server's own, in the bridge's temp directory. */
function tempPath(extension: string): string {
  return join(tmpdir(), 'spawnforge-bridge', `${randomUUID()}.${extension}`).replace(/\\/g, '/');
}

/** Where each frame is in an exported sheet. Aseprite's JSON also names the server's file, so only this leaves. */
function readSheetFrames(path: string): SheetFrame[] {
  const sheet = JSON.parse(readFileSync(path, 'utf-8')) as {
    frames: Array<{ frame: Omit<SheetFrame, 'durationMs'>; duration: number }>;
  };
  return sheet.frames.map(({ frame, duration }) => ({ ...frame, durationMs: duration }));
}

// Cache discovered tool config to avoid spawning a child process on every request
let cachedTool: { config: BridgeToolConfig; expiresAt: number } | null = null;

async function getCachedTool(): Promise<BridgeToolConfig> {
  const now = Date.now();
  if (cachedTool && now < cachedTool.expiresAt) {
    return cachedTool.config;
  }
  const config = await discoverTool('aseprite');
  cachedTool = { config, expiresAt: now + BRIDGE_CACHE_TTL_MS };
  return config;
}

async function POST_impl(req: NextRequest) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:bridges-aseprite-execute:${id}`, max: 10, windowSeconds: 60, distributed: false },
    validate: asepriteExecuteSchema,
  });
  if (mid.error) return mid.error;

  try {
    const { operation, params, sprite } = mid.body as z.infer<typeof asepriteExecuteSchema>;

    if (SERVER_ONLY_TEMPLATES.has(operation)) {
      return NextResponse.json(
        { error: `Operation "${operation}" is not available through this route` },
        { status: 400 }
      );
    }

    // Runtime allowlist check. Both lists must agree: the route's own, and the
    // template loader's (which `executeOperation` enforces again).
    if (!ROUTE_OPERATION_SET.has(operation) || !ALLOWED_TEMPLATES.has(operation)) {
      return NextResponse.json(
        { error: `Unknown operation: "${operation}". Allowed: ${ALLOWED_LIST}` },
        { status: 400 }
      );
    }

    const clientPaths = Object.keys(params ?? {}).filter((key) => SERVER_PATH_PARAMS.has(key));
    if (clientPaths.length > 0) {
      return NextResponse.json(
        { error: `File paths are chosen by the server. Remove: ${clientPaths.join(', ')}` },
        { status: 400 }
      );
    }

    const oversized = oversizedParams(params ?? {});
    if (oversized.length > 0) {
      return NextResponse.json(
        { error: `Sprite too large. Reduce: ${oversized.join(', ')}` },
        { status: 400 }
      );
    }

    let inputBytes: Buffer | null = null;
    if (INPUT_SPRITE_TEMPLATES.has(operation)) {
      const input = decodeInputSprite(sprite?.base64);
      if (!input.ok) return NextResponse.json({ error: input.error }, { status: 400 });
      inputBytes = input.bytes;
    }
    // Without colours the template would empty the sprite's palette.
    if (operation === 'applyPalette' && !params?.paletteColors) {
      return NextResponse.json(
        { error: 'applyPalette needs paletteColors: hex colours separated by commas' },
        { status: 400 }
      );
    }

    const tool = await getCachedTool();
    if (tool.status !== 'connected') {
      return NextResponse.json(
        { error: `Aseprite not available: ${tool.status}` },
        { status: 503 }
      );
    }

    const plat = process.platform as 'darwin' | 'win32' | 'linux';
    const binaryPath = tool.paths[plat];
    if (!binaryPath) {
      return NextResponse.json(
        { error: 'No Aseprite binary path for current platform' },
        { status: 503 }
      );
    }

    // Every operation saves to a destination; it is the server's, under its
    // temp directory. The saved bytes ARE the result, so they are read into
    // memory before the file is removed (the same read-then-delete order as
    // `drawPixelArt`), and only the bytes leave — never the path.
    const isSheet = operation === 'exportSheet';
    const outputPath = tempPath(isSheet ? 'png' : 'aseprite');
    const jsonPath = tempPath('json');
    const inputPath = tempPath('aseprite');
    let result;
    let saved: Buffer | null = null;
    let frames: SheetFrame[] | undefined;
    let tooLarge = false;
    try {
      if (inputBytes) {
        mkdirSync(dirname(inputPath), { recursive: true });
        writeFileSync(inputPath, inputBytes);
      }
      result = await executeOperation(binaryPath, {
        name: operation,
        params: {
          ...(params ?? {}),
          ...(inputBytes && { inputPath }),
          ...(isSheet ? { outputPng: outputPath, outputJson: jsonPath } : { outputPath }),
        },
      });
      // The size is checked before the read, so an oversized file is never
      // loaded.
      if (result.success && existsSync(outputPath)) {
        if (statSync(outputPath).size > SPRITE_LIMITS.maxOutputBytes) {
          tooLarge = true;
        } else {
          if (isSheet) frames = readSheetFrames(jsonPath);
          saved = readFileSync(outputPath);
        }
      }
    } finally {
      for (const path of [outputPath, jsonPath, inputPath]) {
        try {
          unlinkSync(path);
        } catch {
          /* never written */
        }
      }
    }

    // Aseprite ran and the bridge works; the sprite it built is simply too big
    // to send back. The bridge-failure text below ("check Aseprite is
    // installed ... try again") would name the wrong cause and a retry with the
    // same parameters fails the same way, so this case says what to change.
    if (tooLarge) {
      return NextResponse.json(
        {
          success: false,
          error: 'The sprite Aseprite produced is too large to return (over 8 MiB). '
            + 'Try a smaller size or fewer frames.',
        },
        { status: 413 }
      );
    }

    // Forwarding `result` verbatim is a leak on the SUCCESS path (#9736): a
    // BridgeResult carries `stdout`, `stderr` and `error: stderr || ...`, which
    // hold the child_process message — the full command line and the temp Lua
    // script path under the server's tmpdir. The catch below already says the
    // intent ("avoid leaking internal paths or system details"); this is the
    // half that was not doing it. The rule cannot see this shape: no catch, no
    // construction it can follow, so only a test can hold the line.
    if (!result.success || saved === null) {
      captureException(
        new Error(
          result.success
            ? `Aseprite reported success but saved no file: ${operation}`
            : `Aseprite operation failed: ${operation}`,
        ),
        {
          route: '/api/bridges/aseprite/execute',
          operation,
          exitCode: result.exitCode,
          stderr: result.stderr,
        },
      );
      // Fixed text rather than `stderr`, which names the child_process command
      // line and the temp Lua script path — AND actionable, for the same reason
      // the sibling `status` route is: this bridge runs on the USER's machine
      // and they are the only person who can fix it. "Check Sentry for details"
      // named a next step the person on the other end cannot take; Sentry is an
      // internal developer tool they have no access to.
      return redactedJson(
        {
          success: false,
          error:
            'The Aseprite operation did not complete. Check that Aseprite is installed and the '
            + 'local bridge is running, then try again.',
        },
        { status: 502 },
      );
    }

    // No `outputFiles`: a BridgeResult's file list would be server paths, and
    // the one file this route produced is returned in full below.
    return redactedJson({
      success: true,
      sprite: {
        format: isSheet ? 'png' : 'aseprite',
        contentType: isSheet ? 'image/png' : 'application/octet-stream',
        base64: saved.toString('base64'),
      },
      ...(frames && { frames }),
      metadata: result.metadata,
    });
  } catch (err) {
    captureException(err, { route: '/api/bridges/aseprite/execute' });
    // Fixed text to avoid leaking internal paths or system details; the full
    // error is captured by Sentry above. Same wording as the `!result.success`
    // branch — the user cannot tell the two apart and the remedy is identical.
    return redactedJson(
      {
        error:
          'The Aseprite operation did not complete. Check that Aseprite is installed and the '
          + 'local bridge is running, then try again.',
      },
      { status: 500 }
    );
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const POST = withEgressGuard(POST_impl);
