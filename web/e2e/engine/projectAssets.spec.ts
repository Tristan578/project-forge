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

/** Half a second of silence, as a WAV. */
function wav(): Buffer {
  const samples = 4000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1'); header.writeUInt32LE(36 + samples, 4); header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24); header.writeUInt32LE(8000, 28); header.writeUInt16LE(1, 32); header.writeUInt16LE(8, 34);
  header.write('data', 36, 'latin1'); header.writeUInt32LE(samples, 40);
  return Buffer.concat([header, Buffer.alloc(samples, 128)]);
}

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

/** Wait until more than this much of the viewport is clearly red and green. */
async function seen(page: Page, atLeast: { red: number; green: number }): Promise<ViewportColours> {
  const count = await lookAtViewport(page);
  let now = await count();
  await expect.poll(async () => {
    now = await count();
    return now.red > atLeast.red && now.green > atLeast.green;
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
// one place that shows a reload keeps a model and a texture. A sound was silent after it (#10828).
test('an imported model, texture and sound are still there after a reload @engine-smoke', async ({ page, editor }) => {
  // It opens the editor twice, and draws slowly in CI.
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  const stored = await serveProject(page);
  // Every start of a sound, with the length of its clip.
  await page.addInitScript(() => {
    const started: number[] = [];
    (window as unknown as { __started: number[] }).__started = started;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...args) {
      started.push(this.buffer?.duration ?? 0);
      return start.apply(this, args);
    };
  });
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
  await page.locator('input[type=file][accept*=".wav"]').first().setInputFiles({ name: 'song.wav', mimeType: 'audio/wav', buffer: wav() });
  await expect.poll(arrived).toBe(4);
  const [normal, texture, model, sound] = [...stored.values()];
  expect([normal, texture, model, sound].map(({ kind }) => kind)).toEqual(['data_texture', 'texture', 'model', 'audio']);
  await page.evaluate(([entityId, assetId]) => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.setCompletionMode('sandbox');
    store.setAudio(entityId, {
      assetId, autoplay: true, loopAudio: true, volume: 1, pitch: 1, spatial: false, maxDistance: 50, refDistance: 1, rolloffFactor: 1, bus: 'music',
    });
  }, [(await entity('Crate'))!, sound.assetId] as const);

  // The scene names the files by the ids they are stored under.
  await expect(async () => {
    const scene = await save(page);
    for (const { assetId } of [normal, texture, model, sound]) expect(scene).toContain(assetId);
    expect(scene).toMatch(/"autoplay":\s*true/);
  }).toPass({ timeout: E2E_TIMEOUT_ELEMENT_MS });
  const saved = await save(page);

  // Nothing selected, so that no gizmo or outline is counted.
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().clearSelection());
  const before = await seen(page, { red: 200, green: 200 });

  // A reload drops everything the page and the engine hold in memory.
  await editor.load();
  await openProject(page);
  expect(await page.evaluate((scene) => (window.__EDITOR_STORE as Store).getState().loadScene(scene), saved)).toBe(true);
  await page.locator('.dv-tab', { hasText: 'Assets' }).click();
  await expect(page.getByText('red.png', { exact: true })).toBeVisible();
  await expect(page.getByText('triangle.gltf', { exact: true }).last()).toBeVisible();
  await seen(page, { red: before.red / 2, green: before.green / 2 });
  // The engine has all three again, so a scene saved now still names them.
  const kept = await save(page);
  for (const { assetId } of [normal, texture, model, sound]) expect(kept).toContain(assetId);
  await expect(page.getByText(/could not be loaded|Not loaded/)).toHaveCount(0);

  // The preview plays the sound that was brought back, although nothing was selected since.
  const started = () => page.evaluate(() => (window as unknown as { __started: number[] }).__started);
  expect(await started()).toEqual([]);
  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().playAudio(id), (await entity('Crate'))!);
  await expect.poll(started).toEqual([0.5]);
  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().stopAudio(id), (await entity('Crate'))!);

  // So does Play, by itself: the sound has Autoplay.
  await page.getByRole('button', { name: 'Play', exact: true }).first().click();
  await expect.poll(started).toEqual([0.5, 0.5]);
});
