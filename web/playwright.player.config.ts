/**
 * The published-game player on its own origin, in three browser engines.
 * It needs no Next.js build and no game engine: the spec starts its own servers.
 *
 *     npx playwright test --config playwright.player.config.ts
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/player',
  forbidOnly: Boolean(process.env.CI),
  // An isolation check that passes only on a second attempt is a failure to look at.
  retries: 0,
  workers: 2,
  timeout: 45_000,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
});
