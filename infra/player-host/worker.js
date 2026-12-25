// player-host Cloudflare Worker: serves the published-game player from the
// `spawnforge-player` R2 bucket, on a domain that is NOT under spawnforge.ai
// (specs/2026-12-22-published-game-runtime.md, section 5).
//
// What it must keep true (asserted by worker.test.mjs):
//   * GET/HEAD only, no listing, no API, no secrets, and never a Set-Cookie.
//   * Every game has a name of its own directly under the domain, so that a script that
//     escapes finds nothing that another game stored. No other name is served.
//   * Only our own pages may frame the player. SITE_ORIGINS says which. Without
//     it nobody may.
//   * script-worker.js carries the policy that keeps a creator's script off the
//     network. A worker follows the policy sent with its own file, so this header
//     IS the boundary. Do not serve that file without it.
//
// web/scripts/serve-player.mjs runs this same handler for local work and tests.

/** `gameLabel` in web/src/lib/play/gamePlayer.ts makes these. */
const GAME_LABEL = /^g[0-9a-f]{40}$/;
/** The files of one build. The build id has the same rule as in web/src/lib/play/playerOrigin.ts and
 * web/scripts/build-player.cjs. Nothing else in the bucket is reachable, except a local engine. */
const BUILD_FILE = /^[A-Za-z0-9._-]{1,64}\/(index\.html|player\.js|player\.css|script-worker\.js)$/;
const ENGINE_FILE = /^engine-pkg-(webgpu|webgl2)\/([A-Za-z0-9._-]+\.(js|wasm)|wasm-manifest\.json)$/;
const COMMIT = /^[0-9a-f]{40}\//;

const CONTENT_TYPES = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  wasm: 'application/wasm',
};

/** The same rule as in web/src/lib/play/playerOrigin.ts. */
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/** A bare https origin, or an http one on this machine. Anything else could change the policy it is put in. */
function bareOrigin(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  return url.origin === text && HOST.test(url.hostname) ? text : null;
}

/** @returns {string[]} The origins whose pages may frame the player and talk to it. */
export function siteOrigins(env) {
  return String(env.SITE_ORIGINS ?? '').split(/[\s,]+/).filter((text) => text && bareOrigin(text));
}

/** Whether this is a game's name, directly under the domain in the settings. No domain, no games. */
function isGameHost(hostname, env) {
  const domain = String(env.PLAYER_DOMAIN ?? '');
  const dot = hostname.indexOf('.');
  return HOST.test(domain) && GAME_LABEL.test(hostname.slice(0, dot)) && hostname.slice(dot + 1) === domain;
}

export function playerPolicy(env) {
  const engine = env.ENGINE_ORIGIN && bareOrigin(env.ENGINE_ORIGIN) ? ` ${env.ENGINE_ORIGIN}` : '';
  return [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval'${engine}`,
    `connect-src 'self'${engine}`,
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${siteOrigins(env).join(' ') || "'none'"}`,
  ].join('; ');
}

/** Lets a script compile (`'unsafe-eval'`) and nothing else: no request, import or nested worker. */
export const SCRIPT_WORKER_POLICY =
  "default-src 'none'; script-src 'unsafe-eval'; connect-src 'none'; worker-src 'none'; frame-ancestors 'none'";

/** On every answer. Games are of one site, and this asks the browser to keep them apart all the same. */
const ALWAYS = { 'X-Content-Type-Options': 'nosniff', 'Origin-Agent-Cluster': '?1' };

const NOTHING_POLICY = "default-src 'none'; frame-ancestors 'none'";

/** @returns {string | null} The object to serve, or null for a path that is not one of ours. */
export function pathToKey(pathname) {
  const key = pathname.replace(/^\//, '');
  if (key.split('/').some((part) => part === '.' || part === '..')) return null;
  return BUILD_FILE.test(key) || ENGINE_FILE.test(key) ? key : null;
}

function headersFor(name, env, cacheControl) {
  return new Headers({
    'Content-Type': CONTENT_TYPES[name.split('.').at(-1)] ?? 'application/json',
    'Content-Security-Policy': name.endsWith('/script-worker.js') ? SCRIPT_WORKER_POLICY : playerPolicy(env),
    'Cache-Control': cacheControl,
    ...ALWAYS,
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
}

const refuse = (status, text, extra = {}) =>
  new Response(text, { status, headers: {
    ...ALWAYS, 'Cache-Control': 'no-store', 'Content-Security-Policy': NOTHING_POLICY, ...extra,
  } });

export default {
  /**
   * @param {Request} request
   * @param {{ PLAYER_BUCKET: { get(key: string): Promise<any> }, PLAYER_DOMAIN?: string, SITE_ORIGINS?: string, ENGINE_ORIGIN?: string }} env
   */
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return refuse(405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    }
    const head = request.method === 'HEAD';
    const { pathname, hostname } = new URL(request.url);
    if (!isGameHost(hostname, env)) return refuse(404, 'Not Found');

    // The player asks who may talk to it, so that this list and frame-ancestors cannot differ.
    // Always an array of origins, at this address: old builds of the player keep reading it.
    if (pathname === '/site-origins.json') {
      const body = JSON.stringify(siteOrigins(env));
      return new Response(head ? null : body, { headers: headersFor('site-origins.json', env, 'no-store') });
    }

    const key = pathToKey(pathname);
    let object;
    try {
      object = key === null ? null : await env.PLAYER_BUCKET.get(key);
    } catch (error) {
      // Without this, Cloudflare answers with an error page of its own and none of our headers.
      console.error('player-host: the bucket did not answer', key, error);
      return refuse(503, 'Service Unavailable');
    }
    if (!object) return refuse(404, 'Not Found');
    // The page's policy comes from settings that can change, so a browser must ask again for it.
    const immutable = COMMIT.test(key) && !key.endsWith('.html');
    const cacheControl = immutable ? 'public, max-age=31536000, immutable' : 'no-store';
    return new Response(head ? null : object.body, { headers: headersFor(key, env, cacheControl) });
  },
};
