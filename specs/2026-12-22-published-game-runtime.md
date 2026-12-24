# Spec: Published games play as they do in the editor

> **Status:** Draft for owner approval. Needs one decision (§5: a second domain) before PR 1 ships.
> **Date:** 2026-12-22
> **Depends on:** #10560 (anyone can load a published game), #10557 / PR #10558 (game UI saved in the scene), #10562 (dialogue saved with the project)
> **Related:** #8700 (script isolation), #10550 (WebKit now boots the sandboxed worker), #9883 (complete exports), #10368 (older 2D games open in 3D)
> **Scope:** What `/play` must run, where a stranger's code may run, and the order of PRs. No code.

## 1. Problem

`/play` loads the scene, sends `play` to the engine and stops there. What the engine does alone works: rendering, physics, character controllers and the built-in game components. Everything the web app adds in the editor's Play mode is missing: scripts, HUD, game UI, dialogue, sound, and the win message. Most games made here depend on at least one of these.

Adding them means running code written by one person in the browser of another, who may be signed in to SpawnForge. That decides the design, so §4 and §5 come before the plan.

## 2. What runs today

| Part | Editor Play mode | HTML export | `/play` |
|---|---|---|---|
| Scripts | `useScriptRunner.ts` starts `scriptWorker.ts`, sends `init`, then a `tick` for each engine `PLAY_TICK_DELTA`, which `gameEvents.ts` and `playTickSnapshot.ts` first merge into a full frame | `scriptBundler.ts` builds a much smaller `forge` API and runs scripts **on the page's main thread** | None |
| Where scripts come from | `allScripts` in the editor store | The same store, at export time | Not read, though the scene holds them at `entities[].scriptData` |
| Script commands | `scriptAllowlist.ts`, then payload limits, then the engine; `localScriptCommands.ts` answers some in JS | Payload limits only, no allowlist | None |
| Endless loops | Loop guards, plus a 5 s watchdog that ends the worker | Loop guards only | None |
| Input to scripts | Action states in the merged frame | The engine's play tick, plus touch controls | Listens for `INPUT_STATE_CHANGED`, which the engine never sends |
| Collisions, `game_win`, raycast answers | Passed to the worker (`physicsEvents.ts`, `gameEvents.ts`) | Not passed on | Dropped |
| Ground contact | `CHARACTER_GROUNDED_CHANGED` | The same | Dropped |
| HUD and win message | Drawn by `CanvasArea.tsx` | None | None |
| Game UI | `UIRuntimeRenderer.tsx`, from `uiBuilderStore` | `uiRuntime.ts` in the single-file export; the ZIP, PWA and embed exports leave an empty `#forge-ui-root` | None |
| Dialogue | `DialogueOverlay.tsx`, from `dialogueStore` (kept in the browser, #10562) | None | None |
| Sound | `AUDIO_PLAYBACK` drives `audioManager` | Records that a sound is playing but plays nothing | None |
| Camera calls from scripts | Messages to the editor store, then the engine | None | None |
| First-person mouse look | `usePointerLock.ts` | None | None |
| Other scenes | `startSceneTransition`, from scenes kept in the browser | None | Only the published scene is available |
| `forge.ai`, `forge.asset` | Call our API as the signed-in person | None | None |

The export is not a model to copy: it runs scripts unisolated, which is acceptable only because the file is hosted away from our origin.

### 2.1 Facts that shape the plan

1. **The engine reports a script only for the selected entity** (`emit_script_on_selection`), so nothing fills `allScripts` when a scene loads. The player must read scripts from the scene JSON. The editor has the same gap when a project is reopened (§8).
2. **Imported models, textures and sounds are not in the scene.** It holds their ids, names and sizes; the bytes stay in the browser that imported them (`GltfMemoryDir`, `audioManager`). No player can show or play them until they are stored with the project. This is the largest gap that this spec does not close.
3. **`/api/play` sends only the scene keys in `PLAYER_SCENE_KEYS`**. PR 4 adds the game UI and dialogue to it, and PR 5 the music. PR 3 needs nothing new: the scripts are part of each object, and `completionMode` only decides whether the editor lets Play start. It leaves out the `assets` list (#10560), because it holds upload names and AI prompts, and empties `assetRef.assetName` for the same reason. When asset bytes are stored, the player needs a separate list with only an id, a type and an address.
4. **The runner is tied to the editor.** `useScriptRunner.ts` is a React hook that reads the editor store throughout, and `/play` must not import the editor's code (`loadPlayEngine.ts`).

## 3. Goals and limits

**Goals.** A published game runs its scripts, HUD, game UI, dialogue and sound as it does in the editor. A creator's code cannot act as the player, read the player's data, reach the network or freeze the site. This holds in Chrome, Edge, Firefox and Safari.

**Not in this spec.** Storing imported assets; publishing more than one scene; saved games; multiplayer; running published games offline; changing the exports.

## 4. What a hostile game could try

| Attempt | What must stop it |
|---|---|
| Call our API with the player's session: spend tokens, read projects, publish | The code runs on an origin that has no session, and cannot send requests |
| Send data out, or use players as a source of traffic | A policy enforced by the browser: `connect-src 'none'` on the script worker |
| Read or change the page: share links, remix button, a false sign-in form | The code runs in a worker, which has no document, inside a frame of another origin |
| Move the whole tab to another site, open windows, submit forms | The frame's `sandbox` attribute leaves those permissions out |
| Freeze the tab | Loop guards, and a watchdog that can end the worker |
| Break the engine with a huge or deeply nested command | The existing allowlist and payload limits, plus a command cap **outside** the worker. Today's `MAX_COMMANDS_PER_FRAME` is applied inside `scriptWorker.ts`, where an escaped script can skip it by calling `postMessage` itself |
| Use the host page to make a request for it (`forge.ai`, `forge.asset`, `forge.leaderboard`) | The player does not register those channels |
| Leave data for the next game, or read what the last one left (IndexedDB, Cache Storage, private files) | Each game has an origin of its own (§5.4). A worker's policy does not cover storage, so on one shared origin nothing would stop it |
| Talk to another open game (`BroadcastChannel`) | The same |

**What remains.** Two games can share a process of the browser, because their names belong to one site. The host asks browsers to separate them (`Origin-Agent-Cluster`), which is a request and not a promise. Adding the player domain to the [Public Suffix List](https://publicsuffix.org/) would make each game a site of its own; that decision is on #10592. A game can use processor time while it still answers the watchdog. It can draw something misleading inside its own area; the SpawnForge header with the title, creator and Report button stays outside it. Scripts see action states such as `jump`, not raw keys, so text typed elsewhere is out of reach.

`revokeNetworkGlobals()` and name shadowing stay as a second layer. They are not the boundary: `(0).constructor.constructor` defeats shadowing, and the list of names to revoke must be kept complete by hand.

## 5. Where the code runs

### 5.1 Options

| Option | Isolation | Safari | Cost |
|---|---|---|---|
| **A. Same-origin worker**, as in the editor today | None that the browser enforces. An escape that finds one unrevoked network API acts as the signed-in player | Works | Smallest |
| **B. Sandboxed frame** (`sandbox="allow-scripts"`, SEC-2) for scripts only; engine and UI stay on our page | Strong: no origin, no network | **Uncertain.** CI recorded it failing in WebKit, #10550 reports that it now starts, and no real Safari has been tested | `/play`'s own policy must allow `'unsafe-eval'` and the frame's inline script, because the frame inherits it (§5.3) |
| **C. Separate origin** for the whole player, with the script worker locked by its own policy | Strong: another origin without our cookies, and no network for scripts | **Works in the WebKit build tested.** It uses an ordinary worker loaded from an ordinary address, not a `blob:` worker in a frame without an origin | A second domain and a small static host |
| **D. JavaScript interpreter** (a tree walker, or an engine such as QuickJS compiled to WASM) | Strong in principle: scripts get only what we pass in | Should work: it needs only WASM or plain JS. Untested | Slower scripts, a large new part to build and keep correct. `astInterpreter.ts` is an empty scaffold |

### 5.2 Recommendation: C, on a separate registrable domain

Serve the player from a domain that is **not** under `spawnforge.ai`, and show it in a frame on `/play`.

**SpawnForge sets this up once, for all games.** Creators register nothing and configure nothing. They click Publish and share a link on `spawnforge.ai`; the player's domain is only the address of the frame inside that page.

- **Not a subdomain.** `play.spawnforge.ai` is a different origin but the same *site*. Code there could set cookies for all of `spawnforge.ai`, and its requests count as same-site, so `SameSite` cookies would no longer protect our API and sign-in hosts. A separate domain removes both concerns.
- **The whole player, not only scripts.** The engine, UI, dialogue and sound all handle a stranger's data. Moving them together keeps `/play`'s policy as strict as it is now, and avoids sending every tick between origins.
- **One name for each game.** The player's domain is only a base. Each game runs on `https://<label>.<player domain>`, because storage and `BroadcastChannel` belong to an origin, and an escaped script reaches them whatever its policy says. Measured in all three engines: on one shared origin the next game finds what the last one left and hears it; on two names it does not. The names are one *site*, so they could still share cookies. The player sets none, a script in a worker cannot, and the host sets none.
- **Safari gets the same protection as other browsers.** With option B, a Safari version that refuses the worker cannot run scripts at all, so every scripted game fails there. Option C does not depend on that behaviour.

**Owner decision needed:** register the domain. Until then PR 1 can be built and tested on one machine, with the site on `127.0.0.1` and each game on a name under `localhost`, which all three engines send to the machine itself. Two ports of one host are not enough: they share cookies and count as the same site. This spec calls the base `PLAYER_ORIGIN`.

What each option means for a player on Safari: with A the game runs but nothing the browser enforces protects them; with B it runs or fails depending on their Safari version; with C it runs with the same protection as in Chrome; with D it should run, more slowly.

### 5.3 What was measured

On 2026-12-22, on Windows 11, with Playwright's Chromium 159, Firefox 159 and WebKit 27.2 (revisions 2388 and 2405). These are Playwright builds, **not Safari**. The test pages were throwaway; PR 1 turns them into a permanent test.

| Check | Chromium | Firefox | WebKit |
|---|---|---|---|
| Repo's sandboxed frame and worker, on a page with the **editor's** policy | Script ran | Script ran | Script ran |
| The same, on a page with `/play`'s **static** policy | Compile refused: no `'unsafe-eval'` | Same | Same |
| The same, on a page with `/play`'s **nonce** policy | Frame never started | Same | Same |
| Separate-origin worker **without** its own policy, escaped `fetch` | Sent (control) | Sent | Sent |
| Separate-origin worker served **with** `connect-src 'none'`, escaped `fetch` | Refused, nothing received | Same | Same |
| The same worker, using `importScripts`, `import()` and a nested worker | Nothing received | Same | Same |
| Frame still answers while its worker is stuck in `for(;;)`, and can call `terminate()` | Yes | Yes | Yes |
| Escaped script finds the IndexedDB and Cache Storage of a game on **the same** origin | Yes (control) | Yes | Yes |
| The same for private files (OPFS) | Yes (control) | Yes | Not available in this build on Windows |
| The same three, of a game on **another name** | Nothing found | Same | Same |
| Escaped script hears a `BroadcastChannel` of an open game on the same origin, and on another name | Yes (control), no | Same | Same |

The first row disagrees with the CI result in SEC-2, which was recorded on Linux, so the WebKit failure is not explained. One lead: the frame revokes the worker's `blob:` address straight after creating the worker, and [WebKit bug 329354](https://bugs.webkit.org/show_bug.cgi?id=329354) (fixed 2026-11-05) describes workers misbehaving in exactly that case. Revoking after the worker's first message is a cheap thing to try for the **editor** under #10550. It is not needed for option C.

### 5.4 Shape

```
spawnforge.ai/play/<user>/<slug>            <label>.<player domain>/<build>/        worker
title, share, remix, report    ──start──>   engine, HUD, UI, dialogue, sound  <──>  creator's scripts
fetches the game               <─status──   no cookies, no API, no stored data      no network, no page
```

- **The label.** `g` and 40 hexadecimal digits of a SHA-256 hash of the owner's id and the slug. Republishing keeps it, and it says nothing readable. The host serves names of this form only.
- **Outer page.** Fetches the game from `/api/play`, waits for `ready` from the frame, and sends it the scene once. It accepts messages only from that frame at that game's exact origin, and only of the known types. Failures arrive as codes, and the words are the page's own. `ready` carries a version, unknown fields are ignored, and a page and player of different versions ask for a reload. `frame-src` in the policy of **every** page gains `https://*.<player domain>`, because the router can enter `/play` from any page without loading a document, as after sign-in. A policy cannot limit this to one level of names; the domain has no address or certificate for deeper ones.
- **Frame element.** `sandbox="allow-scripts allow-same-origin allow-pointer-lock"`, `allow="autoplay; fullscreen; gamepad"`. `allow-same-origin` is safe here, and only here, because the frame's origin is not ours: it keeps its own. No `allow-top-navigation`, `allow-popups`, `allow-forms` or `allow-modals`.
- **Player host.** Static files under a build id, served on every game's name by a Cloudflare Worker and R2 bucket like `infra/engine-cdn`. No API, no secrets, no `Set-Cookie`. Policy: scripts from itself, `'wasm-unsafe-eval'` and the engine CDN; `connect-src` itself and the engine CDN, because the engine is loaded from the same host when no CDN is configured; `img-src` and `media-src` limited to itself, `data:` and `blob:`; `frame-ancestors` our own origins.
- **Script worker.** One self-contained file (`sandbox-worker-loader.cjs` already builds it), served with `default-src 'none'; script-src 'unsafe-eval'; connect-src 'none'; worker-src 'none'; frame-ancestors 'none'`. A worker loaded from an address follows the policy sent with its own file, which is what makes this work. If that header is missing, the player must refuse to run scripts: the worker tries a request at start and reports whether it was blocked.
- **"Click to play" is inside the frame.** Browsers, Safari above all, allow sound only after a click in the frame that plays it.

## 6. Plan

Each PR ships alone. Until PR 3 is on, visitors see what they see today.

### PR 1: Move the player to its own origin

Same behaviour as now, in the new place. Adds the player bundle, its host, the frame, the messages between them, and local and CI setups on two hosts (§5.2).

- Given a published game, when it is opened, then it renders and plays as before, inside a frame whose origin is that game's own name under `PLAYER_ORIGIN`.
- Given two games, when a script of one escapes, then it finds nothing that the other stored and cannot talk to it, and a control on one shared origin does both.
- Given another page of ours, when the router goes from it to `/play` without loading a document, then the game plays.
- Given a readable cookie set on the outer page's host as a control, when code in the frame reads `document.cookie` or calls our API, then it finds no cookie of ours and the frame's policy refuses the request.
- The messages between the page and the frame are written down in one typed module that both sides import: at least `ready`, `start` (scene and title), `status` (loading, playing, ended), `failed` with a reason code, and `stop`.
- Given a message to either side from another origin or of an unknown type, when it arrives, then it is ignored.
- Given another website, when it tries to frame the player, then the browser refuses.
- Given a player host that cannot be reached, when a game is opened, then the visitor sees an error with a retry, not an empty frame.
- Given a deployment, when the site refers to a player build, then that build is already uploaded.
- The checks in §5.3 run in CI on Chromium, Firefox and WebKit, including the control that must send a request. **One manual run on a real Mac or iPhone is recorded in the PR.**

### PR 2: Separate the script runner from the editor

No change in behaviour. Moves the logic of `useScriptRunner.ts` into a plain module that takes the engine, a source of game state and an output for each message type. The editor hook becomes a thin user of it. The merge of `PLAY_TICK_DELTA` into a full frame, and its reset when Play stops or the engine restarts, moves with it: a script that saw only the delta would lose every entity that did not move.

- Given the existing runner, sandbox and allowlist tests, when they run against the new module, then they pass without weaker assertions.
- Given the player's bundle, when it is built, then it contains no editor store, chat or Clerk code, and a test fails if it does.
- Given a scene file, when scripts are read from it, then every enabled script is returned with its entity, malformed entries are skipped, and the size limit applies.

The module is `lib/scripting/scriptRunner.ts`. It gets everything through a `ScriptRunnerHost`: the engine, a worker, the answers to `forge.*` calls, what the game is like, and an output for each kind of message. `editorScriptHost.ts` is the editor's. Dialogue is an optional part of it, because its store brings packages with it; PR 4 decides how the player gets it.

### PR 3: Run scripts, HUD and win message in published games

`main` requires only the check `CI Success`, so the player's tests are part of it (`player-tests` in `ci.yml`, [#10605](https://github.com/Tristan578/project-forge/issues/10605)). They run when a change can affect the player.

Uses PR 1 and PR 2. Passes on ticks, input, collisions, game events, ground contact and raycast answers, and handles camera calls. Behind a switch that turns scripts off for all published games without a deployment: a boolean in the PostHog flag evaluator that already serves the provider kill switches (`lib/flags/posthogFlags.ts`), read by `/api/play` and sent with the game. Call it `published-game-scripts`. The evaluator needs `POSTHOG_PERSONAL_API_KEY` and `NEXT_PUBLIC_POSTHOG_KEY`, and answers with the caller's default when they are missing, the flag is unknown or nothing is cached, so the default must be **off**. A change takes effect within 30 seconds. An "on" that is more than 3 minutes old and cannot be read again counts as off. Games that are already open keep running.

- Given a game whose script moves an entity when `jump` is pressed, when a signed-out visitor plays it, then the entity moves.
- Given a script that calls `forge.game.win()` or shows HUD text, when it runs, then the visitor sees the same message and text as in the editor.
- Given a script that escapes the name shadowing, when it uses `fetch`, `WebSocket`, `import()`, `importScripts` or a nested worker, then no request leaves the browser, **with `revokeNetworkGlobals()` disabled for the test**, on all three engines.
- Given a script that never returns, when the watchdog fires, then the game stops with a message, and the page's header still works.
- Given a script that calls `forge.ai`, `forge.asset`, `forge.leaderboard` or `forge.multiplayer`, when it runs, then the call fails with a reason, and no request is made.
- Given a script that posts messages to the page directly, when it sends more commands than one frame allows or a command outside the allowlist, then the extra ones are dropped on the page's side.
- Given a worker file served without its policy, when a game starts, then its scripts do not run and the failure is reported.
- Given the switch is off, when a scripted game is opened, then it behaves as it does today.
- `CLAUDE.md` (SEC-2) and `docs/capability-matrix.md`, which already say that published games run scripts, are made accurate in this PR.

How it works: `src/player/playedGame.ts` is the player's `GameSessionHost` (section 3 of `2026-12-23-published-game-ui.md`). The worker checks its own policy first (`policyProbe.ts`), with `data:` addresses, so that being offline does not look like being locked in, and names the exact policy that refused them, because a weaker one can refuse `data:` too. It gets no script until it has. It loads together with the engine, and the engine plays only when it is ready, so a slow connection does not count as a script that hangs. When scripts stop answering, send messages without end, restart the game again and again, or may not run, the player stops the engine and says so over the game, with "Play again"; the page's header stays. `forge.scene.restart()` starts the game again, `forge.scene.load()`, dialogue, sound, sprite animation, `forge.i18n` texts and the services of ours do nothing yet, or fail with a reason in the browser's console.

### PR 4: Game UI and dialogue

Needs PR #10558 and #10562. Reads both from the scene through the validating readers those changes add, and draws them with the editor's components, freed from the editor store.

- Given a game with UI screens, when it is played, then the screens that start visible are visible, bound values update, and buttons do what they do in the editor.
- Given a game with dialogue, when a script starts it, then the text and choices appear, choices work by mouse, touch and keyboard, and conditions behave as in the editor.
- Given malformed UI or dialogue, when the game loads, then the usable parts appear and the game still starts.
- Given UI text or styles that contain HTML, `url(...)` or a remote address, when they are drawn, then no markup is inserted and no request is made.

### PR 5: Sound

Drives `audioManager` from `AUDIO_PLAYBACK` in the player. **Blocked on storing imported sounds with the project** (§2.1), which needs its own issue.

- Given a game with stored sounds, when a script or component plays one, then it is heard after the visitor's click, on Chromium, Firefox and WebKit.
- Given a sound whose file is missing, when it should play, then the game continues and the missing sound is reported.
- Given a hidden tab, when the visitor leaves it, then the sound pauses and resumes on return.

### Order

PR 1 and PR 2 can be built at the same time, except that PR 2's check of the player's bundle needs the bundle from PR 1. PR 3 needs both. PR 4 and PR 5 need PR 3, and are independent of each other. **PR 3 is the point where most published games become playable.**

## 7. Tests that must exist

- A browser test of the whole path: publish a reference game with a script, HUD, UI and dialogue, open it signed out, and finish it.
- The same input trace run in the editor and in the player ends with the same score and win state (`lib/playtest` already replays traces).
- The isolation tests from PR 1 and PR 3, on three engines, each with a control that shows the test can detect a leak.

## 8. Problems found while writing this

1. **Scripts in a reopened project do not run in the editor's Play mode until their entity is selected** (§2.1, from the code; not reproduced in a browser). Being fixed on its own in #10563, so that PR 2 changes no behaviour.
2. **The ZIP, PWA and embed exports contain no game UI.** Only the single-file export includes it (#9883).
3. **Publishing covers only the open scene.** `forge.scene.load()` cannot work in a published game until every scene is published. PR 3 must make it fail with a reason.
4. **The leaderboard API needs sign-in** although its design is anonymous. Opening it is a separate decision, because it accepts writes.
5. **The engine CDN that runs today refuses other sites.** On 2026-12-22 `engine.spawnforge.ai` answered `Access-Control-Allow-Origin` with one of our own addresses only, although `infra/engine-cdn/worker.js` answers `*`. A player on its own domain cannot load the engine until that is changed. The upload in PR 1 checks for it, and `docs/operations/player-host.md` says what to do.
