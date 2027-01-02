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
    // Only this synthetic project fixture bypasses service workers.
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

      const longNames = ['WideProjectName'.repeat(20).slice(0, 200), 'Long project name '.repeat(12).slice(0, 200).trimEnd()];
      const projects = Array.from({ length: 32 }, (_, i) => ({
        id: `keyboard-probe-${i}`, name: i === 13 ? longNames[0] : i === 14 ? longNames[1] : `Keyboard Probe ${i}`, thumbnail: null,
        entityCount: 1, updatedAt: '2027-01-01T00:00:00Z',
      }));
      let mutations = 0;
      let acceptedDeletes = 0;
      let finishDelete!: () => void;
      const pendingDelete = new Promise<void>(resolve => { finishDelete = resolve; });
      await context.route(url => url.origin === 'http://localhost:3000' &&
        (url.pathname === '/api/projects' || url.pathname.startsWith('/api/projects/')), async route => {
        if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/api/projects') {
          await route.fulfill({ json: projects });
        } else if (route.request().method() === 'DELETE' && new URL(route.request().url()).pathname === '/api/projects/keyboard-probe-15') {
          // Only this synthetic record may be deleted, and only inside this fixture.
          acceptedDeletes += 1;
          await pendingDelete;
          await route.fulfill({ status: 200, json: { ok: true } });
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

      // Focus the preceding synthetic card without scrolling, then use a real
      // Tab to reach this project's trigger near the bottom edge of the list.
      // All actions must remain reachable without jumping to the last card.
      const main = page.getByRole('main');
      const trigger = main.getByRole('button', { name: 'Project actions for Keyboard Probe 12' });
      const previous = main.getByRole('button', { name: 'Project actions for Keyboard Probe 11' });
      await expect(trigger).toBeAttached({ timeout: E2E_TIMEOUT_LOAD_MS });
      await trigger.evaluate(el => {
        const region = el.closest('main')!;
        region.scrollTop += el.getBoundingClientRect().bottom - (region.getBoundingClientRect().bottom - 28);
      });
      await previous.evaluate(el => el.focus({ preventScroll: true }));
      await page.keyboard.press('Tab');
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveCSS('opacity', '1');
      expect(await trigger.evaluate(el => el.matches(':focus-visible'))).toBe(true);
      const scrollTop = () => main.evaluate(el => el.scrollTop);
      const before = await scrollTop();
      expect(before).toBeGreaterThan(0);
      expect(await main.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(200);
      const viewport = await main.boundingBox();
      const anchor = await trigger.boundingBox();
      if (!viewport || !anchor) throw new Error('Expected mounted dashboard and project trigger');
      expect(viewport.y + viewport.height - anchor.y - anchor.height).toBeGreaterThan(10);
      expect(viewport.y + viewport.height - anchor.y - anchor.height).toBeLessThan(50);
      const group = page.getByRole('group', { name: 'Actions for Keyboard Probe 12' });
      const open = group.getByRole('button', { name: 'Open' });
      const rename = group.getByRole('button', { name: 'Rename' });
      const remove = group.getByRole('button', { name: 'Delete' });
      const openActions = async () => {
        await page.keyboard.press('Enter');
        await expect(open).toBeFocused();
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      };
      const closed = async () => {
        await expect(group).not.toBeVisible();
        await expect(trigger).toBeFocused();
        expect(await scrollTop()).toBe(before);
      };
      await openActions();
      for (const action of [open, rename, remove]) {
        const box = await action.boundingBox();
        if (!box) throw new Error('Expected visible project action');
        expect(box.y).toBeGreaterThanOrEqual(viewport.y);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.y + viewport.height);
        expect(await action.evaluate(el => {
          const rect = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        })).toBe(true);
      }
      await page.keyboard.press('Shift+Tab');
      await closed();
      await openActions();
      await page.keyboard.press('Tab'); await expect(rename).toBeFocused();
      await page.keyboard.press('Tab'); await expect(remove).toBeFocused();
      await page.keyboard.press('Shift+Tab'); await expect(rename).toBeFocused();
      await page.keyboard.press('Shift+Tab'); await expect(open).toBeFocused();
      await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
      await page.keyboard.press('Tab'); await closed();
      await openActions();
      await page.keyboard.press('Escape'); await closed();
      const confirmation = page.getByRole('dialog', { name: 'Delete this project?' });
      const cancel = confirmation.getByRole('button', { name: 'Cancel' });
      const deleteButton = confirmation.getByRole('button', { name: 'Delete' });
      const openConfirmation = async () => {
        await openActions();
        await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
        await expect(remove).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(confirmation).toBeVisible();
        await expect(cancel).toBeFocused();
        expect(await scrollTop()).toBe(before);
      };
      await openConfirmation();
      await page.keyboard.press('Shift+Tab'); await expect(deleteButton).toBeFocused();
      await page.keyboard.press('Tab'); await expect(cancel).toBeFocused();
      await page.keyboard.press('Escape'); await expect(confirmation).not.toBeVisible();
      await closed();
      await openConfirmation();
      await page.keyboard.press('Enter'); await expect(confirmation).not.toBeVisible();
      await closed();
      // The keyboard prerequisite already verifies focus and clipping. Now
      // independently hold the actual regional scroll position through the
      // pointer menu and confirmation, and restore genuine scrolling afterward.
      const frame = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
      const wheelOver = async (button: typeof trigger) => {
        await button.hover();
        await expect.poll(scrollTop).toBe(before);
        await page.mouse.wheel(0, 400);
        await frame();
        expect(await scrollTop()).toBe(before);
        expect(await main.evaluate(el => getComputedStyle(el).overflowY)).toBe('hidden');
      };
      await trigger.click();
      await expect(open).toBeFocused();
      await wheelOver(remove);
      await remove.click();
      await expect(confirmation).toBeVisible();
      await expect(cancel).toBeFocused();
      await wheelOver(cancel);
      await cancel.click();
      await expect(confirmation).not.toBeVisible();
      await closed();
      expect(await main.evaluate(el => getComputedStyle(el).overflowY)).toBe('auto');
      await trigger.hover();
      expect(await scrollTop()).toBe(before);
      await page.mouse.wheel(0, 400);
      await expect.poll(scrollTop).toBeGreaterThan(before);
      expect(mutations).toBe(0);
      expect(acceptedDeletes).toBe(0);

      // A zoom-equivalent short, narrow viewport must keep the safe controls
      // in view even for a 200-character wrapping or unbroken project name.
      const oldViewport = page.viewportSize();
      await page.setViewportSize({ width: 320, height: 180 });
      for (const name of longNames) {
        expect(name).toHaveLength(200);
        const longTrigger = main.getByRole('button', { name: `Project actions for ${name}` });
        await longTrigger.scrollIntoViewIfNeeded();
        await longTrigger.focus();
        const longBefore = await scrollTop();
        await page.keyboard.press('Enter');
        const longGroup = page.getByRole('group', { name: `Actions for ${name}` });
        await expect(longGroup.getByRole('button', { name: 'Open' })).toBeFocused();
        await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
        await expect(longGroup.getByRole('button', { name: 'Delete' })).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(confirmation).toBeVisible();
        await expect(cancel).toBeFocused();
        await expect(cancel).toHaveAccessibleDescription(`Project name: ${name}`);
        await expect(deleteButton).toHaveAccessibleDescription(`Project name: ${name}`);
        const body = confirmation.locator('[data-dialog-body]');
        await expect(body.getByText(name, { exact: false })).toBeVisible();
        expect(await body.evaluate(el => el.scrollHeight)).toBeGreaterThan(await body.evaluate(el => el.clientHeight));
        for (const button of [cancel, deleteButton]) {
          const box = await button.boundingBox();
          if (!box) throw new Error('Expected visible action at a short viewport');
          expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(320);
          expect(box.y + box.height).toBeLessThanOrEqual(180);
          expect(await button.evaluate(el => {
            const rect = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
          })).toBe(true);
        }
        await page.keyboard.press('Tab'); await expect(deleteButton).toBeFocused();
        await page.keyboard.press('Shift+Tab'); await expect(cancel).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(confirmation).not.toBeVisible();
        await expect(longTrigger).toBeFocused();
        expect(await scrollTop()).toBe(longBefore);
      }
      expect(mutations).toBe(0);
      expect(acceptedDeletes).toBe(0);
      if (oldViewport) await page.setViewportSize(oldViewport);

      // An explicitly confirmed *synthetic* DELETE has a held response so the
      // browser can prove pending focus, then focus transfer after list removal.
      const pendingTrigger = main.getByRole('button', { name: 'Project actions for Keyboard Probe 15' });
      await pendingTrigger.scrollIntoViewIfNeeded(); await pendingTrigger.focus();
      const pendingBefore = await scrollTop();
      await page.keyboard.press('Enter'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
      await page.keyboard.press('Enter'); await expect(cancel).toBeFocused();
      await page.keyboard.press('Tab'); await expect(deleteButton).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(confirmation).not.toBeVisible();
      await expect(pendingTrigger).toBeFocused();
      expect(await scrollTop()).toBe(pendingBefore);
      await expect.poll(() => acceptedDeletes).toBe(1);
      finishDelete();
      await expect(pendingTrigger).not.toBeAttached();
      await expect(main.getByRole('button', { name: 'Project actions for Keyboard Probe 16' })).toBeFocused();
      expect(mutations).toBe(0);

      // And the client agrees: the pricing header swaps Sign In for Dashboard
      // once Clerk reports a session.
      await page.goto('/pricing');
      await expect(page.getByRole('button', { name: 'Dashboard' })).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });
      await expect(page.getByRole('button', { name: /sign in/i })).toHaveCount(0);
    });
  });
});
