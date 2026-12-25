import type { Page } from '@playwright/test';
import type { useDialogueStore } from '@/stores/dialogueStore';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_LOAD_MS, E2E_TIMEOUT_WASM_MS } from '../constants';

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

/**
 * Make an object that the player overlaps and that stays there. A solid one would be pushed
 * out of them within a few frames, and more of them on a faster machine.
 */
async function makeZone(page: Page, entityId: string) {
  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().togglePhysics(id, true), entityId);
  // The engine takes the settings only for an object that has physics already.
  await page.waitForTimeout(500);
  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().updatePhysics(id, {
    bodyType: 'fixed', isSensor: true, colliderShape: 'auto', restitution: 0, friction: 0.5, density: 1, gravityScale: 0,
    lockTranslationX: false, lockTranslationY: false, lockTranslationZ: false, lockRotationX: false, lockRotationY: false, lockRotationZ: false,
  }), entityId);
  await page.waitForTimeout(500);
}

// #10649. Only the real engine can show that it lets go of a key when a menu takes the
// focus, and that it puts the scene back and plays again without the editor leaving Play.
test('a menu stops the character, and "Retry" starts the game again without leaving Play @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await page.locator('.dv-tab', { hasText: 'UI Builder' }).click();
  await addScreen(page, 'Counter', 'HUD');
  await addScreen(page, 'Over', 'Game Over');
  // The game goes on behind this one, to show that the character does not.
  await page.getByLabel('Pause the game while it is open').uncheck();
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
  const ui = page.getByTestId('game-ui');
  // The start menu pauses the game.
  await expect(page.getByRole('dialog', { name: 'Start' })).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });
  await expect.poll(() => engineMode(page)).toBe('paused');
  const frame = async () => Number(/frame (\d+)/.exec(await ui.innerText())?.[1] ?? 0);
  // The start menu has the keys, although the editor's Play button had the focus.
  await expect(ui.getByRole('button', { name: 'Play', exact: true })).toBeFocused();
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Start' })).toHaveCount(0);
  await expect.poll(() => engineMode(page)).toBe('play');
  await expect.poll(frame).toBeGreaterThan(3);
  await expect(ui).toContainText('standing');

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
  // The game is at its beginning, so its start menu is open again and pauses it.
  await expect(page.getByRole('dialog', { name: 'Start' })).toBeVisible();
  await expect.poll(() => engineMode(page)).toBe('paused');
  await page.waitForTimeout(400);
  await ui.getByRole('button', { name: 'Quit', exact: true }).click();
  // The third time, after the start and the first "Play". A restart from a pause, which the editor has to show as Play before the menu pauses it again.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __modes: string[] }).__modes.filter((mode) => mode === 'play').length)).toBe(3);
  await expect.poll(() => engineMode(page)).toBe('paused');
  await page.waitForTimeout(400);
  await ui.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => engineMode(page)).toBe('play');
  // Its scripts have started over: the count went down once.
  const starts = () => page.evaluate(() => (window as unknown as { __frames: number[] }).__frames
    .filter((count, index, all) => index > 0 && count < all[index - 1]).length);
  await expect.poll(starts).toBeGreaterThan(0);
  await expect(ui).toContainText('standing');
  // Never Edit, which would be a Stop.
  expect(await page.evaluate(() => (window as unknown as { __modes: string[] }).__modes.lastIndexOf('edit'))).toBeLessThan(1);

  await page.locator('#game-canvas').click();
  await page.keyboard.press('Escape');
  await expect.poll(() => engineMode(page)).toBe('edit');
  await expect(ui).toHaveCount(0);
  expect(await authored()).toBe(before);
});

