import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_LOAD_MS } from '../constants';

type Store = typeof useEditorStore;

/** How many pixels of the picture on the canvas are red. */
async function redPixels(page: Page): Promise<number> {
  const picture = (await page.locator('#game-canvas').screenshot()).toString('base64');
  return page.evaluate(async (png) => {
    // The page's security policy lets an image read a data address, and `fetch` not.
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let red = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 100 && data[i] > 2 * data[i + 1] && data[i] > 2 * data[i + 2]) red++;
    return red;
  }, picture);
}

// #10700. The engine kept the mark "hidden" and drew the object all the same, so only
// the picture can tell.
test('a script hides and shows an object on the screen, and Stop puts back what was seen @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const [box, switcher] = await page.evaluate(() => {
    const { spawnEntity, setCompletionMode } = (window.__EDITOR_STORE as Store).getState();
    if (!setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    // The box above what a new scene has in it, the other one out of sight.
    return (['Red Box', 'Switch'] as const).map((name, i) => {
      const id = spawnEntity('cube', name, [0, 2 - 50 * i, 0]);
      if (!id) throw new Error(`The engine did not spawn ${name}`);
      return id;
    });
  });
  const inScene = () => page.evaluate((ids) => ids.every((id) =>
    Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id)), [box, switcher]);
  await expect.poll(inScene, { timeout: E2E_TIMEOUT_LOAD_MS }).toBe(true);
  await page.evaluate((id) => {
    const { updateMaterial, clearSelection } = (window.__EDITOR_STORE as Store).getState();
    updateMaterial(id, {
      baseColor: [1, 0, 0, 1], metallic: 0, perceptualRoughness: 1, reflectance: 0, emissive: [0, 0, 0, 1],
      emissiveExposureWeight: 0, alphaMode: 'opaque', alphaCutoff: 0.5, doubleSided: false, unlit: true,
    });
    // The arrows on a selected object are red too.
    clearSelection();
  }, box);

  // A cube fills far more of the canvas than the lines of the editor.
  const CUBE = 1_000;
  const seen = async (what: string) => {
    await expect.poll(() => redPixels(page), { message: `${what}: the box is not in the picture`, timeout: E2E_TIMEOUT_LOAD_MS }).toBeGreaterThan(CUBE);
  };
  const gone = async (what: string) => {
    await expect.poll(() => redPixels(page), { message: `${what}: the box is in the picture`, timeout: E2E_TIMEOUT_LOAD_MS }).toBeLessThan(CUBE / 10);
  };
  const script = (visible: boolean) => page.evaluate(([id, target, value]) => {
    (window.__EDITOR_STORE as Store).getState().setScript(id, `function onStart() { forge.setVisibility('${target}', ${value}); }`, true);
  }, [switcher, box, visible] as const);
  const play = async () => {
    expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play()), 'Play was refused').toBe(true);
    await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode)).toBe('play');
  };
  const stop = () => page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().stop(); });

  await seen('before the game');
  await script(false);
  await play();
  await gone('hidden by the script');
  await stop();
  await seen('after Stop');

  await page.evaluate((id) => { (window.__EDITOR_STORE as Store).getState().toggleVisibility(id); }, box);
  await gone('hidden by its author');
  await script(true);
  await play();
  await seen('shown by the script');
  await stop();
  await gone('hidden by its author, after Stop');
});
