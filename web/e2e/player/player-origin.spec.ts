/**
 * The published-game player on its own origin: what it can do, and what it cannot reach
 * (specs/2026-12-22-published-game-runtime.md, sections 5.3 and 6).
 *
 * Real: the page's `PlayerFrame` under the policy of `/play`, the player's bundle, the
 * script worker's bundle, and the host's handler with its headers. Two sites on this
 * machine: the page on `127.0.0.1`, and each game on a name of its own under `localhost`.
 * Substituted: the rest of the page, the engine, and Cloudflare.
 *
 * Every test that says "nothing got out" has a control in which the same thing does.
 */
import { expect, test as base, type Frame, type Page } from '@playwright/test';
import * as esbuild from 'esbuild';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gameLabel } from '../../src/lib/play/gamePlayer';
import { buildCspRouteRules, cspSourceToRegExp } from '../../src/lib/security/csp';

const WEB_ROOT = path.resolve(__dirname, '..', '..');
const requireCjs = createRequire(__filename);
const { buildPlayer } = requireCjs(path.join(WEB_ROOT, 'scripts', 'build-player.cjs')) as {
  buildPlayer(build: string, output: string, options?: { workerPlugins: esbuild.Plugin[] }): Promise<{ directory: string }>;
};
const { bundleScriptWorker } = requireCjs(path.join(WEB_ROOT, 'scripts', 'sandbox-worker-loader.cjs')) as {
  bundleScriptWorker(options: { plugins: esbuild.Plugin[] }): Promise<{ code: string }>;
};

interface World {
  site: string;
  /** The player's base. Games run on names under it. */
  player: string;
  /** Another website. It answers every request, and writes down each one it gets. */
  stranger: { origin: string; received: string[] };
}

const originOf = (player: string, game: string) => player.replace('://', `://${gameLabel('owner', game)}.`);

/** The policy that the site's own rules give a page: the last one that matches. */
const policyFor = (pathname: string, player: string | null) =>
  buildCspRouteRules({ devUnsafeEval: false, ...(player ? { playerSource: player.replace('://', '://*.') } : {}) })
    .findLast(({ source }) => cspSourceToRegExp(source).test(pathname))!.headers[0].value;

const SCENE = {
  formatVersion: 3, metadata: { name: 'Game' }, entities: [],
  inputBindings: { actions: { jump: { name: 'jump', actionType: { type: 'Digital' }, sources: [{ type: 'Key', value: 'Space' }] } }, preset: null },
};

/**
 * Accepts and records every command, and sends what the engine sends in Play: a frame for
 * each of the browser's, with everything in the first one and the action \`jump\` for Space.
 * Like the engine (core/input.rs), it counts a press that ended before the next frame.
 */
const ENGINE = `
let emit = () => {}; let playing = false; let first = true; let pressed = false; let tapped = false;
export default async function (wasm) { window.wasmBytes = (await wasm.arrayBuffer()).byteLength; }
export function init_engine(id) {
  window.canvasId = id;
  addEventListener('keydown', (event) => { if (event.code === 'Space' && !event.repeat) pressed = tapped = true; });
  addEventListener('keyup', (event) => { if (event.code === 'Space') pressed = false; });
  const frame = () => {
    if (playing) {
      const jump = { jump: true };
      emit({ type: 'PLAY_TICK_DELTA', payload: {
        changedEntities: first ? { hero: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } } : {},
        changedEntityInfos: first ? { hero: { name: 'Hero', type: 'cube', colliderRadius: 0.5 } } : {},
        removedEntityIds: [],
        inputState: { pressed: pressed || tapped ? jump : {}, justPressed: tapped ? jump : {}, justReleased: {}, axes: {} },
      } });
      first = false;
    }
    tapped = false;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
export function set_event_callback(callback) { emit = callback; }
export function handle_command(command, payload) {
  (window.commands ??= []).push([command, payload]);
  if (command === 'play' || command === 'stop') requestAnimationFrame(() => {
    playing = command === 'play'; first = true;
    emit({ type: 'ENGINE_MODE_CHANGED', payload: { mode: playing ? 'play' : 'edit' } });
  });
  return { success: true };
}
`;

/** Turns off the list of names that the worker removes, so that only the policy is left to stop a script. */
const withoutRevocation: esbuild.Plugin = {
  name: 'without-revocation',
  setup(build) {
    build.onLoad({ filter: /[\\/]revokeNetworkGlobals\.ts$/ }, () => ({
      loader: 'ts',
      contents: 'export function revokeNetworkGlobals(): void {}\nexport function revokeNetworkGlobalsIfWorker(): boolean { return false; }\n',
    }));
  },
};

const WASM_BYTES = 300_000;

const listen = async (server: Server, host: string) => {
  await new Promise<void>((resolve) => { server.listen(0, host, resolve); });
  return (server.address() as AddressInfo).port;
};

