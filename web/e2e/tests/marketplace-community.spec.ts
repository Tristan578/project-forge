import { test, expect } from '@playwright/test';
import { E2E_TIMEOUT_LOAD_MS } from '../constants';

/**
 * #8603: Community gallery — the consumer-discovery surface for published
 * games. It is the ONLY discovery page that renders without auth or a seeded
 * DB in CI (`'use cache'`, no Clerk gate), so it is the natural browser-level
 * complement to the API-layer marketplace + play coverage.
 *
 * The "Featured" section only renders when featuredGames.length > 0 (a seeded
 * DB), so it is asserted conditionally; the page header and breadcrumbs are
 * deterministic in CI.
 */
test.describe('Community Gallery @ui', () => {
  test('renders the gallery header', async ({ page }) => {
    await page.goto('/community');
    await page.waitForLoadState('domcontentloaded');

    await expect(
      page.getByRole('heading', { name: 'Community Gallery', level: 1 })
    ).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });
  });

  test('renders breadcrumbs with a Community crumb', async ({ page }) => {
    await page.goto('/community');
    await page.waitForLoadState('domcontentloaded');

    const breadcrumb = page.locator('nav[aria-label="Breadcrumb"]');
    await expect(breadcrumb).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });

    // On /community the items passed to <Breadcrumbs> are
    // [{ label: 'Community', href: '/community' }] (href is a required
    // BreadcrumbItem field), so 'Community' is the TERMINAL crumb -> rendered as a non-link
    // <span aria-current="page">, NOT a <Link>. Assert the current-page span.
    await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText('Community');
    // The prepended 'Home' entry is non-terminal, so it IS a real link.
    await expect(breadcrumb.getByRole('link', { name: 'Home' })).toBeVisible();
  });

  test('Featured section renders when featured games exist (seeded DB only)', async ({ page }) => {
    await page.goto('/community');
    await page.waitForLoadState('domcontentloaded');

    // Featured is conditional on seeded data — only assert it when present so
    // the test stays deterministic in a DB-less CI env.
    const featured = page.getByRole('heading', { name: 'Featured', level: 2 });
    if ((await featured.count()) > 0) {
      await expect(featured.first()).toBeVisible();
    }
  });

  test.describe('synthetic gallery details', () => {
    // Only this network-fixture test needs routing isolation. Production PWA
    // registration can otherwise claim the page between listing and detail GETs.
    test.use({ serviceWorkers: 'block' });

    test('real wheel leaves the scrollable community page in place behind game details', async ({ page, context }) => {
      // Own synthetic fixtures: neither the public site's live games nor an
      // authenticated account is needed to exercise the actual modal consumer.
      const games = Array.from({ length: 20 }, (_, index) => ({
        id: `scroll-test-${index}`, title: `Scroll Test ${index}`, description: null,
        slug: `scroll-test-${index}`, authorName: 'Test author', authorId: 'test-author',
        playCount: 0, likeCount: 0, avgRating: 0, ratingCount: 0, commentCount: 0,
        tags: [], thumbnail: null, cdnUrl: null, createdAt: '2026-12-30T00:00:00Z',
      }));
      await context.route(url => url.pathname === '/api/community/games', route => route.fulfill({ json: { games, hasMore: false } }));
      await context.route(url => url.pathname === '/api/community/games/featured', route => route.fulfill({ json: { games: [] } }));
      await context.route(url => url.pathname === '/api/community/tags', route => route.fulfill({ json: { tags: [] } }));
      const detailPath = '/api/community/games/scroll-test-8';
      await context.route(url => url.pathname === detailPath, route => route.fulfill({ json: {
        game: { ...games[8], ratingBreakdown: [], forkCount: 0, forkedFrom: null, comments: [] },
      } }));

      await page.goto('/community');
      const card = page.getByRole('button', { name: 'View Scroll Test 8' });
      await expect(card).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });
      await card.scrollIntoViewIfNeeded();
      const scrollY = () => page.evaluate(() => window.scrollY);
      const before = await scrollY();
      expect(before).toBeGreaterThan(0);
      // Ensure there is enough scroll range available for a wheel to actually
      // move the page; a page already at the bottom could pass vacuously.
      expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight - window.scrollY)).toBeGreaterThan(200);
      const [detailResponse] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === detailPath),
        card.click(),
      ]);
      expect(detailResponse.status()).toBe(200);
      expect((await detailResponse.json()).game.id).toBe(games[8].id);
      const dialog = page.getByRole('dialog', { name: 'Scroll Test 8' });
      await expect(dialog).toBeVisible();
      await expect.poll(() => scrollY()).toBe(before);

      // The dialog root is a fixed backdrop; its 16px inset contains no scrollable
      // inner content. Mouse input is sent by the browser, not a fabricated JS
      // WheelEvent. Observe the frames in which the browser applies the wheel.
      const backdropY = await page.evaluate(() => Math.floor(window.innerHeight / 2));
      expect(await dialog.evaluate((el, y) => document.elementFromPoint(5, y) === el, backdropY)).toBe(true);
      await page.mouse.move(5, backdropY);
      await page.mouse.wheel(0, 400);
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
      expect(await scrollY()).toBe(before);

      await dialog.getByRole('button', { name: /close/i }).click();
      await expect(dialog).not.toBeVisible();
      await expect.poll(() => scrollY()).toBe(before);
      await page.mouse.move(5, backdropY);
      await page.mouse.wheel(0, 400);
      await expect.poll(() => scrollY()).toBeGreaterThan(before);
    });
  });
});
