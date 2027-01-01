import { test, expect } from '@playwright/test';
import { clerkTestingEnv, installClerkTestingToken, signInThroughForm } from '../helpers/clerkSession';
import { E2E_TIMEOUT_AUTH_MS, E2E_TIMEOUT_LOAD_MS } from '../constants';

/**
 * The signup/auth journey against a real Clerk TEST instance (#8632, F40).
 *
 * Runs ONLY in CI's `test-e2e-auth` job, through `playwright.auth.config.ts`,
 * whose global setup (`e2e/lib/clerkGlobalSetup.ts`) issues a Clerk testing
 * token and publishes it for these workers. These specs are tagged `@auth`,
 * not `@ui`, on purpose: the @ui shard runs with NO Clerk keys, because keys
 * there would switch the proxy to clerkMiddleware for every editor spec and,
 * under `next start` (NODE_ENV=production), take `/dev` out of the public
 * routes (`buildPublicRoutes({ includeDev: false })` in src/proxy.ts).
 *
 * Without keys (fork PRs, a local run) the whole block skips. On trusted CI
 * (`E2E_CLERK_TEST_REQUIRED=true`) a skip is impossible by construction: the
 * global setup throws when keys are missing, and `requiredRunReporter` fails
 * the run if any test here reports `skipped`.
 */
