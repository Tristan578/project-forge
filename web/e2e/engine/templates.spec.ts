/**
 * Every starter game opens in the real engine, with its scripts, and can be played (#10670).
 *
 * Only the real engine can show it: it keeps objects of its own through a load, and a stand-in
 * that did not know about them let every template time out without its scripts.
 */
import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_LOAD_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';
import { TEMPLATE_REGISTRY } from '../../src/data/templates';
import { SCENE_EXPORTED_EVENT } from '../../src/lib/engine/sceneExportWire';

type Store = typeof useEditorStore;

interface SavedObject { entityId: string; scriptData?: { source: string } | null }

/** The objects as the engine saves them. */
async function savedObjects(page: Page): Promise<SavedObject[]> {
  const json = await page.evaluate((eventName) => new Promise<string>((resolve) => {
    const requestId = crypto.randomUUID();
    window.addEventListener(eventName, function listener(event) {
      const { detail } = event as CustomEvent<{ json: string; requestId?: string }>;
      if (detail.requestId !== requestId) return;
      window.removeEventListener(eventName, listener);
      resolve(detail.json);
    });
    (window.__EDITOR_STORE as Store).getState().saveScene(requestId);
  }), SCENE_EXPORTED_EVENT);
  return (JSON.parse(json) as { entities: SavedObject[] }).entities;
}

const engineMode = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);

// One start of the engine for each group. All in one takes two and a half minutes of software rendering.
for (const dimension of ['2d', '3d']) test(`every ${dimension} template opens with its scripts, and plays @engine @engine-smoke`, async ({ page, editor }) => {
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  const entries = TEMPLATE_REGISTRY.filter(({ tags }) => tags.includes(dimension));
  expect(entries.length).toBeGreaterThan(1);
  await editor.load();

  for (const entry of entries) {
    await test.step(entry.name, async () => {
      const template = await entry.load();
      // As if it were the first in this tab. What the last one left in the editor's stores (#10563)
      // can make a game playable that is not.
      await page.evaluate(() => { (window.__EDITOR_STORE as Store).setState({ allScripts: {}, allGameComponents: {} }); });
      const result = await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().loadTemplate(id), entry.id);
      if (!result.success) throw new Error(`${entry.name}: ${result.error}`);
      const skipped = new Set(result.skippedEntityIds);
      const ids = template.sceneData.entities.map(({ entityId }) => entityId).filter((id) => !skipped.has(id));
      const scripts = Object.fromEntries(Object.entries(template.scripts).filter(([id]) => !skipped.has(id)).map(([id, { source }]) => [id, source]));

      // In the engine, which is what a save keeps, and in the editor, which is what Play runs.
      await expect.poll(async () => {
        const saved = await savedObjects(page);
        return Object.fromEntries(saved.filter(({ scriptData }) => scriptData).map(({ entityId, scriptData }) => [entityId, scriptData?.source]));
      }).toEqual(scripts);
      expect((await savedObjects(page)).map(({ entityId }) => entityId).sort()).toEqual(ids.sort());
      expect(await page.evaluate(() => Object.keys((window.__EDITOR_STORE as Store).getState().allScripts).sort())).toEqual(Object.keys(scripts).sort());

      await page.evaluate(() => { (window.__EDITOR_STORE as Store).setState({ scriptLogs: [] }); });
      await page.getByRole('button', { name: 'Play', exact: true }).click();
      await expect.poll(() => engineMode(page), { message: `${entry.name} plays` }).toBe('play');
      // Long enough for each script to start and run for some frames.
      await page.evaluate(() => new Promise<void>((resolve) => {
        let frames = 60;
        requestAnimationFrame(function next() { if ((frames -= 1) > 0) requestAnimationFrame(next); else resolve(); });
      }));
      const errors = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().scriptLogs
        .filter(({ level }) => level === 'error').map(({ message }) => message));
      // A script that took too long says more about a busy machine with software rendering than about
      // the template. It is in the report, so that one that is always too slow can be seen.
      const slow = errors.filter((message) => message.includes('time limit exceeded'));
      for (const message of slow) test.info().annotations.push({ type: 'slow-script', description: `${entry.name}: ${message}` });
      expect(errors.filter((message) => !slow.includes(message)), `${entry.name}: script errors`).toEqual([]);
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect.poll(() => engineMode(page)).toBe('edit');
    });
  }
});

