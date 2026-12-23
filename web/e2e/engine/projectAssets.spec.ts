import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_ELEMENT_MS, E2E_TIMEOUT_LOAD_MS, E2E_TIMEOUT_SHORT_MS } from '../constants';
import { SCENE_EXPORTED_EVENT } from '../../src/lib/engine/sceneExportWire';

type Store = typeof useEditorStore;
const PROJECT = '0b9f3a52-6d0c-4b1e-9c0e-000000000001';

/** A red PNG of one pixel. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');

/** A triangle that shines green, whole in one file, beside the origin. */
function triangle(): Buffer {
  const positions = Buffer.from(new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]).buffer);
  return Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, translation: [1, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ doubleSided: true, emissiveFactor: [0, 1, 0], pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 1] } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 2, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${positions.toString('base64')}` }],
  }));
}

interface Stored { assetId: string; kind: string; name: string; byteSize: number; contentType: string; bytes?: Buffer }

/**
 * The project routes and the bucket, answered here: the job has no database and no storage.
 * The bucket is under `/api/`, which the service worker leaves alone.
 */
async function serveProject(page: Page): Promise<Map<string, Stored>> {
  const stored = new Map<string, Stored>();
  await page.route(`**/api/projects/${PROJECT}/assets`, async (route) => {
    if (route.request().method() === 'GET') {
      const assets = [...stored.values()].filter(({ bytes }) => bytes)
        .map(({ bytes: _, contentType: _type, ...file }) => ({ ...file, url: `/api/e2e-bucket/${file.assetId}` }));
      return route.fulfill({ json: { assets } });
    }
    const file = route.request().postDataJSON() as Stored;
    stored.set(file.assetId, file);
    return route.fulfill({ json: { status: 'upload', uploadId: file.assetId, upload: { url: `/api/e2e-bucket/${file.assetId}`, headers: {} } } });
  });
  await page.route(`**/api/projects/${PROJECT}/assets/uploads/*`, (route) => route.fulfill({ json: { status: 'stored' } }));
  await page.route('**/api/e2e-bucket/*', async (route) => {
    const file = stored.get(new URL(route.request().url()).pathname.split('/').pop()!)!;
    if (route.request().method() === 'GET') return route.fulfill({ body: file.bytes!, contentType: file.contentType });
    file.bytes = route.request().postDataBuffer()!;
    return route.fulfill({ status: 200 });
  });
  return stored;
}

async function save(page: Page): Promise<string> {
  return page.evaluate(({ eventName, timeout }) => new Promise<string>((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ json: string; requestId?: string }>).detail;
      if (detail.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener(eventName, listener);
      resolve(detail.json);
    };
    const timer = window.setTimeout(() => reject(new Error('The scene export timed out')), timeout);
    window.addEventListener(eventName, listener);
    (window.__EDITOR_STORE as Store).getState().saveScene(requestId);
  }), { eventName: SCENE_EXPORTED_EVENT, timeout: E2E_TIMEOUT_SHORT_MS });
}

/** How much of the viewport is clearly red, and clearly green. */
async function drawn(page: Page): Promise<{ red: number; green: number }> {
  await page.locator('.dv-tab', { hasText: /^Scene$/ }).click();
  const png = (await page.screenshot({ clip: (await page.locator('#game-canvas').boundingBox())! })).toString('base64');
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const count = { red: 0, green: 0 };
    for (let at = 0; at < pixels.length; at += 4) {
      const [r, g, b] = [pixels[at], pixels[at + 1], pixels[at + 2]];
      if (r > 60 && r > 2.5 * g && r > 2.5 * b) count.red += 1;
      if (g > 60 && g > 2.5 * r && g > 2.5 * b) count.green += 1;
    }
    return count;
  }, png);
}

/** As the project page does. The save time keeps the recovery copy from being offered. */
const openProject = (page: Page) => page.evaluate((id) => {
  const store = (window.__EDITOR_STORE as Store).getState();
  store.setLastCloudSave(new Date().toISOString());
  store.setProjectId(id);
}, PROJECT);

// #10565. The code that takes the bytes back is compiled for WASM only, so this is the
// one place that shows a reload keeps a model and a texture.
test('an imported model and texture are still there after a reload @engine-smoke', async ({ page, editor }) => {
  const stored = await serveProject(page);
  await editor.load();
  await openProject(page);
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Crate'));
  const entity = (name: string) => page.evaluate((wanted) =>
    Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).find((node) => node.name === wanted)?.entityId, name);
  await expect.poll(() => entity('Crate')).toBeTruthy();
  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().selectEntity(id, 'replace'), (await entity('Crate'))!);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().primaryId)).toBeTruthy();

  await page.locator('.dv-tab', { hasText: 'Assets' }).click();
  await page.locator('input[type=file][accept*=".png"]').first().setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: PNG });
  await expect.poll(() => [...stored.values()].filter(({ bytes }) => bytes).length).toBe(1);
  await page.locator('input[type=file][accept*=".glb"]').first().setInputFiles({ name: 'triangle.gltf', mimeType: 'model/gltf+json', buffer: triangle() });
  await expect.poll(() => [...stored.values()].filter(({ bytes }) => bytes).length).toBe(2);
  const [texture, model] = [...stored.values()];

  // The scene names both files by the ids they are stored under.
  await expect(async () => {
    const scene = await save(page);
    expect(scene).toContain(texture.assetId);
    expect(scene).toContain(model.assetId);
  }).toPass({ timeout: E2E_TIMEOUT_ELEMENT_MS });
  const saved = await save(page);

  // Nothing selected, so that no gizmo or outline is counted.
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().clearSelection());
  let before = { red: 0, green: 0 };
  await expect(async () => {
    before = await drawn(page);
    expect(before.red).toBeGreaterThan(200);
    expect(before.green).toBeGreaterThan(200);
  }).toPass({ timeout: E2E_TIMEOUT_LOAD_MS });

  // A reload drops everything the page and the engine hold in memory.
  await editor.load();
  await openProject(page);
  expect(await page.evaluate((scene) => (window.__EDITOR_STORE as Store).getState().loadScene(scene), saved)).toBe(true);
  await page.locator('.dv-tab', { hasText: 'Assets' }).click();
  await expect(page.getByText('red.png', { exact: true })).toBeVisible();
  await expect(page.getByText('triangle.gltf', { exact: true }).last()).toBeVisible();
  await expect(async () => {
    const after = await drawn(page);
    expect(after.red).toBeGreaterThan(before.red / 2);
    expect(after.green).toBeGreaterThan(before.green / 2);
  }).toPass({ timeout: E2E_TIMEOUT_LOAD_MS });
});
