# Player host: published games on their own domain

A published game runs code and data that a stranger made. This puts it on a domain that has no SpawnForge cookies, inside a frame on `/play`. Each game gets a name of its own under that domain, so that games cannot reach each other either. The reasons are in `specs/2026-12-22-published-game-runtime.md`, section 5.

**SpawnForge does this once, for all games.** Creators do nothing here and never see it: they click Publish and get a link on spawnforge.ai. No game needs a domain, an account or a setting of its own.

**Until you do this, nothing changes:** without `PLAYER_ORIGIN`, `/play` runs games in our own page, as before.

## Set it up once

These steps are tracked in [#10592](https://github.com/Tristan578/project-forge/issues/10592). On Windows, run the commands in **Git Bash**, not in PowerShell.

You need the Cloudflare account that has the `engine-cdn` worker, and admin access to the GitHub repository. Sign in to Cloudflare first: `npx wrangler@4.116.0 login`, then `npx wrangler@4.116.0 whoami` to see that it is the right account.

### 1. Let other sites load the engine. Stop here until this works

The player loads the engine from `engine.spawnforge.ai`. On 2026-12-22 that address allowed only our own pages, so no game would start on another domain. Any name shows it:

```bash
curl -sI -H "Origin: https://example.com" https://engine.spawnforge.ai/latest/engine-pkg-webgl2/forge_engine.js | grep -i access-control-allow-origin
```

It must answer `*`, because every game has a different address. The worker in `infra/engine-cdn` does that, so the one that is running is not the one in the repository. Comparing the two and deploying the right one is work for a developer: see [#10592](https://github.com/Tristan578/project-forge/issues/10592) and [engine-cdn-cache.md](engine-cdn-cache.md).

**Do not do step 6 before this answers `*`.** While `PLAYER_ORIGIN` is set, every production deployment checks this and stops if it is wrong. Steps 2 to 5 are safe to do meanwhile.

### 2. Register a domain

One new domain, used for nothing else. SpawnForge buys it once, and every published game uses it. Creators never register one.

- It must **not** be `spawnforge.ai` or any name under it, such as `play.spawnforge.ai`. Browsers treat those as the same site, so a game could set cookies for all of it. The site refuses such a value and keeps running games in its own page.
- Visitors rarely see it. A name that is clearly ours helps those who look at the frame's address.
- Turn on automatic renewal. If someone else gets the domain, they control what `/play` shows in its frame.

Add it to the Cloudflare account. If you bought it somewhere else, Cloudflare shows two nameservers: enter them where you bought the domain, and wait until Cloudflare says that it is active, which can take a day. Then add one DNS record, so that every name under it reaches Cloudflare: type `AAAA`, name `*`, address `100::`, proxy **on**. No server is behind that address; the worker answers. Cloudflare's free certificate covers names directly under the domain, which is all that games use.

### 3. Create the bucket and its own key

1. Create a private R2 bucket named `spawnforge-player`. Do not turn on its public address: files served without the worker have no policy.
2. In Cloudflare, open R2, then "Manage API tokens", and create a token with "Object Read & Write" for **this bucket only**. The same page shows later what each key may do.
3. In GitHub (Settings, Secrets and variables, Actions, Secrets) save it as `PLAYER_R2_ACCESS_KEY_ID` and `PLAYER_R2_SECRET_ACCESS_KEY`. Do not use the key of the other buckets.

### 4. Deploy the host

In `infra/player-host/wrangler.toml`, fill in the two commented route lines and `PLAYER_DOMAIN` with the domain, and check that `SITE_ORIGINS` lists every address people open the site on. **Commit that change and merge it to main:** the deployment compares the host with the file in the repository. Then run this in that directory:

```bash
npx wrangler@4.116.0 deploy
```

Nothing else deploys the host. When `worker.js` or `wrangler.toml` changes later, and the player is on:

1. Get the change approved, but do not merge it yet.
2. Run the command above from that branch.
3. Merge at once.

From step 2 until the merge, and from a merge until the command has run, a production deployment stops at the check, because the host and the repository differ. The running site is not touched, and running the deployment again is enough. The host's new policy counts at once for the players that are already deployed as well, so it must also fit them.

#### Undo a bad deployment of the host

Sign in to Cloudflare first, as at the top of this page (`npx wrangler@4.116.0 login`, then `whoami`). Then run this in `infra/player-host`. It does not need the deployment to production, and every game uses the old host again within moments:

```bash
npx wrangler@4.116.0 deployments list           # the newest is last; copy the version id of the one before it
npx wrangler@4.116.0 rollback <that version id>
```

It brings back the code and the settings together: `PLAYER_DOMAIN`, `SITE_ORIGINS` and `ENGINE_ORIGIN`. It does not change the files in the bucket. Repeat the check in step 5 afterwards. If the bad change is already merged, revert it on main as well: until the repository is the same as the host again, a production deployment stops at the check. If you cannot find a good version, turn the player off as described below.

### 5. Check the host

This name is one that no game has, and it must answer like any other:

```bash
curl -s https://g0000000000000000000000000000000000000000.<the player domain>/site-origins.json
```

It must print the addresses from `SITE_ORIGINS`. The certificate of a new domain can take some minutes. `https://<the player domain>/site-origins.json`, without the long name, must not print them.

### 6. Turn it on

Set the repository **variable** `PLAYER_ORIGIN` on GitHub (the same page, tab Variables) to `https://<the player domain>`, without a slash at the end.

The next production deployment builds and uploads the player, and compares the host's policies with the repository before it changes the database or the site. It also compares `NEXT_PUBLIC_ENGINE_CDN_URL` of the Vercel project (production) with `ENGINE_ORIGIN` in `infra/player-host/wrangler.toml`: the page tells the player to load the engine from the first, and the player may load it only from the second. If something is wrong it stops, the running site stays as it is, and the message says what to fix. After the deployment it checks that our pages allow the player.

Do not set `PLAYER_ORIGIN` or `NEXT_PUBLIC_PLAYER_BUILD` in Vercel. The deployment sets them for itself, so that a rollback also brings back the player it was made with. Staging and previews keep running games in the page, because their addresses may not frame the player.

### 7. Check it after the first deployment

From that deployment on, every visitor uses the new player, also while you check. Do this right away, and keep the address of the deployment before it at hand: in Vercel, open the project, then Deployments, and copy the address of the one below it that says Production.

- Open a published game signed in. The frame's address is a long name under the player domain, and the game plays.
- Open one signed out, one 2D game, and one straight after signing in.
- Open one on **a real iPhone or Mac in Safari**, and write the result in [#10592](https://github.com/Tristan578/project-forge/issues/10592). The automatic tests use a WebKit build that is not Safari.
- Try the full-screen button, and a game controller if you have one.

If games do not start, turn it off as below, and look for the cause afterwards.

## Turn it off

**If you have just deployed the host, [undo that first](#undo-a-bad-deployment-of-the-host).** It is quicker, and the player stays on.

If "The game player could not be reached" appears for every game, look at the host (steps 4 and 5); if "The game engine could not be loaded" appears, look at the engine address (step 1); if games stopped after a deployment of the site, turn the player off here.

- **For something urgent,** roll back to a deployment from before: `vercel rollback <that deployment's address> --yes --scope tnolan`. Games then run in our own page. Delete the variable as well, or the next deployment turns it on again. A rollback also stops new deployments from going live by themselves until a rolling release completes, and it does not undo a database change: see [deploy-migration-rollback.md](deploy-migration-rollback.md).
- **Otherwise,** delete the repository variable `PLAYER_ORIGIN` and deploy again.

To stop only the scripts of published games, see the next section.

Never delete old builds from the bucket while a site that uses them can still be rolled back to.

## Scripts in published games

Published games run their creators' scripts only when the player is on and the PostHog flag `published-game-scripts` is on. It is one switch for all games, and it needs no deployment.

**Before you turn it on the first time:**

- `PLAYER_ORIGIN` is set and step 7 is done. Without the player domain no script runs, whatever the flag says.
- Vercel has `NEXT_PUBLIC_POSTHOG_KEY` and `POSTHOG_PERSONAL_API_KEY` for production. The second one is a personal API key of the same PostHog project that can read feature flags. Without both the answer is always off. A new or changed variable needs a deployment.
- [#10636](https://github.com/Tristan578/project-forge/issues/10636) is closed. Until then a hostile script can fill the memory of the browser, and in WebKit, so probably also in Safari, a flood of messages slows the whole tab down until the visitor closes it.
- Games that were published before we kept a copy at publishing (`published_games.published_scene_data` is empty) show the project as it is now. Their scripts run in that state too, also changes that the creator has not published. Ask those creators to publish again, or accept it.

**Turn it on:** in PostHog, open Feature flags and create `published-game-scripts`, or open it. It must be a boolean flag with one condition set: no filters, and 100% of users. The site cannot evaluate anything else, such as 10% or a filter, and then answers off. Enable it and save.

**Turn it off:** disable the flag there, or set it to 0%.

**What to expect:** a server reads the flag again before it answers when its last read is more than 30 seconds old. A change therefore arrives everywhere within 30 seconds. Games that are open keep running until they are closed or loaded again.

**Check it.** This prints `"scripts":true` or `"scripts":false` for a game that you know. Servers can differ for 30 seconds, so ask a few times:

```bash
curl -s https://www.spawnforge.ai/api/play/<creator id>/<game address> | grep -o '"scripts":[a-z]*'
```

The two parts are the ones in the game's own address, `/play/<creator id>/<game address>`.

**When PostHog cannot be read,** a server goes on with its last answer for up to 3 minutes and then answers off, until it can read the flag again. Disabling the flag may not work during that time, because servers cannot see it. After 3 minutes no newly opened game runs scripts.

**When one game does harm,** or you cannot wait: unpublish that game or hold it in moderation, which works at once for everyone who opens it from then on. To stop all scripts without PostHog, turn the player off as described above.

A change of the script worker's policy in `worker.js` stops the scripts of every player that is already deployed, because the player accepts only the policy that it was built with. Games then say that their scripts could not be started safely. Deploy the site right after the host, or turn the flag off first.

## If the engine address fails

**Emptying `NEXT_PUBLIC_ENGINE_CDN_URL` in Vercel does not help while the player is on.** The next deployment then stops, because no game would start. To use the engine of our own site, delete the repository variable `PLAYER_ORIGIN` as well.

When the game runs in our own page and `engine.spawnforge.ai` does not answer, the page uses the copy of the engine that our site has. The player has no such copy: its host serves only the player. Games on the player domain then do not start until the engine address answers again.

## Work on it on your own machine

From `web/`:

```bash
node scripts/serve-player.mjs    # builds the player and serves it on http://localhost:4100
PORTLESS=0 PLAYER_ORIGIN=http://localhost:4100 NEXT_PUBLIC_PLAYER_BUILD=dev npm run dev:raw
```

Open the site on `http://127.0.0.1:3000`, not on `localhost`. Games run on names such as `g1f0....localhost`, which browsers send to your own machine. `/play` needs a database with a published game, and the engine in `web/public/engine-pkg-webgl2/` (from `build_wasm.ps1`) or `NEXT_PUBLIC_ENGINE_CDN_URL`. Scripts do not run there by themselves. Add `PUBLISHED_GAME_SCRIPTS=on` to the second command to run them without PostHog. Only `next dev` reads that variable, and a build ignores it. Do not use the keys of the production PostHog project for this: its flag counts for everyone. The files of the `dev` build are readable in the browser's tools.

The first time, Next can take longer to compile than the page waits, and it says that loading took too long: reload it. Run the first command again after a change to the player. The tests are `npx playwright test --config playwright.player.config.ts` and need neither command.