// #10656. The engine decides what is collected, and the score on the screen has to follow it.
test('the HUD counts what the player collects, without a script @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await page.locator('.dv-tab', { hasText: 'UI Builder' }).click();
  await addScreen(page, 'Points', 'HUD');
  const ids = await page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.setCompletionMode('sandbox');
    const player = state.spawnEntity('capsule', 'Player', [0, 1, 0]);
    const gem = state.spawnEntity('cube', 'Gem', [0.2, 1, 0]);
    if (!player || !gem) throw new Error('The engine did not take the spawn');
    return { player, gem };
  });
  await editor.waitForEntityCount(2);
  await page.evaluate(({ player, gem }) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.addGameComponent(player, { type: 'characterController', characterController: { speed: 5, jumpHeight: 2, gravityScale: 0, canDoubleJump: false } });
    state.addGameComponent(gem, { type: 'collectible', collectible: { value: 5, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 0 } });
    state.togglePhysics(player, true);
  }, ids);
  await makeZone(page, ids.gem);
  await page.locator('button[title*="Play"], button[title*="play"]').first().click();
  await expect(page.getByTestId('game-ui')).toContainText('Score: 5', { timeout: E2E_TIMEOUT_LOAD_MS });
});

// #10656. Health changes in the engine without an edit, so only the engine can tell the bar.
test('the health bar is full at first and goes down in a damage zone until the game is over, without a script @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await page.locator('.dv-tab', { hasText: 'UI Builder' }).click();
  await addScreen(page, 'Health', 'HUD');
  await addScreen(page, 'Lost', 'Game Over');
  const ids = await page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.setCompletionMode('sandbox');
    const player = state.spawnEntity('capsule', 'Player', [0, 1, 0]);
    const zone = state.spawnEntity('cube', 'Fire', [0.2, 1, 0]);
    if (!player || !zone) throw new Error('The engine did not take the spawn');
    return { player, zone };
  });
  await editor.waitForEntityCount(2);
  await page.evaluate(({ player, zone }) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.addGameComponent(player, { type: 'characterController', characterController: { speed: 5, jumpHeight: 2, gravityScale: 0, canDoubleJump: false } });
    state.addGameComponent(player, {
      type: 'health', health: { maxHp: 20, currentHp: 20, invincibilitySecs: 0, respawnOnDeath: false, respawnPoint: [0, 1, 0], despawnOnDeath: false },
    });
    // Slow enough for the full bar to be seen for a second: it shows whole numbers, rounded up.
    state.addGameComponent(zone, { type: 'damageZone', damageZone: { damagePerSecond: 1, oneShot: false } });
    state.togglePhysics(player, true);
    // All that the bar has shown, because it is full only for a moment.
    const seen: [string | null, string | null][] = [];
    Object.assign(window, { __health: seen });
    new MutationObserver(() => {
      const bar = document.querySelector('[data-testid="game-ui"] [role="progressbar"]');
      const now: [string | null, string | null] = [bar?.getAttribute('aria-valuenow') ?? null, bar?.getAttribute('aria-valuemax') ?? null];
      if (now[0] !== null && now[0] !== seen.at(-1)?.[0]) seen.push(now);
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-valuenow'] });
  }, ids);
  await makeZone(page, ids.zone);
  await page.locator('button[title*="Play"], button[title*="play"]').first().click();
  const seen = () => page.evaluate(() => (window as unknown as { __health: [string, string][] }).__health.map(([now, max]) => [Number(now), Number(max)]));
  await expect.poll(async () => (await seen()).length, { timeout: E2E_TIMEOUT_LOAD_MS }).toBeGreaterThan(1);
  const [first, ...rest] = await seen();
  // The highest health is that of this player, and not the 100 of the preset.
  expect(first).toEqual([20, 20]);
  expect(rest.at(-1)![0]).toBeLessThan(20);
  // And the author's own end screen comes when none is left (#10701).
  await expect(page.getByRole('dialog', { name: 'Lost' })).toBeVisible({ timeout: E2E_TIMEOUT_WASM_MS });
});

