vi.mock('server-only', () => ({}));

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { authenticateClerkSession } from '@/lib/auth/api-auth';
import { getUserByClerkId } from '@/lib/auth/user-service';
import { getDb } from '@/lib/db/client';

vi.mock('@/lib/auth/api-auth');
vi.mock('@/lib/auth/user-service');
vi.mock('@/lib/db/client');
vi.mock('@/lib/db/schema', () => ({
  publishedGames: { userId: 'userId', slug: 'slug', projectId: 'projectId', status: 'status' },
}));

describe('GET /api/publish/check-slug', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.mocked(authenticateClerkSession).mockResolvedValue({
      ok: true as const,
      clerkId: 'clerk_1',
    });
    vi.mocked(getUserByClerkId).mockResolvedValue({ id: 'user_1' } as never);
  });

  it('should return 401 when not authenticated', async () => {
    const mockResponse = new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
    vi.mocked(authenticateClerkSession).mockResolvedValue({
      ok: false as const,
      response: mockResponse as never,
    });

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/publish/check-slug?slug=test');
    const res = await GET(req);

    expect(res.status).toBe(401);
  });

  it('should return available true when user not found', async () => {
    vi.mocked(getUserByClerkId).mockResolvedValue(null as never);

    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/publish/check-slug?slug=test');
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.available).toBe(true);
  });

  it('should return available false when slug param missing', async () => {
    const { GET } = await import('./route');
    const req = new NextRequest('http://localhost:3000/api/publish/check-slug');
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.available).toBe(false);
  });

  it.each([
    ['new-game', 'p1', { available: true }],
    ['mine', 'p1', { available: true, isThisGame: true }],
    ['mine', 'p2', { available: false, suggestion: 'mine-3' }],
    // Reserved, or not a link at all.
    ['play', 'p1', { available: false, suggestion: 'play-game' }],
    ['No Link', 'p1', { available: false, suggestion: 'no-link' }],
  ])('answers for %s in %s', async (slug, projectId, expected) => {
    const where = vi.fn().mockResolvedValue([{ slug: 'mine', projectId: 'p1' }, { slug: 'mine-2', projectId: 'p3' }]);
    vi.mocked(getDb).mockReturnValue({ select: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ where }) }) } as never);
    const { GET } = await import('./route');
    const res = await GET(new NextRequest(`http://localhost:3000/api/publish/check-slug?slug=${encodeURIComponent(slug)}&projectId=${projectId}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ address: `/play/clerk_1/${slug}`, ...expected });
  });
});
