// @vitest-environment node
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LookupAddress } from 'node:dns';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

vi.mock('server-only', () => ({}));
const auth = vi.hoisted(() => ({ signedIn: true }));
vi.mock('@/lib/auth/api-auth', () => ({
  authenticateRequest: async () => (auth.signedIn
    ? { ok: true, ctx: { clerkId: 'c', user: { id: 'user_1', tier: 'creator' } } }
    : { ok: false, response: new NextResponse('Unauthorized', { status: 401 }) }),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: async () => ({ allowed: true, remaining: 9, resetAt: 0 }) }));
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/bridges/bridgeManager', () => ({ discoverTool: vi.fn() }));
vi.mock('@/lib/bridges/asepriteBridge', () => ({ executeOperation: vi.fn() }));
// The guard itself is real. Only the names are made up.
const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns', () => ({ lookup }));

import { executeOperation } from '@/lib/bridges/asepriteBridge';
import { discoverTool } from '@/lib/bridges/bridgeManager';
import type { BridgeToolConfig } from '@/lib/bridges/types';
import { captureException } from '@/lib/monitoring/sentry-server';
import { decodePng, type DecodedImage } from '@/lib/sprites/decodePng';
import { makePng, pngOf } from '@/lib/sprites/__tests__/makePng';
import { POST } from './route';

const written: string[] = [];
/** What `drawFrames.lua` does, without Aseprite: the pixel data as a PNG, and the sheet that describes it. */
const draw: typeof executeOperation = async (_binary, { params }) => {
  const { width, height } = params as { width: number; height: number };
  const palette = String(params.paletteColors).split(',');
  const pixels = [...Buffer.from(String(params.pixelData), 'hex')]
    .map((index) => (index ? [...Buffer.from(palette[index - 1], 'hex'), 255] : [0, 0, 0, 0]));
  const rows = Array.from({ length: height }, (_, y) => [0, ...pixels.slice(y * width, (y + 1) * width).flat()]);
  written.push(String(params.outputPng), String(params.outputJson));
  mkdirSync(dirname(written[0]), { recursive: true });
  writeFileSync(String(params.outputPng), makePng({ width, height }, rows));
  writeFileSync(String(params.outputJson), JSON.stringify({ frames: [{ frame: { x: 0, y: 0, w: width, h: height }, duration: 100 }] }));
  return { success: true, outputFiles: [] };
};

const aseprite = (status: BridgeToolConfig['status']): BridgeToolConfig => ({
  id: 'aseprite', name: 'Aseprite', paths: { linux: '/a', darwin: '/a', win32: '/a' }, activeVersion: '1.3', status,
});
const photo = pngOf(120, 120, (x, y) => `#${[x, y, (x * y) % 256].map((v) => (v * 2 % 256).toString(16).padStart(2, '0')).join('')}ff`);
const base64 = photo.toString('base64');
const send = async (body: object) => {
  const response = await POST(new NextRequest('http://test/api/bridges/aseprite/reference', { method: 'POST', body: JSON.stringify(body) }));
  return { status: response.status, body: response.status === 401 ? null : await response.json() };
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.signedIn = true;
  written.length = 0;
  vi.mocked(discoverTool).mockResolvedValue(aseprite('connected'));
  vi.mocked(executeOperation).mockImplementation(draw);
});

describe('POST /api/bridges/aseprite/reference', () => {
  it('turns a picture into a sprite of 32 x 32 with at most the asked number of colours', async () => {
    const { status, body } = await send({ image: { base64 }, width: 32, height: 32, maxColors: 8 });
    expect(status).toBe(200);
    const { image: sprite } = decodePng(Buffer.from(body.sprite.base64, 'base64'), 64) as { image: DecodedImage };
    expect([sprite.width, sprite.height]).toEqual([32, 32]);
    const colors = new Set<string>();
    for (let y = 0; y < 32; y += 1) for (let x = 0; x < 32; x += 1) colors.add(Buffer.from(sprite.pixel(x, y).slice(0, 3)).toString('hex'));
    expect(colors.size).toBeGreaterThan(1);
    expect(colors.size).toBeLessThanOrEqual(8);
    expect([...colors].sort()).toEqual([...body.palette].sort());
    expect(written.filter(existsSync)).toEqual([]);
  });

  it.each([
    'https://169.254.169.254/latest/meta-data/', 'https://10.0.0.5/hero.png', 'https://localhost/hero.png',
    'https://[::1]/hero.png', 'http://93.184.216.34/hero.png', 'https://inside.example/hero.png',
  ])('refuses %s', async (url) => {
    lookup.mockImplementation((_name: string, _options: object, done: (error: null, found: LookupAddress[]) => void) =>
      done(null, [{ address: '192.168.1.10', family: 4 }]));
    const { status, body } = await send({ image: { url }, width: 32, height: 32 });
    expect([status, body.error]).toEqual([400, expect.stringMatching(/^That link cannot be used/)]);
    expect(executeOperation).not.toHaveBeenCalled();
  });

  it('refuses what it cannot use, with the reason', async () => {
    const ask = (change: object) => send({ image: { base64 }, width: 32, height: 32, ...change });
    expect((await ask({ image: { base64: Buffer.from('GIF89a').toString('base64') } })).body.error).toMatch(/Only PNG/);
    expect((await ask({ image: { base64: pngOf(2, 2, () => '#00000000').toString('base64') } })).body.error).toMatch(/Nothing is visible/);
    for (const change of [{ width: 65 }, { height: 0 }, { maxColors: 33 }, { image: { base64, url: 'https://a.example/' } }, { image: {} }]) {
      expect((await ask(change)).status).toBe(422);
    }
    auth.signedIn = false;
    expect((await ask({})).status).toBe(401);
    expect(executeOperation).not.toHaveBeenCalled();
  });

  it('fetches nothing where Aseprite is missing', async () => {
    vi.mocked(discoverTool).mockResolvedValue(aseprite('not_found'));
    const { status } = await send({ image: { url: 'https://inside.example/hero.png' }, width: 32, height: 32 });
    expect(status).toBe(503);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('keeps the words of the bridge out of the answer', async () => {
    vi.mocked(executeOperation).mockResolvedValue({ success: false, outputFiles: [], error: '/tmp/spawnforge-bridge/x.lua: stderr' });
    const { status, body } = await send({ image: { base64 }, width: 32, height: 32 });
    expect(status).toBe(502);
    expect(JSON.stringify(body)).not.toMatch(/spawnforge-bridge|\.lua|stderr/);
    expect(captureException).toHaveBeenCalled();
  });
});
