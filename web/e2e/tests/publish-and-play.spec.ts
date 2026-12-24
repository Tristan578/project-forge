/**
 * A creator publishes a game with the Publish button, and a stranger plays it by its link (#10653).
 *
 * Real: the app, its sign-in check, the routes, the database and the engine. Only the server that
 * says which sign-in tokens are genuine is replaced (`e2e/lib/clerkStandIn.mjs`).
 */
import { randomUUID } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { applyE2eNeonEndpointOverride } from '../../src/lib/db/e2eNeonEndpoint';
import { emptySceneFile } from '../../src/lib/scenes/sceneValidation';
import type { useEditorStore } from '../../src/stores/editorStore';
import { E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS, E2E_TIMEOUT_TEST_MS } from '../constants';
import { captureCanvasFrame } from '../lib/canvasReadback';

type Store = typeof useEditorStore;

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. This test needs the database and the sign-in of the engine journeys job.`);
  return value;
};

/** A new person with an account, and a browser in which they are signed in. */
async function newCreator(browser: Browser): Promise<{ page: Page; clerkId: string }> {
  const clerkId = `user_${randomUUID().replaceAll('-', '')}`;
  if (applyE2eNeonEndpointOverride() === null) throw new Error('E2E_NEON_HTTP_ENDPOINT is not set, so this would reach a database in the cloud.');
  const sql = neon(required('DATABASE_URL'));
  await sql`INSERT INTO users (clerk_id, email, tier) VALUES (${clerkId}, ${`${clerkId}@example.test`}, 'creator'::tier)`;
  const answer = await fetch(`${required('CLERK_API_URL')}/token?user=${clerkId}&origin=${encodeURIComponent('http://localhost:3000')}`);
  const { token } = await answer.json() as { token: string };
  const context = await browser.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
  await context.addInitScript(() => {
    for (const key of ['forge-welcomed', 'forge-mobile-dismissed', 'forge-checklist-dismissed']) localStorage.setItem(key, '1');
    localStorage.setItem('forge:preferred-backend', 'webgl2');
  });
  return { page: await context.newPage(), clerkId };
}

const objects = (page: Page) => page.evaluate(() =>
  Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).map(({ name }) => name));

test.describe('Publish and play [substituted: sign-in key server] @engine-journey', {
  annotation: [{ type: 'substitution', description: 'sign-in key server' }],
}, () => {
  test('a stranger who is not signed in plays the game by its link, and sees the next version after it is published again', async ({ browser }) => {
    // The engine starts twice.
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    const { page, clerkId } = await newCreator(browser);
    const created = await page.request.post('/api/projects', { data: { name: 'Maze Run', sceneData: emptySceneFile('Maze Run') } });
    expect(created.status(), await created.text()).toBe(201);
    const { id } = await created.json() as { id: string };

    await page.goto(`/editor/${id}`, { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
    await page.waitForFunction(() => {
      const state = (window.__EDITOR_STORE as Store | undefined)?.getState();
      return state?.sceneName === 'Maze Run' && Object.values(state.sceneGraph.nodes).every(({ name }) => name !== 'Player');
    }, undefined, { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });

    // It lies over the bottom of every dialog until it is answered.
    await page.getByRole('region', { name: 'Cookie consent' }).getByRole('button', { name: /decline|necessary|reject/i }).click();
    const publish = async (object: string) => {
      await page.evaluate((name) => { (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', name); }, object);
      await expect.poll(() => objects(page)).toContain(object);
      // Nothing has been saved: publishing does that.
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await page.getByRole('dialog', { name: 'Publish your game' }).getByRole('button', { name: 'Publish', exact: true }).click();
      const done = page.getByRole('dialog', { name: 'Your game is published' });
      const link = await done.getByRole('link').getAttribute('href');
      await done.getByRole('button', { name: 'Close' }).click();
      return link!;
    };
    const link = await publish('First crate');
    expect(new URL(link).pathname).toBe(`/play/${clerkId}/maze-run`);

    // Another browser, which has never been signed in.
    const visitor = await browser.newContext();
    const blocked: string[] = [];
    await visitor.exposeFunction('__reportBlocked', (what: string) => { blocked.push(what); });
    await visitor.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', ({ violatedDirective, blockedURI }) => {
        void (window as unknown as { __reportBlocked: (what: string) => void }).__reportBlocked(`${violatedDirective} ${blockedURI}`);
      });
    });
    const game = await visitor.newPage();
    expect((await game.request.get('/api/projects')).status()).toBe(401);
    const response = await game.goto(link);
    expect(response?.status()).toBe(200);
    // The overlay is only there once the game has been loaded from the server.
    await game.getByText('Click to play').click();
    await expect(game.locator('#play-canvas')).toBeVisible({ timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    await expect.poll(async () => (await captureCanvasFrame(game, { canvasSelector: '#play-canvas' })).isBlank, { timeout: E2E_TIMEOUT_ENGINE_FULL_MS }).toBe(false);
    // The framework has an empty one of its own.
    await expect(game.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
    expect(blocked).toEqual([]);

    const played = async () => {
      const answer = await game.request.get(`/api${new URL(link).pathname}`);
      const { game: { sceneData } } = await answer.json() as { game: { sceneData: { entities: Array<{ name: string }> } } };
      return sceneData.entities.map(({ name }) => name);
    };
    expect(await played()).toEqual(['First crate']);

    // The same link has the new version, and nothing of an edit that was not published.
    expect(await publish('Second crate')).toBe(link);
    expect((await played()).sort()).toEqual(['First crate', 'Second crate']);
    await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Secret'); });
    await expect.poll(() => objects(page)).toContain('Secret');
    expect(await played()).not.toContain('Secret');
  });
});
