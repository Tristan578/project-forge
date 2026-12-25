// Run with `node --test infra/player-host/worker.test.mjs`. No network, wrangler or R2.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { SCRIPT_WORKER_POLICY, pathToKey, siteOrigins } from './worker.js';

const SHA = 'a'.repeat(40);
const GAME = `g${'0'.repeat(40)}`;
const files = ['index.html', 'player.js', 'player.css', 'script-worker.js'].map((name) => `${SHA}/${name}`);

function host(vars = {}) {
  const asked = [];
  const env = {
    PLAYER_DOMAIN: 'player.test',
    SITE_ORIGINS: 'https://www.example.test https://example.test',
    ENGINE_ORIGIN: 'https://engine.example.test',
    ...vars,
    PLAYER_BUCKET: {
      get: async (key) => {
        asked.push(key);
        return [...files, 'dev/index.html', 'dev/player.js', 'private/notes.txt'].includes(key) ? { body: key } : null;
      },
    },
  };
  const ask = (path, method = 'GET', name = `${GAME}.player.test`) =>
    worker.fetch(new Request(`https://${name}${path}`, { method }), env);
  return { ask, asked };
}
const directive = (response, name) =>
  response.headers.get('content-security-policy').split('; ').find((part) => part.startsWith(`${name} `));

test('serves every file of a build, with its type, no cookie and no sniffing', async () => {
  const { ask } = host();
  const types = ['text/html', 'text/javascript', 'text/css', 'text/javascript'];
  for (const [index, file] of files.entries()) {
    const response = await ask(`/${file}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), file);
    assert.ok(response.headers.get('content-type').startsWith(types[index]));
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('only our pages may frame the player, and nobody without the setting', async () => {
  assert.equal(directive(await host().ask(`/${SHA}/index.html`), 'frame-ancestors'),
    'frame-ancestors https://www.example.test https://example.test');
  for (const SITE_ORIGINS of [undefined, '', '*', 'https:', 'http://example.test', "https://a.test; script-src *", 'https://a.test/path', 'https://*.a.test', 'https://a.test.', 'https://a_b.test']) {
    const response = await host({ SITE_ORIGINS }).ask(`/${SHA}/index.html`);
    assert.doesNotMatch(directive(response, 'frame-ancestors'), /\*|example|path|test/, String(SITE_ORIGINS));
    assert.doesNotMatch(response.headers.get('content-security-policy'), /script-src \*/);
  }
  assert.equal(directive(await host({ SITE_ORIGINS: '' }).ask(`/${SHA}/index.html`), 'frame-ancestors'), "frame-ancestors 'none'");
});

test('serves only names that a game can have', async () => {
  const { ask, asked } = host();
  for (const name of ['player.test', 'www.player.test', `${GAME.slice(0, -1)}.player.test`, `x.${GAME}.player.test`, `${GAME}.x.player.test`, `${GAME}.other.test`, `${GAME}`]) {
    assert.equal((await ask(`/${SHA}/index.html`, 'GET', name)).status, 404, name);
    assert.equal((await ask('/site-origins.json', 'GET', name)).status, 404, name);
  }
  assert.deepEqual(asked, []);
  for (const PLAYER_DOMAIN of [undefined, '', '*', 'player.test.']) {
    assert.equal((await host({ PLAYER_DOMAIN }).ask(`/${SHA}/index.html`)).status, 404, String(PLAYER_DOMAIN));
  }
});

test('asks for a process of its own on every answer', async () => {
  const { ask } = host();
  const answers = [ask(`/${SHA}/index.html`), ask(`/${SHA}/script-worker.js`), ask('/site-origins.json'), ask('/nothing'), ask(`/${SHA}/player.js`, 'POST')];
  for (const response of await Promise.all(answers)) assert.equal(response.headers.get('origin-agent-cluster'), '?1', String(response.status));
});

test('an answer without a file can load nothing and be framed by nobody', async () => {
  for (const [path, method] of [['/nothing', 'GET'], [`/${SHA}/player.js`, 'POST']]) {
    assert.equal((await host().ask(path, method)).headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
  }
});

test('tells the player the same list', async () => {
  const response = await host().ask('/site-origins.json');
  assert.deepEqual(await response.json(), siteOrigins({ SITE_ORIGINS: 'https://www.example.test https://example.test' }));
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('the player may load the engine and nothing else from outside', async () => {
  const response = await host().ask(`/${SHA}/index.html`);
  assert.equal(directive(response, 'default-src'), "default-src 'none'");
  assert.equal(directive(response, 'script-src'), "script-src 'self' 'wasm-unsafe-eval' https://engine.example.test");
  assert.equal(directive(response, 'connect-src'), "connect-src 'self' https://engine.example.test");
  const alone = await host({ ENGINE_ORIGIN: "https://x.test; connect-src *" }).ask(`/${SHA}/index.html`);
  assert.equal(directive(alone, 'connect-src'), "connect-src 'self'");
});

test('the script worker cannot reach the network', async () => {
  const response = await host().ask(`/${SHA}/script-worker.js`);
  assert.equal(response.headers.get('content-security-policy'), SCRIPT_WORKER_POLICY);
  assert.equal(directive(response, 'connect-src'), "connect-src 'none'");
  assert.equal(directive(response, 'worker-src'), "worker-src 'none'");
  assert.equal(directive(response, 'script-src'), "script-src 'unsafe-eval'");
  assert.equal(directive(response, 'frame-ancestors'), "frame-ancestors 'none'");
});

test('keeps the files of a commit, and asks again for its page and for other builds', async () => {
  const { ask } = host();
  const cache = async (path) => (await ask(path)).headers.get('cache-control');
  assert.match(await cache(`/${SHA}/player.js`), /immutable/);
  assert.equal(await cache(`/${SHA}/index.html`), 'no-store');
  assert.equal(await cache('/dev/player.js'), 'no-store');
});

test('refuses other paths without asking the bucket, and every write', async () => {
  const { ask, asked } = host();
  for (const path of ['/', `/${SHA}`, `/${SHA}/`, '/private/notes.txt', `/${SHA}/x/player.js`, '/engine-pkg-webgl2/../x.js']) {
    assert.equal((await ask(path)).status, 404, path);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    assert.equal((await ask(`/${SHA}/player.js`, method)).status, 405, method);
  }
  assert.deepEqual(asked, []);
  assert.equal(pathToKey(`/../${SHA}/player.js`), null);
  assert.equal(pathToKey('/../player.js'), null);
  const head = await ask(`/${SHA}/player.js`, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('says that it cannot answer now when the bucket fails, and keeps the policy', async () => {
  const log = mock.method(console, 'error', () => {});
  const PLAYER_BUCKET = { get: async () => { throw new Error('internal: account 1234'); } };
  const env = { PLAYER_DOMAIN: 'player.test', PLAYER_BUCKET };
  for (const file of files) {
    const response = await worker.fetch(new Request(`https://${GAME}.player.test/${file}`), env);
    assert.equal(response.status, 503);
    assert.equal(await response.text(), 'Service Unavailable');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
  }
  assert.equal(log.mock.callCount(), files.length);
  log.mock.restore();
});
