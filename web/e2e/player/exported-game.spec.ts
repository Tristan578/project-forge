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
import { generateGameHTML } from '@/lib/export/gameTemplate';
import type { MobileTouchConfig } from '@/lib/export/touchControls';
import { FORGE_TYPE_DEFINITIONS } from '@/lib/scripting/forgeTypes';
import { parseDeclaredMembers } from '@/lib/scripting/__tests__/declaredMembers';
import { generateZipIndexHtml } from '@/lib/export/zipExporter';
import { bundleExportedPlayer } from '../../scripts/exported-player-loader.cjs';

const SCRIPT = `
  let mine = null;
  let presses = 0;
  function onStart() {
    mine = forge.spawn('cube', { name: 'Made', position: [1, 2, 3] });
    forge.setColor(entityId, 1, 0, 0);
    forge.ui.showText('hello', 'Hello from the script', 10, 10);
    forge.state.set('coins', 7);
  }
  function onUpdate() {
    if (forge.input.justPressed('jump')) {
      presses += 1;
      forge.ui.updateText('hello', 'Jumps: ' + presses);
      forge.destroy(mine);
      forge.game.win();
    }
  }`;

/** What wasm-bindgen would give, without a binary. */
const ENGINE = `
  let emit, playing = false, first = true, tapped = false;
  window.commands = [];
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
  export default async function () { return {}; }
  export function set_event_callback(callback) { emit = callback; }
  export function init_engine() { requestAnimationFrame(frame); }
  export function handle_command(command, payload) {
    window.commands.push([command, payload]);
    if (command === 'play' || command === 'stop') mode(command === 'play' ? 'play' : 'edit');
    return { success: true };
  }`;

const HUD = {
  id: 'hud', name: 'HUD', visible: false, showOnStart: true, zIndex: 0, blockInput: false, sceneIds: null, transition: { type: 'none', durationMs: 0, easing: 'linear' },
  widgets: [{ id: 'coins', type: 'text', name: 'Coins', x: 50, y: 50, width: 40, height: 10, anchor: 'center', visible: true, style: {}, config: { content: 'Coins: {{coins}}' } }],
};
const TALK = { id: 'talk', startNodeId: 'a', variables: {}, nodes: [{ id: 'a', type: 'text', speaker: 'Guard', text: 'Halt!', next: null }] };
const LEVELS = [{ id: 'main', name: 'Main' }, { id: 'cave', name: 'Cave' }];
const CAVE = {
  sceneId: 'cave', metadata: { name: 'Cave </script>' },
  entities: [{ entityId: 'bat', name: 'Bat', scriptData: { enabled: true, source: `function onStart() {
    forge.ui.showText('where', forge.scene.getCurrent() + ' with ' + forge.state.get('coins') + ' coins', 10, 10);
  }
  function onUpdate() { if (forge.input.justPressed('jump')) forge.scene.load('Main'); }` } }],
};
const sceneWith = (source: string) => ({
  formatVersion: 3, metadata: { name: 'Game' }, sceneId: 'main', dialogue: JSON.stringify({ version: 1, trees: { talk: TALK } }), gameUi: JSON.stringify({ screens: [HUD] }),
  entities: [{ entityId: 'hero', name: 'Hero', scriptData: { source, enabled: true } }],
});
const TOUCH: MobileTouchConfig = {
  enabled: true, autoShow: false, preset: 'platformer', autoReduceQuality: false,
  buttons: [{ id: 'jump', action: 'jump', position: { bottom: 20, right: 20 }, size: 60 }],
} as unknown as MobileTouchConfig;

/** One HTML file from a server or a disk, or the files of a ZIP on a server. */
type Way = 'server' | 'disk' | 'zip';
interface World {
  open: (page: Page, from: Way, source: string, change?: (html: string) => string) => Promise<void>;
  /** Another website, and what it was asked for. */
  stranger: { origin: string; asked: string[] };
}