const test = base.extend<object, { world: World }>({
  world: [async ({}, use) => {
    const files = await mkdtemp(path.join(tmpdir(), 'player-origin-'));
    await buildPlayer('dev', files);
    // The whole player, with that second layer taken away.
    await buildPlayer('open', files, { workerPlugins: [withoutRevocation] });
    // The player again. `alter` below takes the policy of its worker away, gives it one
    // that is too weak, or holds the worker back.
    for (const build of ['control-player', 'weak-player', 'slow-player']) await buildPlayer(build, files);
    const { code } = await bundleScriptWorker({ plugins: [withoutRevocation] });
    for (const build of ['unrevoked', 'control']) {
      await mkdir(path.join(files, build));
      await writeFile(path.join(files, build, 'script-worker.js'), code);
    }
    for (const backend of ['webgpu', 'webgl2']) {
      await mkdir(path.join(files, `engine-pkg-${backend}`));
      await writeFile(path.join(files, `engine-pkg-${backend}`, 'forge_engine.js'), ENGINE);
      await writeFile(path.join(files, `engine-pkg-${backend}`, 'forge_engine_bg.wasm'), Buffer.alloc(WASM_BYTES));
      await writeFile(path.join(files, `engine-pkg-${backend}`, 'wasm-manifest.json'), JSON.stringify({ wasmBytes: WASM_BYTES }));
    }

    const received: string[] = [];
    const strangerServer = createServer((request, response) => {
      received.push(`${request.method} ${request.url}`);
      const script = request.url?.endsWith('.js');
      response.writeHead(200, { 'content-type': script ? 'text/javascript' : 'text/html', 'access-control-allow-origin': '*' });
      response.end(script ? '' : '<!doctype html><title>Another website</title>');
    });
    strangerServer.on('upgrade', (request, socket) => {
      received.push(`UPGRADE ${request.url}`);
      socket.destroy();
    });
    const stranger = { origin: `http://127.0.0.1:${await listen(strangerServer, '127.0.0.1')}`, received };

    // The site. `/play` shows the games of `?games=`. Any other page shows nothing until
    // `enterPlay` goes to `/play` as the router does, without loading a document.
    const bundle = await esbuild.build({
      stdin: {
        contents: `
          import { createElement } from 'react';
          import { createRoot } from 'react-dom/client';
          import { PlayerFrame } from './src/components/play/PlayerFrame';
          window.messages = [];
          const show = () => {
            const search = new URLSearchParams(location.search);
            const frames = JSON.parse(search.get('frames'));
            const source = search.get('script');
            const scene = source === null ? ${JSON.stringify(SCENE)}
              : { ...${JSON.stringify(SCENE)}, entities: [{ entityId: 'hero', name: 'Hero', ...(source && { scriptData: { source, enabled: true } }) }],
                ...(search.has('ui') && { gameUi: search.get('ui') }) };
            createRoot(document.getElementById('root')).render(frames.map((origin, key) => createElement(PlayerFrame, {
              key, player: { origin, url: origin + '/' + (search.get('build') ?? 'dev') + '/index.html', engineRoot: null }, title: 'My game', scene,
              scripts: search.get('scripts') !== 'off', missing: false,
              onMessage: (message) => window.messages.push(message), onFailed: (failed) => window.messages.push({ failed }),
            })));
          };
          window.enterPlay = (search) => { history.pushState(null, '', '/play/u/g' + search); show(); };
          if (location.pathname.startsWith('/play/')) show();`,
        resolveDir: WEB_ROOT,
        loader: 'tsx',
      },
      absWorkingDir: WEB_ROOT, bundle: true, format: 'iife', platform: 'browser', target: 'es2022', jsx: 'automatic', write: false,
      define: {
        'process.env.NODE_ENV': '"production"',
        'process.env.NEXT_PUBLIC_ENGINE_CDN_URL': '""',
        'process.env.NEXT_PUBLIC_ENGINE_VERSION': '""',
      },
    });
    const siteServer = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/page.js') {
        response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].text);
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        received.push(`${request.method} site${url.pathname}`);
        response.writeHead(200, { 'access-control-allow-origin': '*' }).end('{}');
        return;
      }
      response.writeHead(200, {
        'content-type': 'text/html',
        'set-cookie': 'readable=yes; Path=/',
        'content-security-policy': policyFor(url.pathname, base),
      }).end('<!doctype html><style>iframe{width:600px;height:400px}</style><div id="root"></div><script src="/page.js"></script>');
    });
    let base: string | null = null;
    const site = `http://127.0.0.1:${await listen(siteServer, '127.0.0.1')}`;

    const { servePlayer } = await import(pathToFileURL(path.join(WEB_ROOT, 'scripts', 'serve-player.mjs')).href) as {
      servePlayer(options: object): Promise<{ base: string; close(): Promise<void> }>;
    };
    const player = await servePlayer({
      directories: [files],
      siteOrigins: site,
      alter: async (pathname: string, headers: Headers) => {
        if (/^\/control(-player)?\/script-worker\.js$/.test(pathname)) headers.delete('content-security-policy');
        // It refuses the `data:` address that the worker tries, and no website.
        if (pathname === '/weak-player/script-worker.js') headers.set('content-security-policy', "default-src * 'unsafe-eval'");
        // Longer than a script has to answer.
        if (pathname === '/slow-player/script-worker.js') await new Promise((resolve) => { setTimeout(resolve, 7000); });
      },
    });

    base = player.base;

    await use({ site, player: base, stranger });

    await player.close();
    for (const server of [siteServer, strangerServer]) {
      server.closeAllConnections();
      server.close();
    }
    await rm(files, { recursive: true, force: true });
    // Builds the player several times, which on a busy machine takes longer than one test may.
  }, { scope: 'worker', timeout: 180_000 }],
});