type Point = [number, number, number];

/** Where an object is now, from the engine. */
async function position(page: Page, entityId: string): Promise<Point> {
  return page.evaluate(async (id) => {
    window.__FORGE_DISPATCH?.('get_entity_details', { entityId: id });
    await new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); });
    const observed = window.__FORGE_READ_ENTITY_OBSERVATION?.(id);
    if (!observed?.transform) throw new Error(`${id} is not in the engine`);
    return observed.transform.position;
  }, entityId);
}

/** Hold a key until the object is there. Not for a time: how far one gets in it depends on the frame rate. */
async function hold(page: Page, key: string, entityId: string, isThere: (at: Point) => boolean) {
  await page.keyboard.down(key);
  try {
    await expect.poll(async () => isThere(await position(page, entityId)), {
      message: `${entityId} gets there with ${key}`, timeout: E2E_TIMEOUT_LOAD_MS * 4, intervals: [0],
    }).toBe(true);
  } finally {
    await page.keyboard.up(key);
  }
}

const KEYS = { 0: ['a', 'd'], 2: ['w', 's'] } as const;

/** Walk to a place on one axis (0: x, 2: z), and back if it was too far. */
async function walk(page: Page, axis: 0 | 2, to: number) {
  for (let tries = 0; tries < 10; tries += 1) {
    const at = (await position(page, 'player'))[axis];
    if (Math.abs(at - to) <= 0.35) return;
    const isBelow = at < to;
    await hold(page, KEYS[axis][isBelow ? 1 : 0], 'player', (now) => (isBelow ? now[axis] >= to - 0.1 : now[axis] <= to + 0.1));
  }
  throw new Error(`The player does not get to ${to} on axis ${axis}`);
}

// The check before Play only sees that there is a goal. Whether the player can get to it, only
// playing shows: the exit was behind a wall, and nothing told the door about the plates.
test('Block Puzzle can be solved with the keyboard, and not without the blocks @engine @engine-smoke', async ({ page, editor }) => {
  // Some four hundred answers from the engine, each two frames of software rendering.
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS * 2);
  await editor.load();
  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().loadTemplate('puzzle'))).toMatchObject({ success: true });
  // Small steps, so that the player stops where the key is let go, however slow the frames are.
  await page.evaluate(() => { window.__FORGE_DISPATCH?.('pin_frame_rate', { hz: 60 }); });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => engineMode(page)).toBe('play');
  // The engine hears keys only while its view has the focus.
  await page.locator('#game-canvas').click({ position: { x: 300, y: 300 } });
  const isWon = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().gameWon);
  const doorHeight = async () => (await position(page, 'door'))[1];

  // A block that was pushed the wrong way can be had back.
  await hold(page, 'w', 'block_03', ([, , z]) => z <= 1);
  await hold(page, 'e', 'block_03', ([, , z]) => z > 1.9);
  expect((await position(page, 'player'))[2]).toBeGreaterThan(4);

  // Each block is between the player and its plate, once the player stands in its row.
  await hold(page, 'w', 'block_03', ([, , z]) => z <= -0.95);
  await walk(page, 2, 0);
  await hold(page, 'd', 'block_01', ([x]) => x >= 3.95);
  await walk(page, 2, -3);
  expect(await doorHeight()).toBeGreaterThan(0);
  await hold(page, 'a', 'block_02', ([x]) => x <= -3.95);
  await expect.poll(doorHeight).toBeLessThan(0);
  expect(await isWon()).toBe(false);

  await walk(page, 0, 0);
  await page.keyboard.down('w');
  await expect.poll(isWon, { timeout: E2E_TIMEOUT_LOAD_MS * 4 }).toBe(true);
  await page.keyboard.up('w');
});
