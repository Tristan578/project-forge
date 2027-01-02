import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';
import { RUNNER_TEMPLATE } from '../../src/data/templates/runner';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
type Position = [number, number, number];
const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

async function observedPlayer(page: Page): Promise<Position | null> {
  return page.evaluate(async () => {
    if (!window.__FORGE_DISPATCH?.('get_entity_details', { entityId: 'player' })) {
      throw new Error('Native player transform query refused');
    }
    for (let i = 0; i < 3; ++i) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return window.__FORGE_READ_ENTITY_OBSERVATION?.('player')?.transform?.position ?? null;
  });
}

// #10780: the shipped Runner is not replaced with a test script. Actual input
// drives a lane change while the real engine continues forward progression.
// The separate native Table regression proves the exact two moves in one frame.
test('Endless Runner continues forward while a real keyboard input changes lanes @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const result = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().loadTemplate('runner'));
  if (!result.success) throw new Error(`Runner load refused: ${result.error}`);
  expect(result.skippedEntityIds).not.toContain('player');
  await expect.poll(async () => {
    const scene = JSON.parse(await save(page)) as { entities: { entityId: string; scriptData?: { source: string } }[] };
    return scene.entities.find(entity => entity.entityId === 'player')?.scriptData?.source;
  }, soon).toBe(RUNNER_TEMPLATE.scripts.player.source);

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode), soon).toBe('play');
  const canvas = page.locator('#game-canvas');
  await canvas.focus();
  await expect.poll(async () => {
    const position = await observedPlayer(page);
    return position !== null && position.every(Number.isFinite)
      && Math.abs(position[0]) < 0.1 && position[2] < -0.1;
  }, soon).toBe(true);
  const before = await observedPlayer(page);
  expect(before).not.toBeNull();
  const beforeZ = before![2];
  // Keep the high-cadence observation within the browser to avoid a
  // Playwright round-trip between every engine frame. Start sampling before
  // the real key input; read only actual QUERY_ENTITY_DETAILS observations.
  const tracePromise = page.evaluate(async timeout => {
    const positions: Position[] = [];
    const until = performance.now() + timeout;
    while (performance.now() < until) {
      if (!window.__FORGE_DISPATCH?.('get_entity_details', { entityId: 'player' })) {
        throw new Error('Native player transform query refused');
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const position = window.__FORGE_READ_ENTITY_OBSERVATION?.('player')?.transform?.position;
      if (position && position.every(Number.isFinite)) {
        const previous = positions.at(-1);
        if (!previous || previous[0] !== position[0] || previous[2] !== position[2]) {
          positions.push([...position]);
        }
        if (position[0] >= 1.94) break;
      }
    }
    return positions;
  }, E2E_TIMEOUT_INTERACTION_MS);
  await page.keyboard.down('ArrowRight');
  let trace: Position[];
  try {
    trace = await tracePromise;
  } finally {
    await page.keyboard.up('ArrowRight');
  }
  // Require two genuinely distinct observations inside the lane transition.
  // An instantaneous jump to the destination or forward movement only after
  // completion does not pass this assertion.
  const interior = trace.filter(position => position[0] > 0.05 && position[0] < 1.94);
  expect(interior.some((earlier, i) => interior.slice(i + 1).some(later =>
    later[0] > earlier[0] + 0.01 && later[2] < earlier[2] - 0.01
  )), `native lane transition observations: ${JSON.stringify(interior)}`).toBe(true);
  const settled = trace.at(-1);
  expect(settled).toBeDefined();
  expect(Math.abs(settled![0] - 2)).toBeLessThan(0.15);
  expect(settled![2]).toBeLessThan(beforeZ - 0.1);
  // Motion must continue after the independently observed destination.
  await expect.poll(async () => {
    const next = await observedPlayer(page);
    return next !== null && next.every(Number.isFinite) && Math.abs(next[0] - 2) < 0.15 && next[2] < settled![2] - 0.1;
  }, soon).toBe(true);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode), soon).toBe('edit');
});