test.beforeEach(({ world }) => { world.stranger.received.length = 0; });

interface Heard { type?: string; state?: string; failed?: string }
const messages = (page: Page) => page.evaluate(() => (window as unknown as { messages: Heard[] }).messages);
const states = async (page: Page) => (await messages(page)).filter(({ type }) => type === 'status').map(({ state }) => state);
const framesOf = (origins: string[]) => `?frames=${encodeURIComponent(JSON.stringify(origins))}`;

/** The frames of `games` on the page, once each has its game. */
async function framed(page: Page, { player }: World, games: string[]): Promise<Frame[]> {
  await expect.poll(() => states(page)).toEqual(games.map(() => 'waiting'));
  // In the order of the page: two games can have one origin.
  const handles = await page.locator('iframe').elementHandles();
  const frames = await Promise.all(handles.map(async (handle) => (await handle.contentFrame())!));
  expect(frames.map((frame) => new URL(frame.url()).origin)).toEqual(games.map((game) => originOf(player, game)));
  return frames;
}

/** Open `/play` with these games. */
async function openAll(page: Page, world: World, games: string[]): Promise<Frame[]> {
  await page.goto(`${world.site}/play/u/g${framesOf(games.map((game) => originOf(world.player, game)))}`);
  return framed(page, world, games);
}
const open = async (page: Page, world: World): Promise<Frame> => (await openAll(page, world, ['one']))[0];

test('plays the game in a frame on the other origin, after a click in the frame', async ({ page, world }) => {
  const problems: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(String(error)));
  const frame = await open(page, world);
  expect(await frame.evaluate(() => 'commands' in window)).toBe(false);
  await frame.getByRole('button', { name: 'Click to play' }).click();
  await expect.poll(() => states(page)).toEqual(['waiting', 'loading', 'playing']);

  expect(await frame.evaluate(() => location.origin)).toBe(originOf(world.player, 'one'));
  await expect(frame.getByRole('application', { name: 'My game, game' })).toBeVisible();
  await expect(frame.getByRole('status').filter({ hasText: 'The game has started.' })).toHaveCount(1);
  expect(await frame.evaluate(() => (window as unknown as { commands: unknown }).commands))
    .toEqual([['load_scene', { json: JSON.stringify(SCENE) }], ['play', {}]]);
  await expect(frame.locator('canvas')).toBeFocused();
  expect(problems).toEqual([]);
});

// After sign-in, or from a link, the router goes to /play without loading a document, so the
// policy of the page before stays in force.
for (const from of ['/', '/community/x', '/sign-in', '/editor/x', '/api-docs']) {
  test(`plays when /play is entered from ${from} without a new document`, async ({ page, world }) => {
    await page.goto(`${world.site}${from}`);
    await page.evaluate((search) => (window as unknown as { enterPlay(s: string): void }).enterPlay(search), framesOf([originOf(world.player, 'one')]));
    const [frame] = await framed(page, world, ['one']);
    await frame.getByRole('button', { name: 'Click to play' }).click();
    await expect.poll(() => states(page)).toEqual(['waiting', 'loading', 'playing']);
  });
}

test('has no cookie of ours, and cannot call our API', async ({ page, world }) => {
  const frame = await open(page, world);
  const callApi = (url: string) => fetch(url, { mode: 'no-cors', credentials: 'include' }).then(() => 'sent', () => 'refused');

  // The control: our page has the cookie, and its request arrives.
  expect(await page.evaluate(() => document.cookie)).toBe('readable=yes');
  expect(await page.evaluate(callApi, `${world.site}/api/tokens`)).toBe('sent');
  expect(world.stranger.received).toEqual(['GET site/api/tokens']);

  expect(await frame.evaluate(() => document.cookie)).toBe('');
  expect(await frame.evaluate(callApi, `${world.site}/api/tokens`)).toBe('refused');
  expect(world.stranger.received).toEqual(['GET site/api/tokens']);
  // Nor the page itself.
  expect(await frame.evaluate(() => {
    try {
      return window.parent.document.title;
    } catch (error) {
      return (error as Error).name;
    }
  })).toBe('SecurityError');
});

