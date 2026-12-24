import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_DRAWN_MS, E2E_TIMEOUT_ELEMENT_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS, E2E_TIMEOUT_SHORT_MS } from '../constants';
import { lookAtViewport, type ViewportColours } from '../helpers/viewportColours';
import { SCENE_EXPORTED_EVENT } from '../../src/lib/engine/sceneExportWire';

type Store = typeof useEditorStore;
const PROJECT = '0b9f3a52-6d0c-4b1e-9c0e-000000000001';

/** A red PNG of one pixel. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');

/** A flat normal map of one pixel. */
const NORMAL_MAP = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaPgPAAODAgAApfuJAAAAAElFTkSuQmCC', 'base64');
const png = (base64: string) => Buffer.from(base64, 'base64');
/** A blue sky, as a JPG: the engine takes only PNG, so the editor converts it. */
const SKY = png('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAEAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgn/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCe4CqYO//Z');
/** Two frames of 64 pixels: red, then green. */
const SHEET = png('iVBORw0KGgoAAAANSUhEUgAAAIAAAABACAIAAABdtOgoAAAAcElEQVR42u3RAQkAAAzDsPo3/esYBGqgpKvpOgEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAGh+4AE4OuHSDgDJ4QAAAABJRU5ErkJggg==');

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

/** Wait until this much of the viewport is clearly red, green and blue. */
async function seen(page: Page, enough: (now: ViewportColours) => boolean): Promise<ViewportColours> {
  const count = await lookAtViewport(page);
  let now = await count();
  await expect.poll(async () => {
    now = await count();
    return enough(now);
  }, { timeout: E2E_TIMEOUT_DRAWN_MS }).toBe(true);
  return now;
}

/** As the project page does. The save time keeps the recovery copy from being offered. */
const openProject = (page: Page) => page.evaluate((id) => {
  const store = (window.__EDITOR_STORE as Store).getState();
  store.setLastCloudSave(new Date().toISOString());
  store.setProjectId(id);
}, PROJECT);

// #10565. The code that takes the bytes back is compiled for WASM only, so this is the
// one place that shows a reload keeps a model and a texture.
test('an imported model, texture and sky are still there after a reload @engine-smoke', async ({ page, editor }) => {
  // It opens the editor twice, and draws slowly in CI.
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  const stored = await serveProject(page);
  await editor.load();
  await openProject(page);
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Crate'));
  const entity = (name: string) => page.evaluate((wanted) =>
    Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).find((node) => node.name === wanted)?.entityId, name);
  await expect.poll(() => entity('Crate')).toBeTruthy();
  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().selectEntity(id, 'replace'), (await entity('Crate'))!);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().primaryId)).toBeTruthy();

  const arrived = () => [...stored.values()].filter(({ bytes }) => bytes).length;
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Upload normal map texture' }).first().click();
  await (await chooser).setFiles({ name: 'flat.png', mimeType: 'image/png', buffer: NORMAL_MAP });
  await expect.poll(arrived).toBe(1);
  await page.locator('.dv-tab', { hasText: 'Assets' }).click();
  await page.locator('input[type=file][accept*=".png"]').first().setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: PNG });
  await expect.poll(arrived).toBe(2);
  await page.locator('input[type=file][accept*=".glb"]').first().setInputFiles({ name: 'triangle.gltf', mimeType: 'model/gltf+json', buffer: triangle() });
  await expect.poll(arrived).toBe(3);
  const [normal, texture, model] = [...stored.values()];
  expect([normal, texture, model].map(({ kind }) => kind)).toEqual(['data_texture', 'texture', 'model']);

  // Nothing selected, so that no gizmo or outline is counted. The settings of the sky show then too.
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().clearSelection());
  await page.getByLabel('Upload skybox image').setInputFiles({ name: 'sky.jpg', mimeType: 'image/jpeg', buffer: SKY });
  await expect.poll(arrived).toBe(4);
  const before = await seen(page, ({ red, green, blue }) => Math.min(red, green, blue) > 200);

  // The scene names the files by the ids they are stored under.
  await expect(async () => {
    const scene = await save(page);
    for (const { assetId } of [normal, texture, model]) expect(scene).toContain(assetId);
  }).toPass({ timeout: E2E_TIMEOUT_ELEMENT_MS });
  const saved = await save(page);

  // A reload drops everything the page and the engine hold in memory.
  await editor.load();
  await openProject(page);
  expect(await page.evaluate((scene) => (window.__EDITOR_STORE as Store).getState().loadScene(scene), saved)).toBe(true);
  await page.locator('.dv-tab', { hasText: 'Assets' }).click();
  await expect(page.getByText('red.png', { exact: true })).toBeVisible();
  await expect(page.getByText('triangle.gltf', { exact: true }).last()).toBeVisible();
  await seen(page, ({ red, green, blue }) =>
    red > before.red / 2 && green > before.green / 2 && blue > before.blue / 2);
  // The engine has all three again, so a scene saved now still names them.
  const kept = await save(page);
  for (const { assetId } of [normal, texture, model]) expect(kept).toContain(assetId);
  await expect(page.getByText(/could not be loaded|Not loaded/)).toHaveCount(0);

  // A remix has the ids of its original. It must not find that project's files (#10597).
  const other = PROJECT.replace(/1$/, '2');
  await page.route(`**/api/projects/${other}/assets`, (route) => route.fulfill({ json: { assets: [] } }));
  expect(await page.evaluate(([id, scene]) => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.setProjectId(id);
    return store.loadScene(scene);
  }, [other, saved] as const)).toBe(true);
  await seen(page, ({ red, green, blue }) => red < before.red / 10 && green < before.green / 10 && blue < before.blue / 10);
});