const test = base.extend<object, { world: World }>({
  world: [async ({}, use) => {
    const { code } = await bundleExportedPlayer({ minify: true });
    const folder = await mkdtemp(path.join(tmpdir(), 'exported-game-'));
    let files: Record<string, string> = {};
    const server: Server = createServer((request, response) => {
      const name = (request.url ?? '/').slice(1) || 'index.html';
      if (!Object.hasOwn(files, name)) return void response.writeHead(404).end();
      const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.json') ? 'application/json' : 'text/html';
      response.writeHead(200, { 'content-type': type }).end(files[name]);
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const asked: string[] = [];
    const strangerServer = createServer((request, response) => {
      asked.push(request.url ?? '');
      response.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' }).end('');
    });
    await new Promise<void>((resolve) => { strangerServer.listen(0, '127.0.0.1', resolve); });
    let count = 0;
    const base64 = (text: string) => Buffer.from(text).toString('base64');
    await use({
      stranger: { origin: `http://127.0.0.1:${(strangerServer.address() as AddressInfo).port}`, asked },
      open: async (tab, way, source, change = (same) => same) => {
        const scene = sceneWith(source);
        const look = { title: 'My "game"', bgColor: '#000000', resolution: '1280x720', includeDebug: false } as const;
        const html = change(way === 'zip'
          ? generateZipIndexHtml({ ...look, scenes: LEVELS, loadingScreenHtml: '', loadingScript: '', hasWebGPU: false, hasWebGL2: true })
          : generateGameHTML({
            ...look, scenes: LEVELS, levels: [JSON.stringify(CAVE)], sceneData: JSON.stringify(scene), player: code, mobileTouchConfig: JSON.stringify(TOUCH),
            embeddedWasm: { webgl2: { jsBase64: base64(ENGINE), wasmBase64: '' } },
          }));
        if (way === 'disk') {
          const file = path.join(folder, `game-${count += 1}.html`);
          await writeFile(file, html);
          await tab.goto(pathToFileURL(file).href);
        } else {
          files = { 'index.html': html, 'player.js': code, 'game.json': JSON.stringify(scene), 'levels/1.json': JSON.stringify(CAVE), 'engine-pkg-webgl2/forge_engine.js': ENGINE };
          await tab.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
        }
        // A ZIP loads its scene first, and listens after that.
        await tab.waitForFunction(() => '__forgeSceneData' in window);
        // Click to start.
        await tab.locator('body').click();
      },
    });
    for (const each of [server, strangerServer]) {
      each.closeAllConnections();
      each.close();
    }
    await rm(folder, { recursive: true, force: true });
  }, { scope: 'worker', timeout: 120_000 }],
});

const commands = (tab: Page) => tab.evaluate(() => (window as unknown as { commands: [string, Record<string, unknown>][] }).commands);

test('an exported game has every function of the script API, and says why some cannot work', async ({ page: tab, world }) => {
  const declared = [...parseDeclaredMembers(FORGE_TYPE_DEFINITIONS)].filter(([, kind]) => kind === 'function').map(([name]) => name);
  expect(declared.length).toBeGreaterThan(100);
  const console: string[] = [];
  tab.on('console', (message) => console.push(message.text()));
  await world.open(tab, 'server', `function onStart() {
    const names = ${JSON.stringify(declared)};
    const find = (name) => name.split('.').slice(1).reduce((place, key) => place?.[key], forge);
    forge.log('missing: ' + JSON.stringify(names.filter((name) => typeof find(name) !== 'function')));
    const asked = { 'ai.generateTexture': ['x'], 'asset.loadImage': ['x'], 'leaderboard.submit': ['x', 'y', 1], 'audio.detectLoopPoints': ['x'] };
    for (const [name, args] of Object.entries(asked)) find('forge.' + name)(...args).then(() => forge.log(name + ' worked'), (error) => forge.log('refused: ' + error.message));
  }`);
  await expect.poll(() => console.find((line) => line.includes('missing: '))).toContain('missing: []');
  await expect.poll(() => console.filter((line) => line.includes('refused: ')).map((line) => /refused: (?:\[req_\d+\] )?(.*)$/.exec(line)![1]).sort()).toEqual([
    'Sound is not available in an exported game yet.',
    'forge.ai is not available in an exported game.',
    'forge.asset is not available in an exported game.',
    'forge.leaderboard is not available in an exported game yet.',
  ]);
});

test('a script starts a conversation in an exported game', async ({ page: tab, world }) => {
  await world.open(tab, 'server', 'function onStart() { forge.dialogue.start("talk"); }');
  await expect(tab.getByRole('dialog', { name: 'Conversation' })).toContainText('Halt!');
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true });
  test('touch controls reach the scripts of an exported game', async ({ page: tab, world }) => {
  await world.open(tab, 'server', SCRIPT);
  await expect(tab.locator('#hud')).toHaveText('Hello from the script');
  await tab.evaluate(() => {
    const { pressed, justPressed } = (window as unknown as { __forgeTouchInput: Record<string, Record<string, boolean>> }).__forgeTouchInput;
    pressed.jump = justPressed.jump = true;
  });
  await expect(tab.locator('#hud')).toHaveText('Jumps: 1');
  });
});