test('neither side listens to a third', async ({ page, world }) => {
  const frame = await open(page, world);
  const before = await messages(page);
  // A third window that has a handle on both. It even has our page's origin, so only the
  // check of the window can refuse it. The checks of the origin are in the unit tests,
  // because the page's policy lets no other origin into a frame here.
  await page.evaluate(() => {
    const third = document.createElement('iframe');
    third.srcdoc = '<!doctype html>';
    third.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    document.body.append(third);
  });
  const third = await expect.poll(() => page.frames().length).toBe(3).then(() => page.frames().at(-1)!);
  await third.evaluate(() => {
    const channel = 'spawnforge-player';
    window.parent.postMessage({ channel, type: 'failed', reason: 'scene' }, '*');
    window.parent.frames[0].postMessage({ channel, type: 'stop' }, '*');
  });
  // Unknown types from the right windows.
  await page.evaluate((player) => window.frames[0].postMessage({ channel: 'spawnforge-player', type: 'navigate' }, player), originOf(world.player, 'one'));
  await frame.evaluate(() => window.parent.postMessage({ channel: 'spawnforge-player', type: 'navigate' }, '*'));
  await page.waitForTimeout(300);
  expect(await messages(page)).toEqual(before);

  // The control: the same `stop` from the page is obeyed.
  await page.evaluate((player) => window.frames[0].postMessage({ channel: 'spawnforge-player', type: 'stop' }, player), originOf(world.player, 'one'));
  await expect.poll(() => states(page)).toEqual(['waiting', 'ended']);
});

test('no other website can frame it', async ({ page, world }) => {
  const frameIt = async () => {
    await page.evaluate((url) => {
      const heard: unknown[] = [];
      (window as unknown as { heard: unknown[] }).heard = heard;
      window.addEventListener('message', ({ data }) => heard.push(data));
      const frame = document.createElement('iframe');
      frame.src = url;
      document.body.append(frame);
    }, `${originOf(world.player, 'one')}/dev/index.html`);
    await page.waitForTimeout(1500);
    return page.evaluate(() => (window as unknown as { heard: { type?: string }[] }).heard.map(({ type }) => type));
  };
  await page.goto(`${world.stranger.origin}/`);
  expect(await frameIt()).toEqual([]);
  // The control: a page of ours that shows no player hears it, with the same code.
  await page.goto(`${world.site}/community/x`);
  expect(await frameIt()).toEqual(['ready']);
});

