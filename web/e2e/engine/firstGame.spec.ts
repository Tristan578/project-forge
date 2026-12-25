/**
 * The first game of someone who does not program (#10668).
 *
 * Every step is a click or a key, as a person would do it. The store is only read.
 */
import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';

type Store = typeof useEditorStore;

const playing = (page: Page) => page.getByRole('status').filter({ hasText: 'Playing' });

async function pressPlay(page: Page) {
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(playing(page)).toBeVisible({ timeout: E2E_TIMEOUT_INTERACTION_MS });
}

/** The engine's own answer to where an object is. */
async function positionOf(page: Page, name: string): Promise<number[]> {
  return page.evaluate(async (wanted) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    const entityId = Object.values(nodes).find((node) => node.name === wanted)?.entityId;
    if (!entityId) throw new Error(`No object named ${wanted}`);
    const before = window.__FORGE_READ_ENTITY_OBSERVATION?.(entityId);
    window.__FORGE_DISPATCH?.('get_entity_details', { entityId });
    for (;;) {
      await new Promise(requestAnimationFrame);
      const now = window.__FORGE_READ_ENTITY_OBSERVATION?.(entityId);
      if (now && now !== before && now.transform) return [...now.transform.position];
    }
  }, name);
}

test.describe('A first game @engine @engine-smoke', () => {
  test('Play starts a game that cannot be won, and one click adds what is missing', async ({ page, editor }) => {
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    await editor.load();

    await pressPlay(page);
    await expect(page.getByText('You can play, but there is no way to win yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Add a goal' }).click();
    await expect(page.getByText('Added a goal.', { exact: false })).toBeVisible({ timeout: E2E_TIMEOUT_INTERACTION_MS });

    // Beside the player, or the game would be won as soon as it starts.
    const [player, goal] = [await positionOf(page, 'Player'), await positionOf(page, 'Goal')];
    expect(Math.hypot(player[0] - goal[0], player[2] - goal[2])).toBeGreaterThan(1.7);

    await pressPlay(page);
    await expect(page.getByText('You can play, but there is no way to win yet.')).toHaveCount(0);
    expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().noWayToWin)).toBe(false);

    // The keys work without a click into the view.
    const [startX] = await positionOf(page, 'Player');
    await page.keyboard.down('ArrowRight');
    await expect.poll(async () => (await positionOf(page, 'Player'))[0], { timeout: E2E_TIMEOUT_INTERACTION_MS })
      .toBeGreaterThan(startX + 0.5);
    await page.keyboard.up('ArrowRight');
  });
});
