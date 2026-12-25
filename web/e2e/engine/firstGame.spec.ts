/**
 * The first game of someone who does not program (#10667, #10668, #10674).
 *
 * Every step is a click or a key, as a person would do it. The store is only read.
 */
import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import {
  E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS, E2E_TIMEOUT_TEST_MS,
} from '../constants';
import { emptySceneFile } from '../../src/lib/scenes/sceneValidation';
import { starterSceneFile } from '../../src/lib/scenes/starterScene';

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

/** A project as the dashboard creates it, opened by someone who is here for the first time. */
async function openNewProject(page: Page, sceneData: object = starterSceneFile('My game')) {
  await page.addInitScript(() => {
    localStorage.setItem('forge:preferred-backend', 'webgl2');
    localStorage.setItem('forge-welcomed', '1');
    localStorage.setItem('forge-mobile-dismissed', '1');
  });
  await page.route('**/api/projects/e2e-first-game', (route) => route.fulfill({
    status: 200,
    json: route.request().method() === 'GET' ? { name: 'My game', sceneData } : {},
  }));
  await page.goto('/editor/e2e-first-game', { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });

  const hint = page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Close this hint' }) });
  const nodes = () => page.evaluate(() => Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).map((node) => node.name));
  return { hint, nodes };
}

test.describe('From an empty project to "You Win!" [substituted: project server] @engine @engine-smoke', {
  annotation: [{ type: 'substitution', description: 'project server' }],
}, () => {
  test('with five clicks and the arrow keys', async ({ page }) => {
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    const { hint, nodes } = await openNewProject(page);
    await expect(hint).toContainText('add a player', { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    expect((await nodes()).sort()).toEqual(['Ground', 'Main Camera', 'Sun']);

    // Five clicks: a player, three coins, Play.
    await hint.getByRole('button', { name: 'Player' }).click();
    for (const name of ['Coin', 'Coin 2', 'Coin 3']) {
      await hint.getByRole('button', { name: 'Coin' }).click();
      await expect.poll(nodes, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toContain(name);
    }
    // The new object is selected, and says what it does.
    await expect(page.getByRole('group', { name: 'What does this do?' }).getByRole('button', { pressed: true })).toContainText('Coin');
    const coins = [await positionOf(page, 'Coin'), await positionOf(page, 'Coin 2'), await positionOf(page, 'Coin 3')];
    await hint.getByRole('button', { name: 'Play now' }).click();
    await expect(playing(page)).toBeVisible({ timeout: E2E_TIMEOUT_INTERACTION_MS });
    await expect(page.getByText('You can play, but there is no way to win yet.')).toHaveCount(0);
    await expect(page.getByText('Collected: 0 of 3')).toBeVisible();

    // The way to one coin can lead over another, so only the end counts.
    for (const coin of coins) await walkTo(page, 'Player', coin);
    await expect(page.getByText('Collected: 3 of 3')).toBeVisible({ timeout: E2E_TIMEOUT_INTERACTION_MS });
    await expect(page.getByText('You Win!')).toBeVisible({ timeout: E2E_TIMEOUT_INTERACTION_MS });

    // Esc brings back the scene as it was made.
    await page.keyboard.press('Escape');
    await expect(playing(page)).toHaveCount(0, { timeout: E2E_TIMEOUT_INTERACTION_MS });
    await expect.poll(nodes, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toHaveLength(7);
  });

  test('an enemy lets you start again, and the goal ends the game', async ({ page }) => {
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    const { hint, nodes } = await openNewProject(page);
    await expect(hint).toContainText('add a player', { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    await hint.getByRole('button', { name: 'Player' }).click();
    await hint.getByRole('button', { name: 'Goal' }).click();
    await expect.poll(nodes, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toContain('Goal');
    await page.getByRole('button', { name: 'Add Entity' }).click();
    await page.getByRole('menuitem', { name: 'Enemy' }).click();
    await expect(page.getByRole('group', { name: 'What does this do?' }).getByRole('button', { pressed: true }))
      .toContainText('Enemy', { timeout: E2E_TIMEOUT_INTERACTION_MS });
    const goal = await positionOf(page, 'Goal');

    // Whoever stands still is caught.
    await pressPlay(page);
    await expect(page.getByText('Caught! You start again.')).toBeVisible({ timeout: E2E_TIMEOUT_TEST_MS });
    await expect(playing(page)).toBeVisible({ timeout: E2E_TIMEOUT_INTERACTION_MS });
    await expect(page.getByText('You Win!')).toHaveCount(0);

    await walkTo(page, 'Player', goal);
    await expect(page.getByText('You Win!')).toBeVisible({ timeout: E2E_TIMEOUT_INTERACTION_MS });
  });

  test('Play starts an empty scene, and one click makes it a game that can be won', async ({ page }) => {
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    const { hint, nodes } = await openNewProject(page, emptySceneFile('My game', '3d'));
    await expect(hint).toContainText('add a player', { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    expect(await nodes()).toEqual(['Main Camera']);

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