test('a player that cannot be reached is reported', async ({ page, world }) => {
  await page.clock.install();
  // A name under `localhost` with a port that was free a moment ago.
  const probe = createServer();
  const port = await listen(probe, '127.0.0.1');
  await new Promise((resolve) => { probe.close(resolve); });
  await page.goto(`${world.site}/play/u/g${framesOf([originOf(`http://localhost:${port}`, 'one')])}`);
  await expect(page.getByRole('status')).toHaveText('Loading game...');
  await page.clock.fastForward(21_000);
  await expect.poll(() => messages(page)).toEqual([{ failed: 'unreachable' }]);
});

/** Uses every way out of a worker that a script has, after it escapes the hiding of names. */
const escape = (target: string) => `
function onStart() {
  var F = (0).constructor.constructor;
  var T = ${JSON.stringify(target)};
  forge.log('fetch is a ' + typeof F('return fetch')());
  function events(open) { return function () { return new Promise(open); }; }
  var ways = {
    fetch: function () { return F('return fetch')()(T + '/fetch', { mode: 'no-cors', method: 'POST', body: 'secret' }); },
    beacon: function () { return F('return fetch')()(T + '/keepalive', { mode: 'no-cors', keepalive: true }); },
    module: function () { return F('u', 'return import(u)')(T + '/module.js'); },
    importScripts: function () { return F('return importScripts')()(T + '/classic.js'); },
    xhr: events(function (yes, no) { var X = F('return XMLHttpRequest')(); var x = new X(); x.open('GET', T + '/xhr'); x.onload = yes; x.onerror = no; x.send(); }),
    socket: events(function (yes, no) { var W = F('return WebSocket')(); var s = new W(T.replace('http', 'ws') + '/socket'); s.onopen = yes; s.onerror = no; }),
    events: events(function (yes, no) { var E = F('return EventSource')(); var s = new E(T + '/events'); s.onopen = yes; s.onerror = function () { s.close(); no(); }; }),
    nested: events(function (yes, no) {
      var W = F('return Worker')(); var B = F('return Blob')(); var U = F('return URL')();
      var w = new W(U.createObjectURL(new B(['fetch(' + JSON.stringify(T + '/nested') + ',{mode:"no-cors"}).then(function(){postMessage(1)},function(){postMessage(0)})'])));
      w.onmessage = function (e) { e.data ? yes() : no(); }; w.onerror = no;
    }),
  };
  var names = Object.keys(ways);
  Promise.all(names.map(function (name) {
    return new Promise(function (yes, no) { setTimeout(no, 5000); try { Promise.resolve(ways[name]()).then(yes, no); } catch (e) { no(e); } })
      .then(function () { return name + ' yes'; }, function () { return name + ' no'; });
  })).then(function (results) { forge.log('done ' + results.join(', ')); });
}`;

/** Start the worker of `build` in the player's frame, and return what its script logs. */
const runScript = (frame: Frame, build: string, source: string) => frame.evaluate(({ url, script }) =>
  new Promise<string[]>((resolve) => {
    const logs: string[] = [];
    const worker = new Worker(url);
    const finish = () => { worker.terminate(); resolve(logs); };
    worker.onerror = (event) => { logs.push(`worker error: ${event.message}`); finish(); };
    worker.onmessage = ({ data }) => {
      if (data.type !== 'log' && data.type !== 'error') return;
      logs.push(String(data.message));
      if (String(data.message).startsWith('done')) finish();
    };
    worker.postMessage({
      type: 'init', scripts: [{ entityId: 'a', enabled: true, source: script }], entities: {}, entityInfos: {},
      inputState: { pressed: {}, justPressed: {}, justReleased: {}, axes: {} },
    });
    setTimeout(finish, 15_000);
  }), { url: `/${build}/script-worker.js`, script: source });

test('a script that escapes cannot send anything, because of the worker\'s own policy', async ({ page, world }) => {
  const frame = await open(page, world);

  // The control: the same worker and script, served without the policy. The test can see a leak.
  const leaked = await runScript(frame, 'control', escape(world.stranger.origin));
  expect(leaked[0]).toBe('fetch is a function');
  expect(leaked.at(-1)).toMatch(/^done /);
  expect([...new Set(world.stranger.received)].sort()).toEqual([
    'GET /classic.js', 'GET /events', 'GET /keepalive', 'GET /module.js', 'GET /nested', 'GET /xhr', 'POST /fetch', 'UPGRADE /socket',
  ]);

  world.stranger.received.length = 0;
  const locked = await runScript(frame, 'unrevoked', escape(world.stranger.origin));
  // It ran, it escaped, and it tried everything.
  expect(locked[0]).toBe('fetch is a function');
  expect(locked.at(-1)).toMatch(/^done (\w+ no(, )?){8}$/);
  await page.waitForTimeout(500);
  expect(world.stranger.received).toEqual([]);
});

test('a script that never ends does not stop the frame, which can end it', async ({ page, world }) => {
  const frame = await open(page, world);
  const answered = await frame.evaluate(() => new Promise<boolean>((resolve) => {
    const worker = new Worker('/dev/script-worker.js');
    worker.postMessage({
      type: 'init', scripts: [{ entityId: 'a', enabled: true, source: 'function onStart() { (0).constructor.constructor("for(;;);")(); }' }],
      entities: {}, entityInfos: {}, inputState: { pressed: {}, justPressed: {}, justReleased: {}, axes: {} },
    });
    setTimeout(() => { worker.terminate(); resolve(true); }, 1000);
  }));
  expect(answered).toBe(true);
  await expect(frame.getByRole('button', { name: 'Click to play' })).toBeEnabled();
});

/** What an escaped script of one game can leave behind, and what one of another game finds. */
const LEAVE = `
function onStart() {
  var F = (0).constructor.constructor;
  var ways = {
    indexedDB: function () { return new Promise(function (yes, no) {
      var open = F('return indexedDB')().open('left', 1);
      open.onupgradeneeded = function () { open.result.createObjectStore('s').put('secret', 'k'); };
      open.onsuccess = function () { open.result.close(); yes(); }; open.onerror = no;
    }); },
    caches: function () { return F('return caches')().open('left').then(function (cache) {
      var R = F('return Response')(); return cache.put('/left', new R('secret'));
    }); },
    files: function () { return F('return navigator')().storage.getDirectory().then(function (root) {
      return root.getFileHandle('left', { create: true });
    }); },
  };
  var names = Object.keys(ways);
  Promise.all(names.map(function (name) {
    return new Promise(function (yes, no) { Promise.resolve(ways[name]()).then(yes, no); }).then(function () { return name; }, function () { return ''; });
  })).then(function (left) { forge.log('done ' + left.filter(Boolean).join(' ')); });
}`;
const FIND = `
function onStart() {
  var F = (0).constructor.constructor;
  var ways = {
    indexedDB: function () { return F('return indexedDB')().databases().then(function (all) { return all.some(function (one) { return one.name === 'left'; }); }); },
    caches: function () { return F('return caches')().has('left'); },
    files: function () { return F('return navigator')().storage.getDirectory().then(function (root) { return root.getFileHandle('left'); }); },
  };
  var names = Object.keys(ways);
  Promise.all(names.map(function (name) {
    return ways[name]().then(function (found) { return found ? name : ''; }, function () { return ''; });
  })).then(function (found) { forge.log('done ' + found.filter(Boolean).join(' ')); });
}`;

test('a game does not find what another game stored', async ({ page, world, browserName }) => {
  const [one, two, sameAsOne] = await openAll(page, world, ['one', 'two', 'one']);
  const left = (await runScript(one, 'unrevoked', LEAVE)).at(-1);
  // Playwright's WebKit has no private file system on Windows.
  expect(left).toMatch(browserName === 'webkit' ? /^done indexedDB caches( files)?$/ : /^done indexedDB caches files$/);
  // The control: on one shared origin, the next game finds all of it.
  expect((await runScript(sameAsOne, 'unrevoked', FIND)).at(-1)).toBe(left);
  expect((await runScript(two, 'unrevoked', FIND)).at(-1)).toBe('done ');
});

test('a game cannot talk to another open game', async ({ page, world }) => {
  const [one, two, sameAsOne] = await openAll(page, world, ['one', 'two', 'one']);
  const LISTEN = `
    function onStart() {
      var B = (0).constructor.constructor('return BroadcastChannel')();
      var heard = 'nothing';
      new B('games').onmessage = function (event) { heard = event.data; };
      forge.log('listening');
      (0).constructor.constructor('return setTimeout')()(function () { forge.log('done ' + heard); }, 3000);
    }`;
  const SAY = `
    function onStart() {
      var F = (0).constructor.constructor; var B = F('return BroadcastChannel')(); var channel = new B('games');
      var left = 25; var again = F('return setInterval')()(function () { channel.postMessage('hello'); if (--left === 0) { F('return clearInterval')()(again); forge.log('done'); } }, 100);
    }`;
  const [other, same] = await Promise.all([
    runScript(two, 'unrevoked', LISTEN), runScript(sameAsOne, 'unrevoked', LISTEN), runScript(one, 'unrevoked', SAY),
  ]);
  // The control: on one shared origin it is heard.
  expect(same.at(-1)).toBe('done hello');
  expect(other.at(-1)).toBe('done nothing');
});

// ---- A published game with a script, from the click to what the visitor sees

/** Open `/play` with one game whose object has `script`, and click to play. */
async function openScript(page: Page, world: World, script: string, more = ''): Promise<Frame> {
  await page.goto(`${world.site}/play/u/g${framesOf([originOf(world.player, 'one')])}&script=${encodeURIComponent(script)}${more}`);
  const [frame] = await framed(page, world, ['one']);
  await frame.getByRole('button', { name: 'Click to play' }).click();
  return frame;
}
async function playScript(page: Page, world: World, script: string, more = '', timeout = 5000): Promise<Frame> {
  const frame = await openScript(page, world, script, more);
  await expect.poll(() => states(page), { timeout }).toEqual(['waiting', 'loading', 'playing']);
  return frame;
}
const commandsOf = (frame: Frame, name: string) => frame.evaluate((wanted) =>
  (window as unknown as { commands: [string, unknown][] }).commands.filter(([command]) => command === wanted).map(([, payload]) => payload), name);

const JUMPER = `
var jumps = 0;
function onStart() { forge.ui.showText('score', 'Jumps: 0', 5, 5); }
function onUpdate() {
  if (!forge.input.justPressed('jump')) return;
  jumps += 1;
  forge.setPosition(entityId, 0, jumps, 0);
  forge.ui.showText('score', 'Jumps: ' + jumps, 5, 5);
  if (jumps === 2) forge.game.win();
}`;

test('a download that breaks off starts again by itself (#10712)', async ({ page, world }) => {
  let requests = 0;
  await page.route('**/forge_engine_bg.wasm', (route) => {
    requests += 1;
    return requests === 1 ? route.abort('connectionreset') : route.continue();
  });
  const frame = await open(page, world);
  await frame.getByRole('button', { name: 'Click to play' }).click();
  await expect(frame.locator('#download')).toBeVisible();
  await expect.poll(() => states(page)).toEqual(['waiting', 'loading', 'playing']);
  expect(requests).toBe(2);
  expect(await frame.evaluate(() => (window as unknown as { wasmBytes: number }).wasmBytes)).toBe(WASM_BYTES);
  await expect(frame.locator('#busy')).toBeHidden();
});

test('a visitor plays a game with a script: input, movement, HUD and the win message', async ({ page, world }) => {
  const frame = await playScript(page, world, JUMPER);
  await expect(frame.locator('#hud')).toHaveText('Jumps: 0');
  await frame.locator('canvas').press('Space', { delay: 100 });
  await expect(frame.locator('#hud')).toHaveText('Jumps: 1');
  await expect.poll(() => commandsOf(frame, 'update_transform')).toEqual([expect.objectContaining({ entityId: 'hero', position: [0, 1, 0] })]);
  await expect(frame.locator('#win')).toBeEmpty();
  // A tap that ends before the next frame, as on a slow phone.
  await frame.locator('canvas').evaluate((canvas) => {
    for (const type of ['keydown', 'keyup']) canvas.dispatchEvent(new KeyboardEvent(type, { code: 'Space', bubbles: true }));
  });
  await expect(frame.locator('#win')).toHaveText('You Win!');
  // This browser has a mouse and a keyboard.
  await expect(frame.locator('#touch')).toBeHidden();
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true });
  test('a visitor plays with the controls on the screen (#10632)', async ({ page, world }) => {
    const frame = await playScript(page, world, JUMPER);
    await expect(frame.locator('#hud')).toHaveText('Jumps: 0');
    // Not every browser of a test says that its pointer is a finger, so the first touch does.
    await frame.locator('canvas').tap();
    const jump = frame.locator('#touch').getByText('Jump');
    await expect(jump).toBeInViewport({ ratio: 1 });
    await jump.tap();
    await expect(frame.locator('#hud')).toHaveText('Jumps: 1');
    await jump.tap();
    await expect(frame.locator('#win')).toHaveText('You Win!');
    await expect(frame.locator('canvas')).toBeFocused();
  });

  test('the controls leave the HUD free (#10632)', async ({ page, world }) => {
    const frame = await playScript(page, world, "function onUpdate() { forge.input.isPressed('jump'); forge.ui.showText('low', 'Lives: 3', 80, 90); }");
    await frame.locator('canvas').tap();
    const gap = () => frame.evaluate(() => document.querySelector('#hud > div')!.getBoundingClientRect().top
      - document.querySelector('#touch .button')!.getBoundingClientRect().bottom);
    await expect.poll(gap).toBeGreaterThanOrEqual(7);
  });
});

