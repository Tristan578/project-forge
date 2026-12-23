# Player host: published games on their own domain

A published game runs code and data that a stranger made. This puts it on a domain that has no SpawnForge cookies, inside a frame on `/play`. The reasons are in `specs/2026-12-22-published-game-runtime.md`, section 5.

**Until you do this, nothing changes:** without `PLAYER_ORIGIN`, `/play` runs games in our own page, as before.

## What to register

One new domain, used for nothing else.

- It must **not** be `spawnforge.ai` or any name under it, such as `play.spawnforge.ai`. Browsers treat those as the same site, so a game could set cookies for all of it. The site refuses such a value and keeps running games in its own page.
- Visitors rarely see it. A name that is clearly ours helps those who look at the frame's address.
- Turn on automatic renewal. If someone else gets the domain, they control what `/play` shows in its frame.

## Set it up once

1. **Add the domain to the Cloudflare account** that has the `engine-cdn` worker.
2. **Create a private R2 bucket** named `spawnforge-player`. Do not turn on its public address: files served without the worker have no policy.
3. **Let the deployment write to it.** The key in the repository secrets `ASSET_R2_ACCESS_KEY_ID` and `ASSET_R2_SECRET_ACCESS_KEY` needs read and write access to the new bucket. If that key is limited to some buckets, add this one.
4. **Deploy the host.** In `infra/player-host/wrangler.toml`, fill in the commented route with the domain, and check that `SITE_ORIGINS` lists every address people open the site on. Then run `npx wrangler@4.116.0 deploy` in that directory.
5. **Let the player load the engine.** On 2026-12-22 `engine.spawnforge.ai` allowed only our own pages:

   ```bash
   curl -sI -H "Origin: https://<the player domain>" https://engine.spawnforge.ai/latest/engine-pkg-webgl2/forge_engine.js | grep -i allow-origin
   ```

   It must answer `*` or the player's address. The worker in `infra/engine-cdn` answers `*`, so the one that is running differs from it. Compare the two before you deploy it, as `docs/operations/engine-cdn-cache.md` says.
6. **Set the repository variable** `PLAYER_ORIGIN` on GitHub (Settings, Secrets and variables, Actions, Variables) to the origin only: `https://<the player domain>`, without a slash at the end.

The next production deployment uploads the player, checks the host and the engine, and only then deploys a site that uses it. If a check fails, the deployment stops and the running site stays as it is. The message says what to fix.

Do not set `PLAYER_ORIGIN` or `NEXT_PUBLIC_PLAYER_BUILD` in Vercel. The deployment sets them for itself, so that a rollback also brings back the player it was made with. Staging and previews keep running games in the page, because their addresses may not frame the player.

## Check it after the first deployment

- Open a published game signed in. The frame's address is the player domain, and the game plays.
- Open one signed out, and one 2D game.
- Open one on **a real iPhone or Mac in Safari**, and write the result in the pull request. The automatic tests use a WebKit build that is not Safari.
- Try the full-screen button, and a game controller if you have one.

## Turn it off

Delete the repository variable `PLAYER_ORIGIN` and deploy again. For something urgent, roll back to a deployment from before. Games then run in our own page.

Never delete old builds from the bucket while a site that uses them can still be rolled back to.

## Work on it on your own machine

From `web/`:

```bash
node scripts/serve-player.mjs    # builds the player and serves it on http://127.0.0.1:4100
PORTLESS=0 PLAYER_ORIGIN=http://127.0.0.1:4100 NEXT_PUBLIC_PLAYER_BUILD=dev npm run dev:raw
```

Open the site on `http://localhost:3000`, not on `127.0.0.1`: the two names count as two sites. Run the first command again after a change to the player. The tests are `npx playwright test --config playwright.player.config.ts` and need neither command.
