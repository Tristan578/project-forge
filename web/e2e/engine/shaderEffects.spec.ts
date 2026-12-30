import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_LOAD_MS } from '../constants';

type Store = typeof useEditorStore;

const picture = async (page: Page): Promise<string> => (await page.locator('#game-canvas').screenshot()).toString('base64');

/** The pixels that are green, as only the own shader of this test draws them, and those that differ from `plain`. */
async function countPixels(page: Page, plain?: string): Promise<{ green: number; changed: number }> {
  return page.evaluate(async (pngs) => {
    const [now, before] = await Promise.all(pngs.map(async (png) => {
      // The page's security policy lets an image read a data address, and `fetch` not.
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    }));
    let green = 0;
    let changed = 0;
    for (let i = 0; i < now.length; i += 4) {
      if (now[i + 1] > 100 && now[i + 1] > 2 * now[i] && now[i + 1] > 2 * now[i + 2]) green++;
      if ([0, 1, 2].some((c) => Math.abs(now[i + c] - before[i + c]) > 15)) changed++;
    }
    return { green, changed };
  }, [await picture(page), plain ?? await picture(page)]);
}
const greenPixels = async (page: Page): Promise<number> => (await countPixels(page)).green;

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
  const CUBE = 1_000;
  await frames();
  const plain = await picture(page);
  // The store names only the effect, as the Inspector and the assistant do. The engine has the
  // values that it starts with, and each must be seen without changing one (#10850).
  for (const type of ['dissolve', 'hologram', 'force_field', 'lava_flow', 'toon', 'fresnel_glow']) {
    await effect(type);
    await expect.poll(async () => (await countPixels(page, plain)).changed, { message: `${type} is not seen`, timeout: E2E_TIMEOUT_LOAD_MS }).toBeGreaterThan(CUBE / 5);
    expect(errors, type).toEqual([]);
    // Back to the plain cube, so that the next one is not seen because of this one.
    await effect('none');
    await expect.poll(async () => (await countPixels(page, plain)).changed, { message: `${type} stays`, timeout: E2E_TIMEOUT_LOAD_MS }).toBeLessThan(CUBE / 20);
  }
  await effect('custom_wgsl');
  await frames();
  expect(errors).toEqual([]);

  const source = (code: string) => page.evaluate((wgsl) => (window.__EDITOR_STORE as Store).getState().updateCustomWgslSource(wgsl, 'Test'), code);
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
