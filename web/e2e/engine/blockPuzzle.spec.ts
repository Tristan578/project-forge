/**
 * Block Puzzle can be solved with the keyboard, and not without the blocks (#10670, #10666).
 *
 * It needs an engine that gives the player a controller each time Play starts. Without one the
 * player walks through the walls and the closed door.
 */
import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_LOAD_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';

type Store = typeof useEditorStore;

const engineMode = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);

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
  await hold(page, 'e', 'player', ([, y, z]) => y < 1.1 && z > 2.9);
  // It stays there. The player on the way back once hit it, and it flew behind them.
  for (let look = 0; look < 10; look += 1) expect((await position(page, 'block_03'))[2]).toBeCloseTo(2, 1);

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
