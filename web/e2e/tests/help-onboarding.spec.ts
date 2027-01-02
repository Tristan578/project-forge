import { test, expect } from '../fixtures/editor.fixture';
import AxeBuilder from '@axe-core/playwright';
import { THEME_DEFINITIONS } from '@spawnforge/ui/tokens';
import { hasAdequateContrast } from '../../src/lib/ai/accessibilityGenerator';
import { E2E_TIMEOUT_SHORT_MS, E2E_TIMEOUT_ELEMENT_MS, E2E_TIMEOUT_AUTH_MS } from '../constants';

/**
 * Help menu and onboarding flow tests.
 * Verifies the help dropdown, keyboard shortcuts modal, welcome modal,
 * and getting-started checklist work correctly.
 */
test.describe('Help & Onboarding @ui @dev', () => {
  test.describe('Help Menu', () => {
    test.beforeEach(async ({ editor }) => {
      await editor.loadPage();
    });

    test('help menu button is visible in toolbar', async ({ page }) => {
      const helpBtn = page.locator('button[aria-label="Help menu"]').first();
      await expect(helpBtn).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
    });

    test('help menu opens with menu items', async ({ page }) => {
      const helpBtn = page.locator('button[aria-label="Help menu"]').first();
      await helpBtn.click();

      // Should show menu items
      const menuItems = page.getByRole('menuitem');
      expect(await menuItems.count()).toBeGreaterThan(0);
    });

    test('keyboard shortcuts item opens shortcuts modal', async ({ page }) => {
      const helpBtn = page.locator('button[aria-label="Help menu"]').first();
      await helpBtn.click();

      const shortcutsItem = page.getByRole('menuitem', { name: /keyboard shortcuts/i });
      await expect(shortcutsItem).toBeVisible({ timeout: E2E_TIMEOUT_SHORT_MS });
      await shortcutsItem.click();

      // Shortcuts modal should be visible with heading
      const heading = page.locator('h2').filter({ hasText: /keyboard shortcuts/i }).first();
      await expect(heading).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
    });

    test('shortcuts modal lists shortcut categories', async ({ page }) => {
      // Open shortcuts modal
      const helpBtn = page.locator('button[aria-label="Help menu"]').first();
      await helpBtn.click();
      await page.getByRole('menuitem', { name: /keyboard shortcuts/i }).click();

      // Should have some shortcut descriptions visible
      const shortcutKeys = page.locator('kbd, [class*="shortcut"], [class*="key"]');
      const count = await shortcutKeys.count();
      expect(count).toBeGreaterThan(0);
    });

    test('help menu closes when clicking outside', async ({ page }) => {
      const helpBtn = page.locator('button[aria-label="Help menu"]').first();
      await helpBtn.click();

      // Menu should be visible
      const menuItems = page.getByRole('menuitem');
      expect(await menuItems.count()).toBeGreaterThan(0);

      // Click outside (on the canvas or body)
      await page.mouse.click(10, 10);

      // Menu should close (items should not be visible)
      await expect(menuItems.first()).not.toBeVisible({ timeout: E2E_TIMEOUT_SHORT_MS });
    });
  });

  test.describe('Onboarding Flow', () => {
    test('actual first-run wizard uses accessible light-theme card colors and axe contrast', async ({ page }) => {
      await page.addInitScript(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).__SKIP_ENGINE = true;
        localStorage.setItem('forge-checklist-dismissed', '1');
        localStorage.setItem('forge-mobile-dismissed', '1');
      });
      await page.goto('/dev');
      await page.waitForLoadState('domcontentloaded');
      await page.waitForFunction(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        () => (window as any).__REACT_HYDRATED === true,
        undefined, { timeout: E2E_TIMEOUT_AUTH_MS },
      );
      // The attribute alone controls theme effects, not the palette. Use the
      // actual exported built-in tokens exactly as applyThemeTokens does so
      // this fixture represents a creator already in the real light theme.
      await page.evaluate((tokens) => {
        const root = document.documentElement;
        root.setAttribute('data-sf-theme', 'light');
        for (const [key, value] of Object.entries(tokens)) {
          if (typeof value === 'string') root.style.setProperty(key, value);
        }
      }, THEME_DEFINITIONS.light);
      await expect(page.locator('html')).toHaveAttribute('data-sf-theme', 'light');
      await expect.poll(() => page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--sf-bg-app').trim(),
      )).toBe(THEME_DEFINITIONS.light['--sf-bg-app']);
      const wizard = page.getByRole('dialog', { name: 'Welcome to SpawnForge' });
      await expect(wizard).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
      const card = wizard.getByTestId('path-card-template');
      await expect(card).toBeVisible();
      const cardColors = await card.evaluate((el) => {
        const copy = el.querySelector('p');
        if (!copy) throw new Error('Expected actual template card copy');
        return { text: getComputedStyle(copy).color, bg: getComputedStyle(el).backgroundColor };
      });
      // Ensure the actual painted light-card surface is in the light palette.
      // Do not let an absent CSS build or the old fixed dark wizard pass.
      expect(cardColors.bg).toBe('rgb(250, 250, 250)');
      const rgb = (value: string): [number, number, number] => {
        const numbers = value.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
        if (numbers.length !== 3) throw new Error(`Expected a computed opaque RGB color: ${value}`);
        return numbers.map(v => v / 255) as [number, number, number];
      };
      expect(hasAdequateContrast(rgb(cardColors.text), rgb(cardColors.bg))).toBe(true);
      const close = await wizard.getByRole('button', { name: 'Dismiss and start with blank canvas' }).boundingBox();
      expect(close?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(close?.height ?? 0).toBeGreaterThanOrEqual(44);
      // The shared editor audit disables color-contrast for unrelated historical
      // issues. Run that rule explicitly on this exact first-party wizard.
      const result = await new AxeBuilder({ page }).include('[role="dialog"][aria-labelledby="onboarding-wizard-title"]')
        .withRules(['color-contrast']).analyze();
      expect(result.violations, JSON.stringify(result.violations.map(v => v.nodes.map(n => n.target)))).toHaveLength(0);
      expect(result.passes.some(rule => rule.id === 'color-contrast' && rule.nodes.length > 0)).toBe(true);
    });

    test('onboarding appears on first visit', async ({ page }) => {
      // Skip engine loading, do NOT set forge-quickstart-completed or forge-welcomed
      await page.addInitScript(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).__SKIP_ENGINE = true;
        localStorage.setItem('forge-checklist-dismissed', '1');
        localStorage.setItem('forge-mobile-dismissed', '1');
      });

      await page.goto('/dev');
      await page.waitForLoadState('domcontentloaded');
      await page.waitForFunction(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        () => (window as any).__REACT_HYDRATED === true,
        undefined,
        { timeout: E2E_TIMEOUT_AUTH_MS },
      );

      // The welcome modal (or another onboarding overlay) should appear (fixed overlay)
      const onboardingOverlay = page.locator('.fixed').filter({ hasText: /what kind of game|welcome|getting started/i }).first();
      await expect(onboardingOverlay).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
    });

    test('onboarding does not appear when already completed', async ({ page }) => {
      await page.addInitScript(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).__SKIP_ENGINE = true;
        localStorage.setItem('forge-quickstart-completed', '1');
        localStorage.setItem('forge-welcomed', '1');
        localStorage.setItem('forge-checklist-dismissed', '1');
        localStorage.setItem('forge-mobile-dismissed', '1');
      });

      await page.goto('/dev');
      await page.waitForLoadState('domcontentloaded');
      await page.waitForFunction(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        () => (window as any).__REACT_HYDRATED === true,
        undefined,
        { timeout: E2E_TIMEOUT_AUTH_MS },
      );

      // Wait for network idle so any deferred data fetches complete before checking
      // that no onboarding modal appeared.
      await page.waitForLoadState('networkidle');

      // No onboarding overlay should appear
      const onboardingOverlay = page.locator('.fixed').filter({ hasText: /what kind of game|welcome|getting started/i }).first();
      const visible = await onboardingOverlay.isVisible().catch(() => false);
      expect(visible).toBe(false);
    });
  });

  test.describe('Editor Tooltips', () => {
    test.beforeEach(async ({ editor }) => {
      await editor.loadPage();
    });

    test('sidebar buttons have title tooltips', async ({ page }) => {
      const buttonsWithTitles = page.locator('button[title]');
      const count = await buttonsWithTitles.count();
      expect(count).toBeGreaterThan(5);
    });

    test('transform tool buttons have descriptive titles', async ({ page }) => {
      const expectedTitles = ['Select', 'Translate (W)', 'Rotate (E)', 'Scale (R)'];

      for (const title of expectedTitles) {
        const btn = page.locator(`button[title="${title}"]`).first();
        if (await btn.count() > 0) {
          await expect(btn).toBeVisible();
        }
      }

      // At least some transform buttons should exist
      const transformBtns = page.locator(
        'button[title*="Translate"], button[title*="Rotate"], button[title*="Scale"]',
      );
      expect(await transformBtns.count()).toBeGreaterThan(0);
    });

    test('settings button has correct title', async ({ page }) => {
      const settingsBtn = page.locator('button[title="Settings"]').first();
      await expect(settingsBtn).toBeVisible();
    });
  });
});