test.describe('Auth journey @auth', () => {
  const clerk = clerkTestingEnv();
  test.skip(clerk === null, 'Clerk test-instance keys are not configured (see docs/guides/e2e-clerk-test-user.md)');

  test.beforeEach(async ({ context }) => {
    if (clerk) await installClerkTestingToken(context, clerk);
  });

  test('pricing page Sign In button opens the Clerk sign-in form', async ({ page }) => {
    await page.goto('/pricing');

    const signInButton = page.getByRole('button', { name: /sign in/i });
    await expect(signInButton).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });
    await signInButton.click();

    // The button calls router.push('/sign-in'); waitForURL waits for the
    // client-side navigation, which waitForLoadState would not.
    await page.waitForURL('**/sign-in**', { timeout: E2E_TIMEOUT_LOAD_MS });
    // The URL alone is not the journey: /sign-in renders an empty shell when
    // the Clerk provider is not configured. The form a person types into is.
    await expect(page.locator('input[name="identifier"]')).toBeVisible({ timeout: E2E_TIMEOUT_AUTH_MS });
  });

  test.describe('seeded dashboard with synthetic projects', () => {
    // This test intercepts only its own local project fixture. Do not let the
    // production service worker claim that fixture between login and fetch.
    test.use({ serviceWorkers: 'block' });

    test('seeded test user signs in and reaches the signed-in dashboard', async ({ page, context }) => {
      const email = process.env.E2E_CLERK_TEST_EMAIL ?? '';
      const password = process.env.E2E_CLERK_TEST_PASSWORD ?? '';
      test.skip(!email || !password, 'E2E_CLERK_TEST_EMAIL / E2E_CLERK_TEST_PASSWORD are not configured');

      // Reproduce the race where Clerk shows the code field before preparation
      // finishes. This is deliberate network latency, not a wait for UI readiness.
      await context.route((url) => url.pathname.endsWith('/prepare_second_factor'), async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 750));
        await route.fallback();
      });

      // No project database is configured in this existing trusted auth test
      // job. Its client fetch gets synthetic rows only; never send a real delete.
      const projects = Array.from({ length: 32 }, (_, i) => ({
        id: `scroll-probe-${i}`, name: `Scroll Probe ${i}`, thumbnail: null,
        entityCount: 1, updatedAt: '2027-01-01T00:00:00Z',
      }));
      let mutations = 0;
      await context.route(url => url.origin === 'http://localhost:3000' &&
        (url.pathname === '/api/projects' || url.pathname.startsWith('/api/projects/')), async route => {
        if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/api/projects') {
          await route.fulfill({ json: projects });
        } else {
          mutations += 1;
          await route.abort();
        }
      });

      const { verificationCodeRequested } = await signInThroughForm(page, { email, password });
      test.info().annotations.push({
        type: 'clerk-verification-code',
        description: verificationCodeRequested ? 'requested (Device Trust) and entered' : 'not requested',
      });

      // <SignIn fallbackRedirectUrl="/"> sends the browser to /, and the proxy
      // redirects a signed-in visitor on / to /dashboard — so landing here means
      // the SERVER verified the new session, including its azp claim.
      await expect(page).toHaveURL(/\/dashboard(\?.*)?$/, { timeout: E2E_TIMEOUT_AUTH_MS });
      // DashboardPage redirects to /sign-in unless safeAuth() returns a userId,
      // so its heading only renders for a signed-in request.
      await expect(page.getByRole('heading', { name: 'My Projects' })).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });

      // The dashboard's main is a separate actual scroll container. A document
      // root-only lock cannot prevent wheel movement here. Test the real menu and
      // its confirmation transition in the seeded dashboard, not a style proxy.
      const main = page.getByRole('main');
      const actions = main.getByRole('button', { name: 'Project actions for Scroll Probe 12' });
      await expect(actions).toBeAttached({ timeout: E2E_TIMEOUT_LOAD_MS });
      await actions.scrollIntoViewIfNeeded();
      const scrollTop = () => main.evaluate(el => el.scrollTop);
      const before = await scrollTop();
      expect(before).toBeGreaterThan(0);
      expect(await main.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(200);
      const card = actions.locator('xpath=../..');
      const frame = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
      const wheelOver = async (button: typeof actions) => {
        await button.hover();
        await expect.poll(scrollTop).toBe(before);
        await page.mouse.wheel(0, 400);
        await frame();
        expect(await scrollTop()).toBe(before);
      };
      await actions.click();
      const menuDelete = page.getByRole('button', { name: 'Delete', exact: true });
      await expect(menuDelete).toBeVisible();
      await wheelOver(menuDelete);
      await menuDelete.click();
      const confirmation = page.getByRole('dialog', { name: 'Delete this project?' });
      await expect(confirmation).toBeVisible();
      const cancel = confirmation.getByRole('button', { name: 'Cancel', exact: true });
      await wheelOver(cancel);
      await cancel.click();
      await expect(confirmation).not.toBeVisible();
      expect(await scrollTop()).toBe(before);
      await card.getByRole('heading', { name: 'Scroll Probe 12' }).hover();
      await page.mouse.wheel(0, 400);
      await expect.poll(scrollTop).toBeGreaterThan(before);
      // Put an actual trigger near the scrollport bottom, where the old
      // downward menu was clipped once wheel scrolling was locked. Keep the
      // trigger entirely visible and ensure the list could otherwise scroll.
      await actions.evaluate(el => {
        const main = el.closest('main')!;
        main.scrollTop += el.getBoundingClientRect().bottom - (main.getBoundingClientRect().bottom - 28);
      });
      const edgeBefore = await scrollTop();
      expect(edgeBefore).toBeGreaterThan(0);
      const edge = await main.boundingBox();
      const triggerBox = await actions.boundingBox();
      if (!edge || !triggerBox) throw new Error('Expected mounted dashboard and project trigger');
      expect(edge.y + edge.height - (triggerBox.y + triggerBox.height)).toBeGreaterThan(10);
      expect(edge.y + edge.height - (triggerBox.y + triggerBox.height)).toBeLessThan(50);
      expect(await main.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(200);
      await actions.click();
      for (const name of ['Open', 'Rename', 'Delete']) {
        const action = page.getByRole('button', { name, exact: true });
        await expect(action).toBeVisible();
        const b = await action.boundingBox();
        if (!b) throw new Error(`Expected visible ${name} action`);
        expect(b.y).toBeGreaterThanOrEqual(edge.y);
        expect(b.y + b.height).toBeLessThanOrEqual(edge.y + edge.height);
        expect(await action.evaluate(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })).toBe(true);
      }
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(confirmation).toBeVisible();
      await cancel.click();
      await expect(confirmation).not.toBeVisible();
      expect(await scrollTop()).toBe(edgeBefore);
      expect(mutations).toBe(0);

      // And the client agrees: the pricing header swaps Sign In for Dashboard
      // once Clerk reports a session.
      await page.goto('/pricing');
      await expect(page.getByRole('button', { name: 'Dashboard' })).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });
      await expect(page.getByRole('button', { name: /sign in/i })).toHaveCount(0);
    });
  });
});