// #10650. Only the real engine can show that it lets go of a key when a conversation takes the focus.
test('a conversation stops the character, and gives the keys back at its end @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await page.locator('.dv-tab', { hasText: 'UI Builder' }).click();
  await addScreen(page, 'Counter', 'HUD');
  await page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.setCompletionMode('sandbox');
    const id = state.spawnEntity('cube', 'Scripted');
    if (!id) throw new Error('The engine did not spawn a cube');
    state.setScript(id, `
let frames = 0;
let started = false;
function onUpdate() {
  frames += 1;
  const walking = forge.input.isPressed('move_forward');
  forge.state.set('score', 'frame ' + frames + (walking ? ' walking' : ' standing'));
  if (walking && !started) { started = true; forge.dialogue.start('talk'); }
}`, true);
  });
  await page.evaluate((trees) => (window.__DIALOGUE_STORE as typeof useDialogueStore).getState().loadTrees(trees), {
    talk: {
      id: 'talk', name: 'Talk', startNodeId: 'a', variables: {},
      nodes: [
        { id: 'a', type: 'text' as const, speaker: 'Guard', text: 'Halt! '.repeat(40), next: 'b' },
        { id: 'b', type: 'choice' as const, text: 'Your name?', choices: [{ id: 'x', text: 'A friend', nextNodeId: null }, { id: 'y', text: 'Nobody', nextNodeId: null }] },
      ],
    },
  });
  await editor.waitForEntityCount(1);
  await page.locator('button[title*="Play"], button[title*="play"]').first().click();
  const ui = page.getByTestId('game-ui');
  await expect(ui).toContainText('standing', { timeout: E2E_TIMEOUT_LOAD_MS });
  await page.locator('#game-canvas').click();
  await page.keyboard.down('KeyW');
  const box = page.getByRole('dialog', { name: 'Conversation' });
  await expect(box).toBeVisible();
  await expect(box).toBeFocused();
  // The key is still down, and the game does not have it any more.
  await expect(ui).toContainText('standing');
  await page.keyboard.up('KeyW');
  await page.waitForTimeout(400);
  // The line is still appearing: the first completes it, and the second goes on.
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  const question = page.getByRole('group', { name: 'Your name?' });
  await expect(question).toBeFocused();
  // Too early for a choice.
  await page.keyboard.press('1');
  await expect(question).toBeVisible();
  await page.waitForTimeout(400);
  await page.keyboard.press('Tab');
  await expect(question.getByRole('button', { name: 'A friend' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(box).toHaveCount(0);
  await expect(page.locator('#game-canvas')).toBeFocused();
  await page.keyboard.down('KeyW');
  await expect(ui).toContainText('walking');
  await page.keyboard.up('KeyW');
});

// #10650. The engine decides when a Dialogue Trigger fires.
test('a Dialogue Trigger starts a conversation without a script @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const ids = await page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.setCompletionMode('sandbox');
    const player = state.spawnEntity('capsule', 'Player', [0, 1, 0]);
    const guard = state.spawnEntity('cube', 'Guard', [1, 1, 0]);
    if (!player || !guard) throw new Error('The engine did not take the spawn');
    const tree = (window.__DIALOGUE_STORE as typeof useDialogueStore).getState().addTree('Talk', 'Who goes there?');
    return { player, guard, tree };
  });
  await editor.waitForEntityCount(2);
  await page.evaluate(({ player, guard, tree }) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.addGameComponent(player, { type: 'characterController', characterController: { speed: 5, jumpHeight: 2, gravityScale: 0, canDoubleJump: false } });
    state.addGameComponent(guard, { type: 'dialogueTrigger', dialogueTrigger: { treeId: tree, triggerRadius: 5, requireInteract: false, interactKey: 'interact', oneShot: true } });
  }, ids);
  await page.locator('button[title*="Play"], button[title*="play"]').first().click();
  const box = page.getByRole('dialog', { name: 'Conversation' });
  await expect(box).toContainText('Who goes there?', { timeout: E2E_TIMEOUT_LOAD_MS });
  // It reacts a moment after it opens.
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(box).toHaveCount(0);
});
