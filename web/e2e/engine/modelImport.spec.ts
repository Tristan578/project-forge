import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_ELEMENT_MS } from '../constants';

type Store = typeof useEditorStore;

/** A PNG whose header is right and whose pixels are not. Only decoding it can tell. */
const BROKEN_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAABElEQVRub25ltPc41AAAAABJRU5ErkJggg==';

/** A triangle that shines green, whole in one file. */
function triangle(image?: string): string {
  const positions = Buffer.from(new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]).buffer);
  return Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ doubleSided: true, emissiveFactor: [0, 1, 0], pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 1] } }],
    ...(image ? { textures: [{ source: 0 }], images: [{ uri: `data:image/png;base64,${image}` }] } : {}),
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 2, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${positions.toString('base64')}` }],
  })).toString('base64');
}

const importModel = (page: Page, model: string, name: string, onto?: string) =>
  page.evaluate(([data, file, target]) =>
    (window.__EDITOR_STORE as Store).getState().importGltf(data!, file!, target || undefined),
  [model, name, onto ?? '']);

/** How much of the viewport is clearly green. */
async function green(page: Page): Promise<number> {
  await page.locator('.dv-tab', { hasText: /^Scene$/ }).click();
  const png = (await page.screenshot({ clip: (await page.locator('#game-canvas').boundingBox())! })).toString('base64');
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    let count = 0;
    for (let at = 0; at < pixels.length; at += 4) {
      if (pixels[at + 1] > 60 && pixels[at + 1] > 2.5 * pixels[at] && pixels[at + 1] > 2.5 * pixels[at + 2]) count += 1;
    }
    return count;
  }, png);
}

test.describe('Importing a model @engine-smoke', () => {
  test('says when it cannot be shown, and shows another one in its place', async ({ page, editor }) => {
    await editor.load();
    expect(await green(page)).toBe(0);

    expect(await importModel(page, triangle(BROKEN_PNG), 'broken.gltf')).toEqual({ success: true });
    await expect(page.getByText(/The model "broken\.gltf" cannot be shown/)).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
    const find = () => page.evaluate(() => Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes)
      .find(({ name }) => name === 'broken.gltf')?.entityId);
    await expect.poll(find).toBeTruthy();

    expect(await importModel(page, triangle(), 'whole.gltf', await find())).toEqual({ success: true });
    await expect.poll(() => green(page), { timeout: E2E_TIMEOUT_ELEMENT_MS }).toBeGreaterThan(200);
  });
});