for (const from of ['server', 'disk', 'zip'] as const) {
  test(`a game exported as a file runs its scripts as in Play (from a ${from})`, async ({ page: tab, world }) => {
    await world.open(tab, from, SCRIPT);
    await expect(tab.locator('#hud')).toHaveText('Hello from the script');
    await expect(tab.locator('#ui')).toContainText('Coins: 7');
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

  test(`a script opens another scene, which goes on with the state, and the first again (from a ${from})`, async ({ page: tab, world }) => {
    await world.open(tab, from, `function onStart() { forge.ui.showText('hello', 'Start', 10, 10); }
      function onUpdate() { if (forge.input.justPressed('jump')) { forge.state.set('coins', 7); forge.scene.load('Cave', { type: 'wipe', duration: 300 }); } }`);
    await expect(tab.locator('#hud')).toHaveText('Start');
    await tab.locator('#game-canvas').click();
    await tab.keyboard.press('Space');
    await expect(tab.locator('#hud')).toHaveText('Cave with 7 coins');
    await expect(tab.locator('#cover')).toBeHidden();
    const plays = async () => (await commands(tab)).filter(([command]) => command === 'play').map(([, payload]) => payload);
    expect(JSON.parse((await plays())[1].level as string)).toEqual(CAVE);
    await tab.keyboard.press('Space');
    await expect(tab.locator('#hud')).toHaveText('Start');
    expect((await plays())[2]).toEqual({});
  });

  test(`an endless loop ends the game with a message, and the page goes on (from a ${from})`, async ({ page: tab, world }) => {
    await world.open(tab, from, 'function onUpdate() { while (true) {} }');
    await expect(tab.locator('#notice, #stopped').filter({ visible: true })).toBeVisible({ timeout: 15_000 });
    expect(await tab.evaluate(() => 1 + 1)).toBe(2);
  });

  test(`menus, HUD and messages lie over the game in a window that is wider (from a ${from})`, async ({ page: tab, world }) => {
    await tab.setViewportSize({ width: 1920, height: 1000 });
    await world.open(tab, from, SCRIPT);
    await expect(tab.locator('#hud')).toHaveText('Hello from the script');
    const game = await tab.locator('#game-canvas').boundingBox();
    expect(game).toMatchObject({ width: 1280, height: 720 });
    for (const part of ['#ui', '#hud']) expect(await tab.locator(part).boundingBox(), part).toEqual(game);
  });

  test(`a script that gets around the worker still reaches no other website (from a ${from})`, async ({ page: tab, world, browserName }) => {
    const { origin, asked } = world.stranger;
    const attempt = (mark: string) => `function onStart() {
      const all = (0).constructor.constructor('return globalThis')();
      const tried = [
        (0).constructor.constructor('return import("${origin}/import-${mark}")'),
        () => new all.FontFace('x', 'url(${origin}/font-${mark})').load(),
      ].map((attempt) => { try { return attempt(); } catch (error) { return null; } });
      Promise.allSettled(tried).then(() => forge.ui.showText('done', 'Tried', 0, 0));
    }`;
    await world.open(tab, from, attempt('kept'));
    await expect(tab.locator('#hud')).toHaveText('Tried');
    expect(asked.filter((url) => url.endsWith('-kept'))).toEqual([]);
    // Without the policy of the page it does, so the attempts are real ones.
    if (browserName !== 'chromium') return;
    await world.open(tab, from, attempt('free'), (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''));
    await expect.poll(() => asked.filter((url) => url.endsWith('-free')).sort()).toEqual(['/font-free', '/import-free']);
  });

  test(`scripts of an exported game have no network, page or storage (from a ${from})`, async ({ page: tab, world }) => {
    await world.open(tab, from, `function onStart() {
      const all = (0).constructor.constructor('return [typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof importScripts, typeof document, typeof localStorage]')();
      forge.ui.showText('seen', all.join(), 0, 0);
    }`);
    await expect(tab.locator('#hud')).toHaveText(Array(6).fill('undefined').join());
  });
}

test('a scene that cannot be downloaded leaves the game as it was, and can be asked for again', async ({ page: tab, world }) => {
  let isOffline = true;
  await tab.route('**/levels/1.json', (route) => (isOffline ? route.abort() : route.continue()));
  await world.open(tab, 'zip', `let presses = 0;
    function onUpdate() { if (forge.input.justPressed('jump')) { presses += 1; forge.ui.showText('n', 'Pressed ' + presses, 10, 10); forge.scene.load('Cave'); } }`);
  await expect.poll(async () => (await commands(tab)).map(([command]) => command)).toContain('play');
  await tab.locator('#game-canvas').click();
  await tab.keyboard.press('Space');
  await expect(tab.locator('#notice-text')).toHaveText('The scene "Cave" could not be loaded.');
  await expect(tab.locator('#hud')).toHaveText('Pressed 1');
  isOffline = false;
  await tab.keyboard.press('Space');
  await expect(tab.locator('#hud')).toHaveText('Cave with undefined coins');
});
