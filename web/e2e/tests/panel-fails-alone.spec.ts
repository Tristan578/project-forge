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
});