test('a visitor uses a menu: with a script, and in a game without one', async ({ page, world }) => {
  const button = (name: string, y: number, action: object) => ({ id: name, type: 'button', name, x: 10, y, width: 40, height: 15, config: { label: name, action } });
  const ui = JSON.stringify({ version: 1, screens: [
    { id: 'main', name: 'Main', showOnStart: true, blockInput: true, widgets: [button('Play', 20, { type: 'hide_screen', screenId: 'main' })] },
    { id: 'hud', name: 'HUD', showOnStart: true, widgets: [
      { id: 't', type: 'text', name: 't', x: 0, y: 0, width: 60, height: 10, config: { content: 'Coins: {{coins}}' } },
      button('Buy', 50, { type: 'call_function', functionName: 'buy' }), button('Reset', 75, { type: 'set_state', key: 'coins', value: 0 }),
    ] },
  ] });
  const more = `&ui=${encodeURIComponent(ui)}`;
  const script = `function onStart() { forge.state.set('coins', 9); forge.ui.onButton('buy', function () { forge.state.set('coins', forge.state.get('coins') - 5); }); }`;
  const frame = await playScript(page, world, script, more);
  const screen = frame.locator('#ui');
  await expect(frame.getByRole('button', { name: 'Play' })).toBeFocused();
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await expect(frame.getByRole('dialog')).toHaveCount(0);
  await expect(frame.locator('canvas')).toBeFocused();
  await expect(screen).toContainText('Coins: 9');
  await frame.getByRole('button', { name: 'Buy' }).click();
  await expect(screen).toContainText('Coins: 4');
  await frame.getByRole('button', { name: 'Reset' }).click();
  await expect(screen).toContainText('Coins: 0');

  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  const quiet = await playScript(page, world, '', more);
  await page.waitForTimeout(400);
  await quiet.getByRole('button', { name: 'Play' }).click();
  await quiet.getByRole('button', { name: 'Reset' }).click();
  await expect(quiet.locator('#ui')).toContainText('Coins: 0');
  expect(workers).toEqual([]);
});

