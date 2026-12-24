import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_LOAD_MS } from '../constants';

type Store = typeof useEditorStore;

const engineMode = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);

/** Counts its frames, and says whether the engine holds the key for walking. The menu opens while it is held. */
const SCRIPT = `
let frames = 0;
let opened = false;
function onUpdate() {
  frames += 1;
  const walking = forge.input.isPressed('move_forward');
  forge.state.set('score', 'frame ' + frames + (walking ? ' walking' : ' standing'));
  if (walking && !opened) { opened = true; forge.ui.showScreen('Over'); }
}`;

async function addScreen(page: Page, name: string, preset: string) {
  // The view shows the screen that is being made, with buttons of its own.
  const panel = page.getByRole('tabpanel', { name: 'UI Builder' });
  page.once('dialog', (dialog) => dialog.accept(name));
  await panel.getByTitle('Create new screen').click();
  await panel.getByRole('button', { name: preset, exact: true }).click();
  await expect(panel.getByRole('button', { name, exact: true })).toBeVisible();
}

// #10649. Only the real engine can show that it lets go of a key when a menu takes the
// focus, and that it puts the scene back and plays again without the editor leaving Play.
test('a menu stops the character, and "Retry" starts the game again without leaving Play @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await page.locator('.dv-tab', { hasText: 'UI Builder' }).click();
  await addScreen(page, 'Counter', 'HUD');
  await addScreen(page, 'Over', 'Game Over');
  await addScreen(page, 'Start', 'Main Menu');
  // Shown as it will be in the game, and nothing of it once another tab is in front.
  await expect(page.getByTestId('ui-design').getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await page.evaluate((script) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    // No goal, so that Play does not ask for one.
    state.setCompletionMode('sandbox');
    const id = state.spawnEntity('cube', 'Scripted');
    if (!id) throw new Error('The engine did not spawn a cube');
    state.setScript(id, script, true);
    // Every mode that the editor goes through from here on.
    const modes: string[] = [];
    Object.assign(window, { __modes: modes });
    (window.__EDITOR_STORE as Store).subscribe(({ engineMode }) => { if (modes.at(-1) !== engineMode) modes.push(engineMode); });
  }, SCRIPT);
  await editor.waitForEntityCount(1);
  const authored = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneGraph.rootIds.length);
  const before = await authored();

  await page.locator('button[title*="Play"], button[title*="play"]').first().click();
  await expect.poll(() => engineMode(page), { timeout: E2E_TIMEOUT_LOAD_MS }).toBe('play');
  const ui = page.getByTestId('game-ui');
  const frame = async () => Number(/frame (\d+)/.exec(await ui.innerText())?.[1] ?? 0);
  await expect.poll(frame).toBeGreaterThan(3);
  await expect(ui).toContainText('standing');
  // The start menu has the keys, although the editor's Play button had the focus.
  await expect(ui.getByRole('button', { name: 'Play', exact: true })).toBeFocused();
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Start' })).toHaveCount(0);

  await page.locator('#game-canvas').click();
  await page.keyboard.down('KeyW');
  await expect(page.getByRole('dialog', { name: 'Over' })).toBeVisible();
  // The key is still down, and the game does not have it any more.
  await expect(ui).toContainText('standing');
  await page.keyboard.up('KeyW');
  await expect.poll(frame, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBeGreaterThan(10);

  // Every number that the script has shown from here on.
  await page.evaluate(() => {
    const seen: number[] = [];
    Object.assign(window, { __frames: seen });
    const box = document.querySelector('[data-testid="game-ui"]')!;
    new MutationObserver(() => {
      const count = Number(/frame (\d+)/.exec(box.textContent ?? '')?.[1]);
      if (count > 0) seen.push(count);
    }).observe(box, { subtree: true, childList: true, characterData: true });
  });
  await ui.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('dialog', { name: 'Over' })).toHaveCount(0);
  // Its scripts have started over: the count went down once.
  const starts = () => page.evaluate(() => (window as unknown as { __frames: number[] }).__frames
    .filter((count, index, all) => index > 0 && count < all[index - 1]).length);
  await expect.poll(starts).toBe(1);
  await expect(ui).toContainText('standing');
  // The game is at its beginning, so its start menu is open again.
  await page.waitForTimeout(400);
  await ui.getByRole('button', { name: 'Play', exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { __modes: string[] }).__modes)).toEqual(['edit', 'play']);

  await page.locator('#game-canvas').click();
  await page.keyboard.press('Escape');
  await expect.poll(() => engineMode(page)).toBe('edit');
  await expect(ui).toHaveCount(0);
  expect(await authored()).toBe(before);
});