// #10408, #10565. An unsliced sheet would show both colours.
test('an imported sprite sheet is still cut into frames after a reload @engine-smoke', async ({ page, editor }) => {
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  const stored = await serveProject(page);
  await editor.load();
  await openProject(page);
  await page.evaluate(() => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.setProjectType('2d');
    store.spawnSprite({ name: 'Hero' });
  });
  const hero = () => page.evaluate(() =>
    Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).find((node) => node.name === 'Hero')?.entityId);
  await expect.poll(hero).toBeTruthy();
  const id = (await hero())!;
  await page.evaluate((entity) => (window.__EDITOR_STORE as Store).getState().selectEntity(entity, 'replace'), id);
  // It lies over the button that imports.
  await page.getByRole('region', { name: 'Cookie consent' }).getByRole('button', { name: 'Decline' }).click();
  await page.getByRole('button', { name: 'Import Sprite Sheet' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Sprite Sheet' });
  await dialog.locator('input[type=file]').setInputFiles({ name: 'hero.png', mimeType: 'image/png', buffer: SHEET });
  await dialog.getByRole('button', { name: 'Import (2 frames)' }).click();
  await expect.poll(() => [...stored.values()].filter(({ bytes }) => bytes).length).toBe(1);
  // Nothing plays it, so it shows its first frame.
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().clearSelection());

  const showsTheFirstFrameOnly = () => seen(page, ({ red, green }) => red > 200 && green === 0);
  await showsTheFirstFrameOnly();
  const saved = await save(page);

  await editor.load();
  await openProject(page);
  expect(await page.evaluate((scene) => (window.__EDITOR_STORE as Store).getState().loadScene(scene), saved)).toBe(true);
  await showsTheFirstFrameOnly();
});

// #10565. A tileset belongs to no entity, so nothing but the scene names its image.
test('a tileset is drawn again after a reload @engine-smoke', async ({ page, editor }) => {
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  const stored = await serveProject(page);
  const tileset = '4ec30cf9-d98f-4e67-86d9-470a6cdbbe09';
  stored.set(tileset, { assetId: tileset, kind: 'texture', name: 'tiles.png', byteSize: SHEET.length, contentType: 'image/png', bytes: SHEET });
  await editor.load();
  await openProject(page);
  await page.evaluate(() => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.setProjectType('2d');
    store.spawnSprite({ name: 'Ground' });
  });
  const ground = () => page.evaluate(() =>
    Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).find((node) => node.name === 'Ground')?.entityId);
  await expect.poll(ground).toBeTruthy();
  await page.evaluate(([entity, assetId]) => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.setTileset(assetId, { assetId, name: 'Tiles', tileSize: [64, 64], gridSize: [2, 1], spacing: 0, margin: 0, tiles: [] });
    store.setTilemapData(entity, {
      tilesetAssetId: assetId, tileSize: [64, 64], mapSize: [2, 1], origin: 'Center',
      layers: [{ name: 'Ground', tiles: [1, null], visible: true, opacity: 1, isCollision: false }],
    });
    store.clearSelection();
  }, [(await ground())!, tileset] as const);
  await expect(async () => expect(await save(page)).toContain(tileset)).toPass({ timeout: E2E_TIMEOUT_ELEMENT_MS });
  const saved = await save(page);

  await editor.load();
  await openProject(page);
  expect(await page.evaluate((scene) => (window.__EDITOR_STORE as Store).getState().loadScene(scene), saved)).toBe(true);
  // The second tile, and not the whole image.
  await seen(page, ({ red, green }) => green > 200 && red === 0);
});