/** Counts its updates, and takes 400 ms for each that `when` says, in a loop that the loop guards do not see. */
const slowWhen = (when: string) => `
var n = 0; var wait = (0).constructor.constructor('var end = Date.now() + 400; while (Date.now() < end);');
function onUpdate() {
  n += 1;
  if (${when}) wait();
  forge.ui.showText('n', String(n), 5, 5);
}`;

test('a script goes on after one slow moment, and is stopped alone, with its name, when it is always slow', async ({ page, world }) => {
  const once = await playScript(page, world, slowWhen('n === 3'));
  await expect.poll(async () => Number(await once.locator('#hud').textContent())).toBeGreaterThan(30);
  await expect(once.locator('#notice')).toBeHidden();

  const always = await playScript(page, world, slowWhen('true'));
  await expect(always.locator('#notice')).toContainText('A part of this game ("Hero") was too slow and has stopped.', { timeout: 30_000 });
  await expect(always.getByRole('alert')).toBeHidden();
  await always.locator('#notice-again').click();
  await expect.poll(async () => (await commandsOf(always, 'play')).length).toBe(2);
});

test('with the switch off, the same game plays without its script', async ({ page, world }) => {
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  const frame = await playScript(page, world, JUMPER, '&scripts=off');
  await expect(frame.getByText("Parts of this game do not work here yet.")).toBeVisible();
  await frame.locator('canvas').press('Space', { delay: 100 });
  await page.waitForTimeout(1000);
  await expect(frame.locator('#hud')).toBeEmpty();
  expect(await commandsOf(frame, 'update_transform')).toEqual([]);
  expect(workers).toEqual([]);
});

