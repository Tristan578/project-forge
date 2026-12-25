import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_LOAD_MS } from '../constants';

type Store = typeof useEditorStore;

/** The share of the canvas that is green, as only the effect of this test draws. */
async function greenPixels(page: Page): Promise<number> {
  const picture = (await page.locator('#game-canvas').screenshot()).toString('base64');
  return page.evaluate(async (png) => {
    // The page's security policy lets an image read a data address, and `fetch` not.
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let green = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 1] > 100 && data[i + 1] > 2 * data[i] && data[i + 1] > 2 * data[i + 2]) green++;
    return green;
  }, picture);
}

// Every effect was refused by the graphics card, and the view stopped until a reload. No native
// test draws, so only a browser can tell.
test('the view goes on with every shader effect, and an own shader is on the screen @engine-smoke', async ({ page, editor }) => {
  const errors: string[] = [];
  page.on('console', (message) => { if (/Validation Error|RenderError/.test(message.text())) errors.push(message.text()); });
  await editor.load();
  const cube = await page.evaluate(() => {
    const { spawnEntity, updateEnvironment } = (window.__EDITOR_STORE as Store).getState();
    updateEnvironment({ clearColor: [0.2, 0.2, 0.2] });
    const id = spawnEntity('cube', 'Shaded', [0, 2, 0]);
    if (!id) throw new Error('The engine did not spawn the cube');
    return id;
  });
  await expect.poll(() => page.evaluate((id) => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id), cube), { timeout: E2E_TIMEOUT_LOAD_MS }).toBe(true);
  const effect = (shaderType: string) => page.evaluate(([id, type]) => (window.__EDITOR_STORE as Store).getState().updateShaderEffect(id, { shaderType: type }), [cube, shaderType]);
  const frames = () => page.evaluate(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
  });
  for (const type of ['dissolve', 'hologram', 'force_field', 'lava_flow', 'toon', 'fresnel_glow', 'custom_wgsl']) {
    await effect(type);
    await frames();
    expect(errors, type).toEqual([]);
  }

  const source = (code: string) => page.evaluate((wgsl) => (window.__EDITOR_STORE as Store).getState().updateCustomWgslSource(wgsl, 'Test'), code);
  const CUBE = 1_000;
  await expect.poll(() => greenPixels(page), { timeout: E2E_TIMEOUT_LOAD_MS }).toBeLessThan(CUBE / 10);
  await source('return vec4<f32>(0.0, 1.0, 0.0, 1.0);');
  await expect.poll(() => greenPixels(page), { message: 'the own shader is not in the picture', timeout: E2E_TIMEOUT_LOAD_MS }).toBeGreaterThan(CUBE);

  // Code that is no shader is refused with its line, and the view goes on with the last one.
  await source('return base_colour;');
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().customWgslSource?.compileError), { timeout: E2E_TIMEOUT_LOAD_MS }).toContain('Line 1');
  await effect('none');
  await expect.poll(() => greenPixels(page), { timeout: E2E_TIMEOUT_LOAD_MS }).toBeLessThan(CUBE / 10);
  expect(errors).toEqual([]);
});
