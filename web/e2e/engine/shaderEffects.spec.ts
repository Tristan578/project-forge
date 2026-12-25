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

/** How many pixels of two pictures of the canvas differ clearly. */
async function changedPixels(page: Page, before: string, after: string): Promise<number> {
  return page.evaluate(async (pictures) => {
    const [a, b] = await Promise.all(pictures.map(async (png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    }));
    let changed = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 45) changed++;
    return changed;
  }, [before, after]);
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
  const effect = (shaderType: string, values: Record<string, number> = {}) => page.evaluate(([id, data]) =>
    (window.__EDITOR_STORE as Store).getState().updateShaderEffect(id, data), [cube, { shaderType, ...values }] as const);
  const frames = () => page.evaluate(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
  });
  const picture = async () => (await page.locator('#game-canvas').screenshot()).toString('base64');
  const plain = await picture();
  // Two of them show nothing with the values that an object has at first.
  const seen = { dissolve: { dissolveThreshold: 0.5 }, hologram: {}, force_field: {}, lava_flow: {}, toon: {}, fresnel_glow: { emissionStrength: 5 } };
  for (const [type, values] of Object.entries(seen)) {
    await effect(type, values);
    await expect.poll(async () => await changedPixels(page, plain, await picture()), { message: `${type} is not in the picture`, timeout: E2E_TIMEOUT_LOAD_MS }).toBeGreaterThan(500);
    expect(errors, type).toEqual([]);
  }
  await effect('custom_wgsl');
  await frames();
  expect(errors).toEqual([]);

  const source = (code: string) => page.evaluate((wgsl) => (window.__EDITOR_STORE as Store).getState().updateCustomWgslSource(wgsl, 'Test'), code);
  const CUBE = 1_000;
  await expect.poll(() => greenPixels(page), { timeout: E2E_TIMEOUT_LOAD_MS }).toBeLessThan(CUBE / 10);
  await source('return vec4<f32>(0.0, 1.0, 0.0, 1.0);');
  await expect.poll(() => greenPixels(page), { message: 'the own shader is not in the picture', timeout: E2E_TIMEOUT_LOAD_MS }).toBeGreaterThan(CUBE);

  // Code that is no shader is refused with its line, and the view goes on with the last one.
  await source('return base_colour;');
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().customWgslSource?.compileError), { timeout: E2E_TIMEOUT_LOAD_MS }).toContain('Line 1');

  // Code just within the limits, which count so that the small stack of the browser is never
  // full (`core/wgsl_limits.rs`), and code that ended the engine before there were any.
  const refusal = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().customWgslSource?.compileError);
  const green = ' return vec4<f32>(0.0, 1.0, 0.0, 1.0);';
  const nested = `let a = ${'!'.repeat(198)}true; let b = ${'sin('.repeat(31)}time${'+time'.repeat(190)}${')'.repeat(31)}; if a {}${' else if a {}'.repeat(32)}${'{'.repeat(32)}${'}'.repeat(32)}${green}`;
  await source(nested);
  await expect.poll(refusal, { timeout: E2E_TIMEOUT_LOAD_MS }).toBeNull();
  await expect.poll(() => greenPixels(page), { timeout: E2E_TIMEOUT_LOAD_MS }).toBeGreaterThan(CUBE);
  for (const attack of [
    `let a = ${'!'.repeat(5000)}true;`, `let a = ${'sin('.repeat(1000)}time${')'.repeat(1000)};`, `let a = time${'+time'.repeat(5000)};`,
    `if time < 1.0 {}${' else if time < 1.0 {}'.repeat(2000)}`, `let a0 = time; ${Array.from({ length: 40 }, (_, i) => `let a${i + 1} = array(a${i}, a${i});`).join(' ')}`,
  ]) {
    await source(attack + green);
    await expect.poll(refusal, { message: attack.slice(0, 30), timeout: E2E_TIMEOUT_LOAD_MS }).toMatch(/operators|nested|else|arrays/);
    await source(`return base_color; // ${attack.length}`);
    await expect.poll(refusal, { timeout: E2E_TIMEOUT_LOAD_MS }).toBeNull();
  }

  await effect('none');
  await expect.poll(() => greenPixels(page), { timeout: E2E_TIMEOUT_LOAD_MS }).toBeLessThan(CUBE / 10);
  expect(errors).toEqual([]);
});