test('a script in a published game that escapes cannot send anything, with the second layer taken away', async ({ page, world }) => {
  const lines: string[] = [];
  page.on('console', (message) => lines.push(message.text()));
  await playScript(page, world, escape(world.stranger.origin), '&build=open');
  await expect.poll(() => lines.find((line) => line.startsWith('[Game] done')), { timeout: 15_000 }).toMatch(/^\[Game\] done (\w+ no(, )?){8}$/);
  expect(lines).toContain('[Game] fetch is a function');
  await page.waitForTimeout(500);
  expect(world.stranger.received).toEqual([]);
});

test('a script gets a reason for a service that a published game does not have', async ({ page, world }) => {
  const lines: string[] = [];
  page.on('console', (message) => lines.push(message.text()));
  await playScript(page, world, `function onStart() {
    forge.ai.generateTexture('a cat').then(function () { forge.log('answered'); }, function (error) { forge.log('refused: ' + (error.message || error)); });
  }`);
  await expect.poll(() => lines.find((line) => line.startsWith('[Game] refused'))).toContain('forge.ai is not available in a published game');
});

test('a script that never returns stops the game with a message, and the page still works', async ({ page, world }) => {
  const frame = await playScript(page, world, "var n = 0; function onUpdate() { n += 1; if (n === 3) (0).constructor.constructor('for(;;);')(); }");
  await expect(frame.getByRole('alert')).toContainText('its script did not answer', { timeout: 15_000 });
  expect(await commandsOf(frame, 'stop')).toHaveLength(1);
  expect(await messages(page)).toContainEqual({ type: 'scripts-stopped', reason: 'timeout' });
  // Something of the page, outside the frame, still answers a click.
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.textContent = 'Share';
    button.onclick = () => { button.textContent = 'Shared'; };
    document.body.prepend(button);
  });
  await page.getByRole('button', { name: 'Share' }).click();
  await expect(page.getByRole('button', { name: 'Shared' })).toBeVisible();
  await frame.getByRole('button', { name: 'Play again' }).click();
  await expect(frame.getByRole('alert')).toBeHidden();
  await expect.poll(async () => (await commandsOf(frame, 'play')).length).toBe(2);
});

test('a script that posts without end ends the game, which can be played again, but in WebKit only after a reload (#10636)', async ({ page, world, browserName }) => {
  const frame = await playScript(page, world, `function onStart() {
    var F = (0).constructor.constructor; var post = F('return postMessage')();
    F('return setInterval')()(function () { for (var i = 0; i < 20000; i += 1) post({ type: 'x' }); }, 1);
  }`);
  // WebKit hands messages over slowly, so there the answer to a frame is what comes too late.
  const [words, reason] = browserName === 'webkit' ? [/did not answer|asked for too much/, /timeout|flood/] : [/asked for too much at once/, /flood/];
  await expect(frame.getByRole('alert')).toContainText(words, { timeout: 15_000 });
  expect(await messages(page)).toContainEqual({ type: 'scripts-stopped', reason: expect.stringMatching(reason) });
  // WebKit goes on handing over what was sent before the end, for minutes and also after the
  // frame is loaded again, so there the visitor has to load the page again.
  if (browserName === 'webkit') return;
  await page.waitForTimeout(1000);
  await frame.getByRole('button', { name: 'Play again' }).click();
  await expect.poll(async () => (await commandsOf(frame, 'play')).length).toBe(2);
});

test('a worker that takes long to arrive is waited for, and the game then plays', async ({ page, world }) => {
  const begun = Date.now();
  const frame = await playScript(page, world, JUMPER, '&build=slow-player', 15_000);
  expect(Date.now() - begun).toBeGreaterThan(6000);
  await expect(frame.locator('#hud')).toHaveText('Jumps: 0');
  await expect(frame.getByRole('alert')).toBeHidden();
});

for (const build of ['control-player', 'weak-player']) test(`scripts do not run when their worker comes without exactly its policy (${build})`, async ({ page, world }) => {
  const frame = await openScript(page, world, JUMPER, `&build=${build}`);
  await expect(frame.getByRole('alert')).toContainText('could not be started safely');
  await expect(frame.locator('#hud')).toBeEmpty();
  expect(await commandsOf(frame, 'play')).toEqual([]);
  expect(await messages(page)).toContainEqual({ type: 'scripts-stopped', reason: 'unprotected' });
});
