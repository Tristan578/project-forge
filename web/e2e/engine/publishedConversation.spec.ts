import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { useDialogueStore } from '@/stores/dialogueStore';
import type { useEditorStore } from '@/stores/editorStore';
import { gameLabel } from '@/lib/play/gamePlayer';
import { withOwnPartsOnly } from '@/lib/play/gameConversations';
import { makePlayerUi } from '@/lib/play/playerGameUi';
import { envelope } from '@/lib/play/playerMessages';
import { toPlayerScene } from '@/lib/security/sceneForOthers';
import { test, expect } from '../fixtures/editor.fixture';
import { save } from '../lib/saveScene';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS, E2E_TIMEOUT_WASM_MS } from '../constants';

type Store = typeof useEditorStore;

const WEB_ROOT = path.resolve(__dirname, '..', '..');
const { buildPlayer } = createRequire(__filename)(path.join(WEB_ROOT, 'scripts', 'build-player.cjs')) as {
  buildPlayer(build: string, output: string): Promise<unknown>;
};

const talk = (id: string, text: string) => ({
  id, name: id, startNodeId: 'a', variables: {},
  nodes: [
    { id: 'a', type: 'text' as const, speaker: 'Guard', text, next: 'b' },
    { id: 'b', type: 'choice' as const, text: 'Your name?', choices: [{ id: 'x', text: 'A friend', nextNodeId: 'c' }, { id: 'y', text: 'Nobody', nextNodeId: null }] },
    { id: 'c', type: 'text' as const, speaker: 'Guard', text: 'Pass.', next: null },
  ],
});

// #10650. The whole way of a conversation but for the server: a scene that the real engine has
// saved, the parts that publishing keeps of it and /api/play sends, and the real player with the
// real engine on an origin of its own. There is no script, so only the engine can start it.
test('a Dialogue Trigger starts a conversation in a published game, and one that nothing starts is not in it @engine-smoke', async ({ page, editor, context }) => {
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  await editor.load();
  const ids = await page.evaluate((trees) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.setCompletionMode('sandbox');
    (window.__DIALOGUE_STORE as typeof useDialogueStore).getState().loadTrees(trees);
    const player = state.spawnEntity('capsule', 'Player', [0, 1, 0]);
    const guard = state.spawnEntity('cube', 'Guard', [1, 1, 0]);
    if (!player || !guard) throw new Error('The engine did not take the spawn');
    return { player, guard };
  }, { gate: talk('gate', 'Who goes there?'), draft: talk('draft', 'The secret ending') });
  await editor.waitForEntityCount(2);
  await page.evaluate(({ player, guard }) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.addGameComponent(player, { type: 'characterController', characterController: { speed: 5, jumpHeight: 2, gravityScale: 0, canDoubleJump: false } });
    state.addGameComponent(guard, { type: 'dialogueTrigger', dialogueTrigger: { treeId: 'gate', triggerRadius: 5, requireInteract: false, interactKey: 'interact', oneShot: true } });
  }, ids);
  const whole = async () => JSON.parse(await save(page)) as Record<string, unknown>;
  await expect.poll(async () => JSON.stringify(await whole()), { timeout: E2E_TIMEOUT_INTERACTION_MS }).toContain('dialogueTreeId');
  const stored = withOwnPartsOnly(await whole());
  expect(JSON.stringify(stored)).not.toContain('secret ending');
  const ui = makePlayerUi(stored)!;
  expect(ui.isMissing).toBe(false);
  const start = envelope({ type: 'start', title: 'My game', scene: { ...toPlayerScene(stored), ...ui.keys }, engineRoot: null, scripts: true, missing: false });
  await page.close();

  const files = await mkdtemp(path.join(tmpdir(), 'published-conversation-'));
  await buildPlayer('dev', files);
  const { servePlayer } = await import(pathToFileURL(path.join(WEB_ROOT, 'scripts', 'serve-player.mjs')).href) as {
    servePlayer(options: object): Promise<{ base: string; close(): Promise<void> }>;
  };
  let frameUrl = '';
  const site = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><iframe src="${frameUrl}" style="width:800px;height:500px" allow="fullscreen"></iframe><script>
      addEventListener('message', ({ data, source }) => { if (data?.type === 'ready') source.postMessage(${JSON.stringify(start).replaceAll('<', '\\u003c')}, '*'); });
    </script>`);
  });
  await new Promise<void>((resolve) => { site.listen(0, '127.0.0.1', resolve); });
  const siteOrigin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const host = await servePlayer({ directories: [files, path.join(WEB_ROOT, 'public')], siteOrigins: siteOrigin });
  try {
    frameUrl = `${host.base.replace('://', `://${gameLabel('owner', 'game')}.`)}/dev/index.html`;
    const visitor = await context.newPage();
    await visitor.goto(siteOrigin);
    const frame = visitor.frameLocator('iframe');
    await frame.getByRole('button', { name: 'Click to play' }).click();
    const box = frame.getByRole('dialog', { name: 'Conversation' });
    await expect(box).toContainText('Who goes there?', { timeout: E2E_TIMEOUT_WASM_MS * 2 });
    await expect(box).toBeFocused();
    await visitor.waitForTimeout(400);
    // The line can be complete already.
    await expect(async () => {
      await visitor.keyboard.press('Space');
      await expect(frame.getByRole('group', { name: 'Your name?' })).toBeFocused({ timeout: 500 });
    }).toPass({ timeout: E2E_TIMEOUT_INTERACTION_MS });
    await visitor.waitForTimeout(400);
    await frame.getByRole('button', { name: 'A friend' }).click();
    await expect(box).toContainText('Pass.');
    await frame.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(box).toHaveCount(0);
    await expect(frame.locator('canvas')).toBeFocused();
  } finally {
    await host.close();
    site.closeAllConnections();
    site.close();
    await rm(files, { recursive: true, force: true });
  }
});
