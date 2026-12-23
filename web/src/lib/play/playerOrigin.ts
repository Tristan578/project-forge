/**
 * Where the published-game player is served from, when it has an origin of its own
 * (specs/2026-12-22-published-game-runtime.md, section 5).
 *
 * Both settings are needed: `PLAYER_ORIGIN`, which the owner sets once the domain is
 * registered, and `NEXT_PUBLIC_PLAYER_BUILD`, which a deployment sets only after it has
 * uploaded that build. Without either, `/play` runs the game in the page, as before.
 *
 * Read on the server only: `next.config.ts` and the proxy for the policy, and the page,
 * which passes the address to the player.
 */

const BUILD_ID = /^(?!\.+$)[A-Za-z0-9._-]{1,64}$/;

/** Sites whose cookies the player must not share. A subdomain of one is the same site. */
function ourSites(): string[] {
  const hosts = ['spawnforge.ai'];
  for (const address of [process.env.NEXT_PUBLIC_SITE_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    if (address && URL.canParse(address)) hosts.push(new URL(address).hostname.replace(/^www\./, ''));
  }
  return hosts;
}

/** Why `text` cannot be the player's origin, or `null` when it can. */
function problemWith(text: string): string | null {
  if (!URL.canParse(text)) return 'it is not an address';
  const { origin, protocol, hostname } = new URL(text);
  if (origin !== text) return 'it must be an origin only, such as https://example.com';
  const local = hostname === '127.0.0.1' || hostname === 'localhost';
  if (protocol !== 'https:' && !(protocol === 'http:' && local)) return 'it must use https';
  if (ourSites().some((site) => hostname === site || hostname.endsWith(`.${site}`))) {
    return 'it is on the same site as SpawnForge, so games could reach its cookies';
  }
  return null;
}

/** @returns The player's origin and the address of its page, or `null` to run games in our own page. */
export function playerFromEnv(): { origin: string; url: string } | null {
  const origin = process.env.PLAYER_ORIGIN?.trim();
  const build = process.env.NEXT_PUBLIC_PLAYER_BUILD?.trim();
  if (!origin || !build) return null;
  const problem = problemWith(origin) ?? (BUILD_ID.test(build) ? null : 'NEXT_PUBLIC_PLAYER_BUILD is not a build id');
  if (problem) {
    console.error(`[SpawnForge Play] PLAYER_ORIGIN is ignored: ${problem}.`);
    return null;
  }
  return { origin, url: `${origin}/${build}/index.html` };
}
