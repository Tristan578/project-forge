/**
 * The first game of someone who does not program (#10668).
 *
 * Every step is a click or a key, as a person would do it. The store is only read.
 */
import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { emptySceneFile } from '../../src/lib/scenes/sceneValidation';
import {
  E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS, E2E_TIMEOUT_TEST_MS,
} from '../constants';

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

/** Hold the arrow keys until an object stands within half a unit of a place, on both axes. */
async function walkTo(page: Page, name: string, [x, , z]: number[]) {
  const steps = [
    { axis: 0, goal: x, less: 'ArrowRight', more: 'ArrowLeft' },
    { axis: 2, goal: z, less: 'ArrowDown', more: 'ArrowUp' },
  ];
  const won = page.getByText('You Win!');
  await expect(async () => {
    if (await won.count() > 0) return;
    for (const { axis, goal, less, more } of steps) {
      const start = (await positionOf(page, name))[axis];
      if (Math.abs(start - goal) < 0.5) continue;
      const forward = start < goal;
      await page.keyboard.down(forward ? less : more);
      await expect.poll(async () => {
        const now = (await positionOf(page, name))[axis];
        return forward ? now >= goal - 0.4 : now <= goal + 0.4;
      }, { intervals: [20], timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(true);
      await page.keyboard.up(forward ? less : more);
    }
    const now = await positionOf(page, name);
    expect(Math.hypot(now[0] - x, now[2] - z)).toBeLessThan(0.9);
  }).toPass({ timeout: E2E_TIMEOUT_TEST_MS });
}

/** The engine's own first scene has objects. A project that was just made has none. */
async function openEmptyProject(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('forge:preferred-backend', 'webgl2');
    localStorage.setItem('forge-welcomed', '1');
    localStorage.setItem('forge-mobile-dismissed', '1');
    localStorage.setItem('forge-checklist-dismissed', '1');
  });
  await page.route('**/api/projects/e2e-first-game', (route) => route.fulfill({
    status: 200,
    json: route.request().method() === 'GET' ? { name: 'My game', sceneData: emptySceneFile('My game', '3d') } : {},
  }));
  await page.goto('/editor/e2e-first-game', { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
  await page.waitForFunction(() => {
    // The camera is there once the engine is, and stays through every load.
    const names = Object.values((window.__EDITOR_STORE as Store | undefined)?.getState().sceneGraph.nodes ?? {}).map(({ name }) => name);
    return names.includes('Main Camera') && !names.includes('Player');
  }, undefined, { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
}

test.describe('A first game [substituted: project server] @engine @engine-smoke', {
  annotation: [{ type: 'substitution', description: 'project server' }],
}, () => {
  test('Play starts an empty project, and one click makes it a game that can be won', async ({ page }) => {
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    await openEmptyProject(page);

    await pressPlay(page);
    await expect(page.getByText('You can play, but there is no way to win yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Add a goal' }).click();
    await expect(page.getByText('Added a player and a goal.', { exact: false })).toBeVisible({ timeout: E2E_TIMEOUT_INTERACTION_MS });

    // Beside the player, or the game would be won as soon as it starts.
    const [player, goal] = [await positionOf(page, 'Player'), await positionOf(page, 'Goal')];
    expect(Math.hypot(player[0] - goal[0], player[2] - goal[2])).toBeGreaterThan(1.7);

    await pressPlay(page);
    await expect(page.getByText('You can play, but there is no way to win yet.')).toHaveCount(0);

    // The keys work without a click into the view, and the goal does what the message promised.
    await walkTo(page, 'Player', goal);
    await expect(page.getByText('You Win!')).toBeVisible({ timeout: E2E_TIMEOUT_INTERACTION_MS });
  });
});
