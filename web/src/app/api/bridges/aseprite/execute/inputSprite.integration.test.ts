// @vitest-environment node
/**
 * The operations on an existing sprite (#10283), from the request to the
 * answer, with the real templates and the real bridge. Only Aseprite itself is
 * replaced: a small program that is started the same way, reads the Lua script
 * it is given, opens the file that the script opens and writes the files that
 * the script saves, with a recorded answer for the sheet.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { asepriteFile } from '@/lib/bridges/__tests__/asepriteFile';

vi.mock('server-only', () => ({}));

const { discoverTool } = vi.hoisted(() => ({ discoverTool: vi.fn() }));
vi.mock('@/lib/bridges/bridgeManager', () => ({ discoverTool }));
vi.mock('@/lib/auth/api-auth', () => ({
  authenticateRequest: vi.fn().mockResolvedValue({
    ok: true as const,
    ctx: { clerkId: 'clerk_1', user: { id: 'user_1', tier: 'creator' } },
  }),
}));

import { POST } from './route';

const FAKE_ASEPRITE = `#!${process.execPath}
const fs = require('fs');
const lua = fs.readFileSync(process.argv[4], 'utf-8');
const path = (pattern) => (lua.match(pattern) || [])[1];
const input = path(/app\\.open\\("([^"]*)"\\)/);
const output = path(/saveAs\\("([^"]*)"\\)/) || path(/textureFilename = "([^"]*)"/);
const json = path(/dataFilename = "([^"]*)"/);
fs.writeFileSync(process.env.FAKE_ASEPRITE_LOG, JSON.stringify({ lua, paths: [input, output, json] }));
if (!input || !fs.existsSync(input)) { console.log('ERROR:Could not open file'); process.exit(0); }
fs.writeFileSync(output, Buffer.concat([Buffer.from('saved:'), fs.readFileSync(input)]));
if (json) {
  fs.writeFileSync(json, JSON.stringify({
    frames: [
      { filename: '0', frame: { x: 0, y: 0, w: 32, h: 16 }, duration: 100 },
      { filename: '1', frame: { x: 32, y: 0, w: 32, h: 16 }, duration: 250 },
    ],
    meta: { image: output, size: { w: 64, h: 16 } },
  }));
}
console.log('OK');
`;

let dir: string;
let log: string;
const SPRITE = asepriteFile();

function run(body: Record<string, unknown>) {
  return POST(new NextRequest('http://test/api/bridges/aseprite/execute', {
    method: 'POST',
    body: JSON.stringify({ sprite: { base64: SPRITE.toString('base64') }, ...body }),
  }));
}

function aseprite(): { lua: string; paths: string[] } {
  const { lua, paths } = JSON.parse(readFileSync(log, 'utf-8')) as { lua: string; paths: Array<string | null> };
  return { lua, paths: paths.filter((path): path is string => path !== null) };
}

// The stand-in is started through its first line, which Windows does not read.
describe.skipIf(process.platform === 'win32')('operations on a sprite that the caller sends', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'fake-aseprite-'));
    log = join(dir, 'log.json');
    writeFileSync(join(dir, 'aseprite'), FAKE_ASEPRITE);
    chmodSync(join(dir, 'aseprite'), 0o755);
    vi.stubEnv('FAKE_ASEPRITE_LOG', log);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    rmSync(log, { force: true });
    discoverTool.mockResolvedValue({
      status: 'connected',
      paths: { [process.platform]: join(dir, 'aseprite') },
    });
  });

  it.each([
    ['editSprite', { newWidth: 64, newHeight: 32 }, 'tonumber("64")'],
    ['applyPalette', { paletteColors: 'FF0000,00FF00' }, '{ "FF0000", "00FF00" }'],
  ])('%s opens a temp copy and returns the changed sprite', async (operation, params, inScript) => {
    const res = await run({ operation, params });
    const raw = await res.text();

    expect(res.status, raw).toBe(200);
    const { sprite } = JSON.parse(raw);
    expect(sprite).toMatchObject({ format: 'aseprite', contentType: 'application/octet-stream' });
    expect(Buffer.from(sprite.base64, 'base64')).toEqual(Buffer.concat([Buffer.from('saved:'), SPRITE]));

    const { lua, paths } = aseprite();
    expect(lua).toContain(inScript);
    expect(paths).toHaveLength(2);
    for (const path of paths) {
      expect(path).toMatch(/spawnforge-bridge\/[0-9a-f-]+\.aseprite$/);
      expect(raw).not.toContain(path);
      expect(existsSync(path)).toBe(false);
    }
  });

  it('exportSheet returns the picture and where each frame is in it', async () => {
    const res = await run({ operation: 'exportSheet' });
    const raw = await res.text();

    expect(res.status, raw).toBe(200);
    const body = JSON.parse(raw);
    expect(body.sprite).toMatchObject({ format: 'png', contentType: 'image/png' });
    expect(Buffer.from(body.sprite.base64, 'base64')).toEqual(Buffer.concat([Buffer.from('saved:'), SPRITE]));
    expect(body.frames).toEqual([
      { x: 0, y: 0, w: 32, h: 16, durationMs: 100 },
      { x: 32, y: 0, w: 32, h: 16, durationMs: 250 },
    ]);

    // Aseprite's own JSON names the server's file (`meta.image`).
    const { paths } = aseprite();
    expect(paths).toHaveLength(3);
    expect(raw).not.toContain('spawnforge-bridge');
    for (const path of paths) expect(existsSync(path)).toBe(false);
  });
});
