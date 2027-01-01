/**
 * Check that the player's host serves a build as this repository says it must.
 *
 *     PLAYER_ORIGIN=https://example.com PLAYER_BUILD=<commit> node scripts/check-player-host.mjs
 *
 * cd.yml runs it after the upload and before anything in production changes, in the directory
 * where `vercel pull` left the settings of the site. Only when it passes does the deployment
 * get the build id. It asks the host and not the bucket, because
 * the host's headers decide what a game can reach. Setup: docs/operations/player-host.md
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { playerOriginProblem } from '../web/src/lib/play/playerOrigin.ts';
import { SCRIPT_WORKER_POLICY, playerPolicy, siteOrigins } from '../infra/player-host/worker.js';

/** A name that no game has. That it is served shows that the route covers every name. */
export const CHECK_LABEL = `g${'0'.repeat(40)}`;
const SITE = 'https://www.spawnforge.ai';
export const STOP = 'Every production deployment stops here while the repository variable PLAYER_ORIGIN is set. '
  + 'To deploy before this is fixed, delete that variable: games then run in our own page. See docs/operations/player-host.md.';

/** @returns {Record<string, string>} The settings that the committed wrangler.toml gives the host. */
export function committedSettings(toml = readFileSync(fileURLToPath(new URL('../infra/player-host/wrangler.toml', import.meta.url)), 'utf8')) {
  return Object.fromEntries([...toml.matchAll(/^(PLAYER_DOMAIN|SITE_ORIGINS|ENGINE_ORIGIN) = "([^"]*)"\r?$/gm)].map(([, name, value]) => [name, value]));
}

/** Where `vercel pull --environment=production` writes the settings of the site. They hold secrets: never print them. */
const PULLED = '.vercel/.env.production.local';
/** @returns {string} The site's NEXT_PUBLIC_ENGINE_CDN_URL, which is public, or '' without one. */
export const pulledSiteEngine = (text) => parseEnv(text).NEXT_PUBLIC_ENGINE_CDN_URL?.trim() ?? '';

/**
 * @param {{ origin: string, build: string, siteEngine: string, settings?: Record<string, string>, fetch?: typeof globalThis.fetch, attempts?: number, pauseMs?: number }} options
 * `siteEngine` is where our page tells the player to load the engine from (web/src/lib/play/gamePlayer.ts).
 * @throws {Error} With what is wrong and what to do.
 */
export async function checkPlayerHost({
  origin, build, siteEngine, settings = committedSettings(), fetch = globalThis.fetch, attempts = 4, pauseMs = 3000,
}) {
  const fail = (problem) => { throw new Error(`${problem} ${STOP}`); };
  // The site ignores such a value, and would then fail the check after the deployment.
  const refused = playerOriginProblem(origin);
  if (refused) fail(`PLAYER_ORIGIN cannot be used: ${refused}.`);
  if (settings.PLAYER_DOMAIN !== new URL(origin).host) {
    fail(`PLAYER_DOMAIN in infra/player-host/wrangler.toml is "${settings.PLAYER_DOMAIN ?? ''}", and PLAYER_ORIGIN is ${origin}.`);
  }
  const ask = async (url, headers = {}) => {
    let problem = '';
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
        await response.arrayBuffer();
        if (response.status === 200) return response.headers;
        problem = `it answered ${response.status}`;
      } catch (error) {
        problem = String(error.cause?.code ?? error.message);
      }
      if (attempt < attempts) await new Promise((resolve) => { setTimeout(resolve, pauseMs); });
    }
    return fail(`${url} is not served: ${problem}.`);
  };

  if (!siteOrigins(settings).some((site) => site === SITE)) fail(`SITE_ORIGINS in infra/player-host/wrangler.toml does not have ${SITE}.`);
  if (!settings.ENGINE_ORIGIN) fail('ENGINE_ORIGIN in infra/player-host/wrangler.toml is empty.');
  // The policy of the player allows no other address, and its host has no engine of its own.
  const siteRoot = siteEngine.replace(/\/+$/, '');
  if (!URL.canParse(siteRoot) || new URL(siteRoot).origin !== settings.ENGINE_ORIGIN) {
    fail(`NEXT_PUBLIC_ENGINE_CDN_URL of the Vercel project is ${siteEngine ? `"${siteEngine}"` : 'empty, missing or marked Sensitive'}, and the player may load the engine only from `
      + `${settings.ENGINE_ORIGIN} (ENGINE_ORIGIN in infra/player-host/wrangler.toml), so no game would start. Make them the same.`);
  }

  const game = origin.replace('://', `://${CHECK_LABEL}.`);
  const same = (headers, expected, what) => {
    const actual = headers.get('content-security-policy');
    if (actual !== expected) {
      fail(`${what} has another policy than this commit gives it. Deploy infra/player-host. Expected "${expected}", got "${actual}".`);
    }
  };
  // The whole header, with our addresses in it: a policy that is only partly right is wrong.
  same(await ask(`${game}/${build}/index.html`), playerPolicy(settings), 'The player');
  same(await ask(`${game}/${build}/script-worker.js`), SCRIPT_WORKER_POLICY, 'The script worker');

  // The player loads the engine from another origin, which has to allow every game's origin.
  const engine = `${siteRoot}/${build}/engine-pkg-webgl2/forge_engine.js`;
  const allowed = (await ask(engine, { Origin: game })).get('access-control-allow-origin');
  if (allowed !== '*' && allowed !== game) {
    fail(`${settings.ENGINE_ORIGIN} allows "${allowed}" and not the player, so no game would start. Do step 1 of the runbook first.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { PLAYER_ORIGIN: origin, PLAYER_BUILD: build, GITHUB_OUTPUT: output } = process.env;
  try {
    if (!origin || !build) throw new Error('PLAYER_ORIGIN and PLAYER_BUILD are required.');
    if (!existsSync(PULLED)) throw new Error(`${PULLED} is missing. Run "vercel pull --environment=production" first.`);
    await checkPlayerHost({ origin, build, siteEngine: pulledSiteEngine(readFileSync(PULLED, 'utf8')) });
    if (output) appendFileSync(output, `build=${build}\n`);
    console.log(`Player ${build} is served under ${origin}.`);
  } catch (error) {
    console.error(`::error::check-player-host: ${error.message}`);
    process.exitCode = 1;
  }
}
