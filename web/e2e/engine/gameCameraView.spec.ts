import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';

type Store = typeof useEditorStore;

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS * 3 };

/** Is the picture red there? Left and high, where no message covers it. */
async function isRed(page: Page): Promise<boolean> {
  const picture = (await page.locator('#game-canvas').screenshot()).toString('base64');
  return page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const [r, g, b] = context.getImageData(Math.floor(image.width / 4), Math.floor(image.height / 6), 1, 1).data;
    return r > 100 && r > 2 * g && r > 2 * b;
  }, picture);
}

// #10824. Only the engine's own camera draws. An active game camera on another object moved
// that object, and the picture stood still.
test('Play shows what the active game camera sees, and Stop gives the view back @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const [wall, holder] = await page.evaluate(() => {
    const { spawnEntity, setCompletionMode } = (window.__EDITOR_STORE as Store).getState();
    if (!setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    // High above the scene, where the editor does not look. The camera's object has no shape.
    return [spawnEntity('cube', 'Red wall', [0, 200, -40]), spawnEntity('point_light', 'Camera', [0, 200, 0])]
      .map((id) => { if (!id) throw new Error('The engine did not spawn an object'); return id; });
  });
  await expect.poll(() => page.evaluate((ids) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    return ids.every((id) => Object.hasOwn(nodes, id));
  }, [wall, holder]), soon).toBe(true);
  await page.evaluate(([red, camera]) => {
    (window.__EDITOR_STORE as Store).getState().updateTransform(red, 'scale', [60, 60, 40]);
    window.__FORGE_DISPATCH?.('update_material', { entityId: red, baseColor: [1, 0, 0, 1], unlit: true });
    window.__FORGE_DISPATCH?.('set_game_camera', { entityId: camera, mode: 'fixed' });
    window.__FORGE_DISPATCH?.('set_active_game_camera', { entityId: camera });
  }, [wall, holder] as const);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().activeGameCameraId), soon).toBe(holder);
  expect(await isRed(page)).toBe(false);

  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play()), 'Play was refused').toBe(true);
  await expect.poll(() => isRed(page), soon).toBe(true);
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().stop(); });
  await expect.poll(() => isRed(page), soon).toBe(false);
});
