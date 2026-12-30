/**
 * Where the published-game player is served from, when it has a domain of its own
 * (specs/2026-12-22-published-game-runtime.md, section 5).
 *
 * `PLAYER_ORIGIN` is the base, such as `https://example.com`. Each game runs on a name of
 * its own directly under it (`gamePlayer.ts`), so that one game cannot find what another
 * stored, or talk to it.
 *
 * Both settings are needed: `PLAYER_ORIGIN`, which the owner sets once the domain is
 * registered, and `NEXT_PUBLIC_PLAYER_BUILD`, which a deployment sets only after it has
 * uploaded that build. Without either, `/play` runs the game in the page, as before.
 *
 * Read on the server only: `next.config.ts` and the proxy for the policy, and the page,
 * which passes the address to the player.
 */

/** The same rule as in `scripts/build-player.cjs` and `infra/player-host/worker.js`. */
const BUILD_ID = /^(?!\.+$)[A-Za-z0-9._-]{1,64}$/;
/** It goes into a policy, where `*` and `;` have a meaning. The same rule as in `infra/player-host/worker.js`. */
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/** Sites whose cookies the player must not share. A subdomain of one is the same site. */
function ourSites(): string[] {
  const hosts = ['spawnforge.ai'];
  for (const address of [process.env.NEXT_PUBLIC_SITE_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    if (address && URL.canParse(address)) hosts.push(new URL(address).hostname.replace(/^www\./, ''));
  }
  // Every name under `localhost` is a site of its own.
  return hosts.filter((host) => host !== 'localhost');
}

/**
 * Why `text` cannot be the player's base, or `null` when it can. The deployment asks this
 * too (`scripts/check-player-host.mjs`, which Node runs as it is), so this file must import nothing.
 */
export function playerOriginProblem(text: string): string | null {
  if (!URL.canParse(text)) return 'it is not an address';
  const { origin, protocol, hostname } = new URL(text);
  if (origin !== text) return 'it must be an origin only, such as https://example.com';
  if (!HOST.test(hostname)) return 'its name may have only letters, digits, dots and hyphens';
  if (/^[\d.]+$/.test(hostname)) return 'it must be a name, because each game gets a name under it';
  if (protocol !== 'https:' && !(protocol === 'http:' && hostname === 'localhost')) return 'it must use https';
  if (ourSites().some((site) => hostname === site || hostname.endsWith(`.${site}`))) {
    return 'it is on the same site as SpawnForge, so games could reach its cookies';
  }
  return null;
}

/** @returns The base and the build to show, or `null` to run games in our own page. */
export function playerFromEnv(): { base: string; build: string } | null {
  const base = process.env.PLAYER_ORIGIN?.trim();
  const build = process.env.NEXT_PUBLIC_PLAYER_BUILD?.trim();
  if (!base || !build) return null;
  const problem = playerOriginProblem(base) ?? (BUILD_ID.test(build) ? null : 'NEXT_PUBLIC_PLAYER_BUILD is not a build id');
  if (problem) {
    console.error(`[SpawnForge Play] PLAYER_ORIGIN is ignored: ${problem}.`);
    return null;
  }
  return { base, build };
}

/** The origin of the name `label` under `base`. */
export const originUnder = (base: string, label: string): string => base.replace('://', `://${label}.`);

/**
 * The source for `frame-src`. A policy cannot say "one level only", so this also matches
 * deeper names. The domain has no address or certificate for those.
 */
export function playerFrameSource(): string | undefined {
  const player = playerFromEnv();
  return player ? originUnder(player.base, '*') : undefined;
}
