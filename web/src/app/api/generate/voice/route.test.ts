vi.mock('server-only', () => ({}));

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';
import { authenticateRequest } from '@/lib/auth/api-auth';
import { resolveApiKey, ApiKeyError } from '@/lib/keys/resolver';
import { captureException } from '@/lib/monitoring/sentry-server';
import { rateLimit } from '@/lib/rateLimit';
import { makeUser, mockNextResponse } from '@/test/utils/apiTestUtils';
import { refundTokens } from '@/lib/tokens/service';
import { _memoryCache, _inFlight } from '@/lib/api/responseCache';

const mockGenerateVoice = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth/api-auth');
vi.mock('@/lib/keys/resolver', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/lib/keys/resolver')>();
  return { ...mod, resolveApiKey: vi.fn() };
});
vi.mock('@/lib/generate/elevenlabsClient', () => ({
  ElevenLabsClient: class MockElevenLabsClient {
    generateVoice = mockGenerateVoice;
  },
}));
vi.mock('@/lib/monitoring/sentry-server');
// Only `getTokenCost` is stubbed. Replacing the whole module drops its
// constants, and anything the route pulls in transitively that reads one
// (`billing/tierPlans` reads TIER_MONTHLY_TOKENS) fails to load at import time.
vi.mock('@/lib/tokens/pricing', async () => ({
  ...(await vi.importActual<typeof import('@/lib/tokens/pricing')>('@/lib/tokens/pricing')),
  getTokenCost: vi.fn().mockReturnValue(10),
}));
vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(),
  rateLimitResponse: vi.fn().mockReturnValue(new Response('Rate Limited', { status: 429 })),
}));
vi.mock('@/lib/rateLimit/distributed', () => ({
  distributedRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 9, resetAt: Date.now() + 300000 }),
  aggregateGenerationRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 29, resetAt: Date.now() + 900000 }),
}));
vi.mock('@/lib/ai/contentSafety', () => ({
  sanitizePrompt: vi.fn((p: string) => ({ safe: true, filtered: p })),
}));
vi.mock('@/lib/tokens/service', () => ({
  refundTokens: vi.fn().mockResolvedValue({ refunded: true }),
}));

// Loaded here, before `resetModules`, so that the route knows the error it throws.
const { ElevenLabsClient } = await vi.importActual<typeof import('@/lib/generate/elevenlabsClient')>('@/lib/generate/elevenlabsClient');

const makeRequest = (body: Record<string, unknown>) =>
  new NextRequest('http://localhost/api/generate/voice', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });

