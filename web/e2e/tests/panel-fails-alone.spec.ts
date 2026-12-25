import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';

type Store = typeof useEditorStore;

// The app's own service worker would load the code past `page.route`.
test.use({ serviceWorkers: 'block' });

// #10789: one panel whose code could not be loaded replaced the whole editor with an error page.
test.describe('A panel that cannot be loaded [substituted: engine] [substituted: server] @ui', {
  annotation: [
    { type: 'substitution', description: 'engine' },
    { type: 'substitution', description: 'server' },
  ],
}, () => {
  test('fails alone, the scene can be saved, and it opens when the connection is back', async ({ page, editor }) => {
    const saved: unknown[] = [];
    await page.route('**/api/projects/p1', (route) => {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true } });
    });
    await editor.loadPage();
    await page.waitForFunction(() => typeof window.__FORGE_SET_DISPATCH === 'function');
    await page.evaluate(() => {
      window.__FORGE_SET_DISPATCH!((command: string, payload: unknown) => {
        if (command === 'export_scene') {
          const { requestId } = payload as { requestId?: string };
          queueMicrotask(() => window.dispatchEvent(new CustomEvent('forge:scene-exported', {
            detail: { json: JSON.stringify({ formatVersion: 3, metadata: { name: 'Cave' }, entities: [{ name: 'edited' }] }), name: 'Cave', requestId },
          })));
        }
        return { success: true };
      });
      (window.__EDITOR_STORE as Store).getState().setProjectId('p1');
    });

    // The connection breaks. What is loaded already stays.
    const code = '**/_next/static/chunks/**';
    await page.route(code, (route) => route.abort());
    await page.getByRole('button', { name: 'Panels' }).click();
    await page.getByRole('button', { name: 'Timeline', exact: true }).click();
    const note = page.getByRole('alert').filter({ hasText: 'Timeline could not be shown' });
    await expect(note).toBeVisible();
    await expect(page.locator('#game-canvas')).toBeAttached();

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toMatchObject({ sceneData: { entities: [{ name: 'edited' }] } });

    await page.unroute(code);
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect(note).toHaveCount(0);
    await expect(page.getByRole('status', { name: 'Loading panel' })).toHaveCount(0);
  });

  // What an open editor meets after a deployment: the code it asks for is gone for good.
  test('goes on saying so while its code is gone, and opens after a reload', async ({ page, editor }) => {
    await editor.loadPage();
    const code = '**/_next/static/chunks/**';
    let asked = 0;
    await page.route(code, (route) => { asked += 1; return route.fulfill({ status: 404, body: 'Not found' }); });
    await page.getByRole('button', { name: 'Panels', exact: true }).click();
    await page.getByRole('button', { name: 'Timeline', exact: true }).click();
    const note = page.getByRole('alert').filter({ hasText: 'Timeline could not be shown' });
    await expect(note).toBeVisible();
    const before = asked;
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => asked).toBeGreaterThan(before);
    await expect(note).toContainText('there may be a newer version of SpawnForge');
    await expect(page.locator('#game-canvas')).toBeAttached();

    await page.unroute(code);
    await page.reload();
    // The layout is remembered, so the panel is open already.
    await expect(page.getByText('Select an entity with an animation clip to view timeline')).toBeVisible();
    await expect(note).toHaveCount(0);
  });

  test('a dialog that cannot be loaded can be closed, opened again and loaded', async ({ page, editor }) => {
    let isBlocked = true;
    let blocked = 0;
    await page.route('**/_next/static/chunks/**', async (route) => {
      const response = await route.fetch();
      if (isBlocked && (await response.text()).includes('quick-start-play-now')) {
        blocked += 1;
        return route.abort();
      }
      return route.fulfill({ response });
    });
    await editor.loadPage();
    await expect.poll(() => blocked).toBeGreaterThan(0);

    const note = page.getByRole('alert').filter({ hasText: 'Make me a game could not be shown' });
    await expect(note).toHaveCount(0);
    const trigger = page.getByTestId('quick-start-trigger');
    await trigger.click();
    await note.getByRole('button', { name: 'Close' }).click();
    await expect(note).toHaveCount(0);
    await trigger.click();
    await expect(note).toBeVisible();

    isBlocked = false;
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('dialog', { name: 'Make me a game' })).toBeVisible();
    await expect(note).toHaveCount(0);
  });
});
