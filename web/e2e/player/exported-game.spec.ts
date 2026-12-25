/**
 * The player inside an exported game, in three browser engines, from a server and from a disk
 * (#10756). The game engine is a stand-in that does what it is told and reports it.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test as base, type Page } from '@playwright/test';
import { bundleExportedPlayer } from '../../scripts/exported-player-loader.cjs';

const SCRIPT = `
  let mine = null;
  let presses = 0;
  function onStart() {
    mine = forge.spawn('cube', { name: 'Made', position: [1, 2, 3] });
    forge.setColor(entityId, 1, 0, 0);
    forge.ui.showText('hello', 'Hello from the script', 10, 10);
  }
  function onUpdate() {
    if (forge.input.justPressed('jump')) {
      presses += 1;
      forge.ui.updateText('hello', 'Jumps: ' + presses);
      forge.destroy(mine);
      forge.game.win();
    }
  }`;

const page = (player: string, source: string) => `<!doctype html>
<html><head><meta charset="utf-8"><style>#game-canvas { width: 640px; height: 360px; }</style></head>
<body><canvas id="game-canvas"></canvas>
<script>${player.replace(/<\/script/gi, '<\\/script')}</script>
<script>
  window.commands = [];
  let emit, playing = false, first = true, tapped = false;
  const mode = (value) => { playing = value === 'play'; first = true; setTimeout(() => emit({ type: 'ENGINE_MODE_CHANGED', payload: { mode: value } })); };
  addEventListener('keydown', (event) => { if (event.code === 'Space') tapped = true; });
  const frame = () => {
    if (playing) {
      const jump = tapped ? { jump: true } : {};
      emit({ type: 'PLAY_TICK_DELTA', payload: {
        changedEntities: first ? { hero: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } } : {},
        changedEntityInfos: first ? { hero: { name: 'Hero', type: 'cube', colliderRadius: 0.5 } } : {},
        removedEntityIds: [], inputState: { pressed: jump, justPressed: jump, justReleased: {}, axes: {} } } });
      first = tapped = false;
    }
    requestAnimationFrame(frame);
  };
  const loadEngine = async () => ({
    set_event_callback: (callback) => { emit = callback; },
    init_engine: () => requestAnimationFrame(frame),
    handle_command: (command, payload) => {
      window.commands.push([command, payload]);
      if (command === 'play' || command === 'stop') mode(command === 'play' ? 'play' : 'edit');
      return { success: true };
    },
  });
  const scene = { formatVersion: 3, metadata: { name: 'Game' }, entities: [{ entityId: 'hero', name: 'Hero', scriptData: { source: ${JSON.stringify(source).replaceAll('<', '\\u003c')}, enabled: true } }] };
  SpawnForgeGame.play({ canvas: document.getElementById('game-canvas'), scene, loadEngine }).catch((error) => { window.failed = String(error); });
</script></body></html>`;

interface World { open: (page: Page, from: 'server' | 'disk', source: string) => Promise<void> }

const test = base.extend<object, { world: World }>({
  world: [async ({}, use) => {
    const { code } = await bundleExportedPlayer({ minify: true });
    const folder = await mkdtemp(path.join(tmpdir(), 'exported-game-'));
    let html = '';
    const server: Server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }).end(html); });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    let count = 0;
    await use({
      open: async (tab, from, source) => {
        html = page(code, source);
        if (from === 'server') {
          await tab.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
          return;
        }
        const file = path.join(folder, `game-${count += 1}.html`);
        await writeFile(file, html);
        await tab.goto(pathToFileURL(file).href);
      },
    });
    server.closeAllConnections();
    server.close();
    await rm(folder, { recursive: true, force: true });
  }, { scope: 'worker', timeout: 120_000 }],
});

const commands = (tab: Page) => tab.evaluate(() => (window as unknown as { commands: [string, Record<string, unknown>][] }).commands);

for (const from of ['server', 'disk'] as const) {
  test(`a game exported as a file runs its scripts as in Play (from a ${from})`, async ({ page: tab, world }) => {
    await world.open(tab, from, SCRIPT);
    await expect(tab.locator('#hud')).toHaveText('Hello from the script');
    const names = async () => (await commands(tab)).map(([command]) => command);
    expect((await names()).slice(0, 2)).toEqual(['load_scene', 'play']);
    // Both were missing in the API that exported games had.
    await expect.poll(names).toEqual(expect.arrayContaining(['spawn_entity', 'update_material']));
    await tab.locator('#game-canvas').click();
    await tab.keyboard.press('Space');
    await expect(tab.locator('#hud')).toHaveText('Jumps: 1');
    await expect.poll(names).toContain('delete_entities');
    await expect(tab.locator('#win')).toHaveText('You Win!');
    await tab.waitForTimeout(400);
    await tab.getByRole('button', { name: 'Play again' }).click();
    await expect(tab.locator('#hud')).toHaveText('Hello from the script');
    await expect(tab.locator('#win')).toHaveText('');
  });

  test(`an endless loop ends the game with a message, and the page goes on (from a ${from})`, async ({ page: tab, world }) => {
    await world.open(tab, from, 'function onUpdate() { while (true) {} }');
    await expect(tab.locator('#notice, #stopped').filter({ visible: true })).toBeVisible({ timeout: 15_000 });
    expect(await tab.evaluate(() => 1 + 1)).toBe(2);
  });

  test(`scripts of an exported game have no network, page or storage (from a ${from})`, async ({ page: tab, world }) => {
    await world.open(tab, from, `function onStart() {
      const all = (0).constructor.constructor('return [typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof importScripts, typeof document, typeof localStorage]')();
      forge.ui.showText('seen', all.join(), 0, 0);
    }`);
    await expect(tab.locator('#hud')).toHaveText(Array(6).fill('undefined').join());
  });
}