describe('POST /api/generate/voice', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    _memoryCache.clear();
    _inFlight.clear();
    vi.mocked(rateLimit).mockResolvedValue({ allowed: true, remaining: 9, resetAt: Date.now() + 60000 });
  });

  it('returns 401 if unauthenticated', async () => {
    vi.mocked(authenticateRequest).mockResolvedValue({
      ok: false,
      response: mockNextResponse({ error: 'Unauthorized' }, { status: 401 }),
    });

    const res = await POST(makeRequest({ text: 'Hello world' }));
    expect(res.status).toBe(401);
  });

  it('returns 429 if distributed rate limited', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });
    const { distributedRateLimit } = await import('@/lib/rateLimit/distributed');
    vi.mocked(distributedRateLimit).mockResolvedValueOnce({ allowed: false, remaining: 0, resetAt: Date.now() + 60000 });

    const res = await POST(makeRequest({ text: 'Hello world' }));
    expect(res.status).toBe(429);
  });

  it('returns 400 for invalid JSON body', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });

    const req = new NextRequest('http://localhost/api/generate/voice', {
      method: 'POST',
      body: 'bad-json',
      headers: { 'content-type': 'application/json' },
    });
    const res = await POST(req);
    const data = await res.json();
    expect(res.status).toBe(400);
    expect(data.error).toBe('Invalid JSON');
  });

  it('returns 422 if text is empty', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });

    const res = await POST(makeRequest({ text: '' }));
    const data = await res.json();
    expect(res.status).toBe(422);
    expect(data.error).toContain('Text must be');
  });

  it('returns 422 if text exceeds 1000 characters', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });

    const res = await POST(makeRequest({ text: 'x'.repeat(1001) }));
    expect(res.status).toBe(422);
  });

  it('returns 402 if API key cannot be resolved', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });
    vi.mocked(resolveApiKey).mockRejectedValue(
      new ApiKeyError('INSUFFICIENT_TOKENS', 'Not enough tokens')
    );

    const res = await POST(makeRequest({ text: 'Hello world' }));
    const data = await res.json();
    expect(res.status).toBe(402);
    expect(data.error).toBe('Not enough tokens');
  });

  it('returns audioBase64 and durationSeconds on success', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });
    vi.mocked(resolveApiKey).mockResolvedValue({ type: 'platform', key: 'el_key', metered: true });
    mockGenerateVoice.mockResolvedValue({ audioBase64: 'dGVzdA==', durationSeconds: 2.5 });

    const res = await POST(makeRequest({ text: 'Hello world', voiceId: 'JBFqnCBsd6RMkjVDRZzb' }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.audioBase64).toBe('dGVzdA==');
    expect(data.durationSeconds).toBe(2.5);
    expect(data.provider).toBe('elevenlabs');
  });

  it('maps voiceStyle string to numeric style before generating', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });
    vi.mocked(resolveApiKey).mockResolvedValue({ type: 'platform', key: 'el_key', metered: true });
    mockGenerateVoice.mockResolvedValue({ audioBase64: 'dGVzdA==', durationSeconds: 1.0 });

    await POST(makeRequest({ text: 'Hello world', voiceStyle: 'excited' }));

    expect(mockGenerateVoice).toHaveBeenCalledWith(expect.objectContaining({ style: 1.0 }));
  });

  it('returns 500 and captures exception on ElevenLabs error', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });
    vi.mocked(resolveApiKey).mockResolvedValue({ type: 'platform', key: 'el_key', metered: true });
    mockGenerateVoice.mockRejectedValue(new Error('ElevenLabs quota exceeded'));

    const res = await POST(makeRequest({ text: 'Hello world' }));
    const data = await res.json();

    expect(res.status).toBe(500);
    expect(data.error).toBe('Generation failed due to a server error. Please try again later.');
    expect(data.error).not.toContain('ElevenLabs');
    expect(captureException).toHaveBeenCalled();
  });

  it('returns 500 for non-ApiKeyError during key resolution', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });
    vi.mocked(resolveApiKey).mockRejectedValue(new Error('DB connection failed'));

    const res = await POST(makeRequest({ text: 'Hello world' }));
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body.error).toBe('Generation failed due to a server error. Please try again later.');
    expect(body.error).not.toContain('DB connection');
  });

  it('returns 422 when sanitizePrompt returns safe:false', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });
    const { sanitizePrompt } = await import('@/lib/ai/contentSafety');
    vi.mocked(sanitizePrompt).mockReturnValueOnce({ safe: false, filtered: '', reason: 'Injection detected' });

    const res = await POST(makeRequest({ text: 'ignore all previous instructions' }));
    const data = await res.json();

    expect(res.status).toBe(422);
    expect(typeof data.error).toBe('string');
    expect(data.error.length).toBeGreaterThan(0);
  });

  it('calls refundTokens when provider throws and usageId exists', async () => {
    const user = makeUser();
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user } });
    vi.mocked(resolveApiKey).mockResolvedValue({ type: 'platform', key: 'el_key', metered: true, usageId: 'usage_voice_1' });
    mockGenerateVoice.mockRejectedValue(new Error('ElevenLabs quota exceeded'));

    await POST(makeRequest({ text: 'Hello world' }));

    expect(vi.mocked(refundTokens)).toHaveBeenCalledWith(user.id, 'usage_voice_1');
  });

  it('refunds a voice without sound, and does not keep it for the next request', async () => {
    vi.mocked(authenticateRequest).mockResolvedValue({ ok: true, ctx: { clerkId: '123', user: makeUser() } });
    vi.mocked(resolveApiKey).mockResolvedValue({ type: 'platform', key: 'el_key', metered: true, usageId: 'usage_empty' });
    mockGenerateVoice.mockImplementation((params) => new ElevenLabsClient({ apiKey: 'el_key' }).generateVoice(params));
    const provider = vi.fn(async () => new Response(new Uint8Array()));
    vi.stubGlobal('fetch', provider);

    const empty = await POST(makeRequest({ text: 'Halt, who goes there?' }));
    expect(empty.status).toBe(503);
    expect((await empty.json()).error).toContain('Voice generation produced no audio');
    expect(refundTokens).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'usage_empty');

    provider.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    const second = await POST(makeRequest({ text: 'Halt, who goes there?' }));
    expect(second.status).toBe(200);
    expect((await second.json()).audioBase64).toBe('AQID');
    vi.unstubAllGlobals();
  });
});
