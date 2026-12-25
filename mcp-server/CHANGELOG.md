# @project-forge/mcp-server

## 0.5.0

### Minor Changes

- [#10725](https://github.com/Tristan578/project-forge/pull/10725) [`ddbf026`](https://github.com/Tristan578/project-forge/commit/ddbf02640b56d82a8a90e372321e118c8048b894) Thanks [@Tristan578](https://github.com/Tristan578)! - The assistant does what you ask of it in many places where nothing happened, or where the wrong object changed.
  
  - "Move it to 3, 1, 0", "turn it by 90 degrees" and "make it bigger" work. The editor refused the way the assistant sends them.
  - "Make it rougher", "blur the background", "raise the camera", "a brighter sky" and "put it second in the list" take effect. The assistant was told that they had.
  - "Make the tree green" changes only the colour of the tree, also when another object is selected. It used to give the tree the other values of the selected object. This holds for materials, lights and particle effects, and styles no longer reset the materials of a scene.
  - The assistant can read the physics, joint, particles and animation of any object, not only of the selected one, and is told when an object has none.
  - Ambient occlusion, depth of field and motion blur can be turned off again.
  - The sliders of the particle inspector work.
  - Forces push objects while the game plays, and the assistant is told when an object has no physics.
  - Adaptive music, scene transitions, UI screen transitions and 2D camera limits can be set up as described.
  - While the editor tab is in the background, the assistant says that a change shows once you come back, and no longer that it failed.
  - Replacing the model of an object asks for your approval first.
  - A physics change to an object without physics is refused with the reason. It was reported as done and changed nothing.
  
  A value that a tool does not know is now named in the answer to the assistant instead of being dropped without a word. Tests run every tool with a call as published, and look for values of another object.
  
  A tool that is asked to change an object that does not exist says so, for every tool that names an object. Many of them reported that all went well.

### Patch Changes

- [#10443](https://github.com/Tristan578/project-forge/pull/10443) [`bad0e19`](https://github.com/Tristan578/project-forge/commit/bad0e19026e71dae8188242adbe7c648f3c0406a) Thanks [@Tristan578](https://github.com/Tristan578)! - Routine dependency refresh, rolled into one change: hono 4.13.16, @hono/node-server 2.1.6, qs 6.17.1, fast-uri 3.1.9 and ip-address 10.7.6 (all transitive, through the MCP SDK and its HTTP stack). The engine picks up serde_json 1.0.154, uuid 1.29.0 and enumset 1.1.15, and CI moves to actions/setup-node 7.1.0, actions/upload-artifact 7.0.2 and chromaui/action 18.11.0. Nothing in the editor, published games or the docs site looks or behaves differently.

- [#10437](https://github.com/Tristan578/project-forge/pull/10437) [`35df603`](https://github.com/Tristan578/project-forge/commit/35df603e1285339cc8ed3f533aded61c1ed0a3ff) Thanks [@dependabot](https://github.com/apps/dependabot)! - Routine minor and patch refresh of 50 of the 51 npm dependencies in the Dependabot group, including React 19.3.1, Sentry 11.10.0, the AI SDK (ai 7.0.159 with its @ai-sdk providers), Clerk 7.9.23, the MCP SDK 1.32.2, Playwright 1.64.1, PGlite 0.5.14 and Storybook 10.6.5. No change to how the editor, published games or the docs site look or behave is intended, and the E2E and accessibility suites pass on every browser; the editor's panel library (dockview-react 8.3 to 8.8) and the docs UI (fumadocs-ui 16.15 to 16.17) are the bumps most likely to show one.
  
  Follow-up fixes so the bump passes CI: the lockfile now hoists Playwright and PGlite to the root again (Dependabot left two Playwright copies, which broke type-checking and `next build`, and left PGlite where drizzle-orm could not resolve it in the database tests). Sentry 11.10 adds an `mcp` data class that defaults on, so all three Sentry configs now opt out of it like every other class. MCP SDK 1.32 fixed the transport typing gap, so the two `as Transport` casts in the MCP server's HTTP transport and their pinning test are gone ([#10278](https://github.com/Tristan578/project-forge/issues/10278)). `@axe-core/playwright` stays at 4.13.0: 4.14 turns on axe's `label-content-name-mismatch` rule, which flags every expanded scene-hierarchy row because a nested tree item's visible text includes its children's names. That needs its own decision, not a rider on a dependency bump.

- [#10524](https://github.com/Tristan578/project-forge/pull/10524) [`0f86db0`](https://github.com/Tristan578/project-forge/commit/0f86db062a8a78c7bcb675f191b67e8a77cdc7af) Thanks [@Tristan578](https://github.com/Tristan578)! - Routine minor and patch refresh of the npm dependencies in the Dependabot group (Sentry 11.20, the AI SDK providers, AWS SDK, PGlite 0.6, Storybook 10.6.9, Vitest 5.1, Tailwind 4.3.5, Next 16.4.6, lucide-react, posthog-js, fumadocs and others). Stripe, Clerk and Playwright are deliberately held at their current versions and move in their own PRs, because each needs a coordinated code or override change. The Dependabot minor-and-patch group now excludes those three families so they arrive separately. No change to how the editor, published games or the docs site look or behave is intended.

- [#10320](https://github.com/Tristan578/project-forge/pull/10320) [`e6d5842`](https://github.com/Tristan578/project-forge/commit/e6d5842de89b5119c31947acd439297bb613a5f0) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update fast-uri to 3.1.8, a security release that fixes inconsistent host case normalization via percent-encoded octets (GHSA-hrr3-gc8f-f4qj, medium severity). fast-uri is a dependency of the ajv JSON Schema validator: the MCP server gets it through the MCP SDK, and the editor gets it through ajv in the build tooling (the Sentry webpack plugin) and in its own test tooling.

- [#10798](https://github.com/Tristan578/project-forge/pull/10798) [`9ebb0d0`](https://github.com/Tristan578/project-forge/commit/9ebb0d07d6f6345a2387c7f3f3f4b4ab6f7738b5) Thanks [@Tristan578](https://github.com/Tristan578)! - "Modify Game" works, on every plan with AI, and on the desktop too: open it from the list of panels.
  
  - It could not read the answer of the AI, and it asked for commands that do not exist. Its changes now run as the tools of the assistant do, so each object keeps its other values.
  - It works in large scenes, and the AI sees the current values, so "faster" starts from the speed that is there.
  - Before you apply a plan, it says in plain words what each step does, and names what will be deleted and what it cannot change. With "Selected", nothing else is touched, and with nothing selected it asks you to select something.
  - Afterwards it says which changes were not made, and why. "Try again" keeps what you typed.
  - Scripts are not changed here. Ask in the chat, which shows you the code first.
  
  The assistant can also set up an input axis with a key for each direction.

- [#10309](https://github.com/Tristan578/project-forge/pull/10309) [`842b6cd`](https://github.com/Tristan578/project-forge/commit/842b6cddcd9ca9f33a9a08eadaa53169b360975d) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update runtime dependencies for AI providers, authentication, storage, rate limiting, analytics, the database client, the MCP SDK, and documentation. Refresh related development and test tooling. Raise the shared Clerk authentication library (`@clerk/shared`) to 4.36.0, the minimum the updated Clerk packages require.

- [#10317](https://github.com/Tristan578/project-forge/pull/10317) [`1d7c156`](https://github.com/Tristan578/project-forge/commit/1d7c156fe2578276e6ec759fcf1430291d9d7f28) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update ip-address from 10.4.0 to 10.7.3, which clears four moderate advisories: GHSA-rpw4-54j3-4h4q (`isLinkLocal()` matched only fe80::/64, not fe80::/10), GHSA-2vr4-cq9g-pvrc (the NAT64 local-use range was not classified), GHSA-j6r3-76f7-8jcv (subnet checks compared addresses of different families) and GHSA-h3mg-xc3c-68pw (the `Address6` parser built a diagnostic proportional to the input with no length bound). The 10.5–10.7 releases in between also add API (`isGlobal`, `offset`, `nextNetwork` and others) without removing any. The MCP server pulls ip-address in only through the MCP SDK's express-rate-limit dependency, which calls `new Address6()`, `is4()`/`to4()` and `networkForm()`. express-rate-limit is used only by the SDK's OAuth handlers, which the MCP server does not import, so this clears the audit advisories for the installed tree without changing what the server runs.

- [#10369](https://github.com/Tristan578/project-forge/pull/10369) [`44ed744`](https://github.com/Tristan578/project-forge/commit/44ed744b33113b2732d821277da77ed277589124) Thanks [@Tristan578](https://github.com/Tristan578)! - Runtime input replay now runs on a pinned simulation clock, can be paused, resumed and cancelled, and is available to the in-app AI.
  
  When you replay recorded input in the Playtest panel, the engine's clock is pinned for the duration of the replay: every rendered frame advances the game by exactly one tick (60 per second by default), so the same recording produces the same result whether the editor is running at 15 or 144 frames per second. The clock is released again when the replay finishes, is cancelled, or fails — and stopping Play releases a pin that was in force while playing (a pin made in Edit mode stays until it is unpinned). If the engine cannot pin its clock the replay refuses to run instead of reporting a result that could not be trusted, and the result shows whether the clock was pinned. If the engine declines to release the clock after a finished replay, the verdict still stands and the panel says the clock could not be released.
  
  The Replay button now shows a progress line while a replay runs, with Pause, Resume and Cancel. Pausing releases every key the replay was holding and pauses the game at that tick; resuming picks up the recording where it stopped; cancelling releases the keys, leaves the game running, and records no verdict. Only one replay can run at a time — Record, Replay and Run Playtest wait for a replay started anywhere else, including by the chat assistant — and leaving Play mode cancels whichever replay is in flight, whether it was started by the Replay button, by Run Playtest, or by the assistant. Pause and Resume in the editor toolbar now do the same: the replay cannot follow a pause it did not make, and a resume it did not make would run the game ahead of the recording, so the replay is cancelled, its keys are released, the clock is unpinned, the game is left in the state the toolbar chose (a paused game stays paused), and the panel says which control cancelled it. Screen readers hear each change of state at once and the tick position about once a second rather than on every frame.
  
  The AI gameplay bot can now play the running game instead of only rating it: with Play active and the player entity selected, Run Playtest also turns the bot's plan into a recording and replays it through the engine, showing a runtime verdict next to the heuristic report. The chat assistant has a new `replay_input_trace` tool that does the same thing from a recorded trace or a bot strategy; it is refused outside Play mode with the same rule the panel applies. Two engine commands, `pin_frame_rate` and `unpin_frame_rate`, expose the clock pin to agents: `hz` is a rate in ticks per second, 4 to 240 (4 Hz is the floor because the engine clamps any longer step to 250 ms), and the tools report the engine's own answer instead of assuming success.
  
  A game component added in the same engine frame as its entity's spawn is no longer dropped. Spawning is deferred inside the engine, so an `add_game_component` (or a physics or transform update) issued before the next frame could not find its entity and was discarded without a word; the editor's own pipeline happened to wait for the spawn first, which is why this went unnoticed. The engine now carries such a request forward for up to three frames and logs the ones it has to give up on, so a character controller added right after `spawn_entity` takes effect.
  
  The record/replay check against the real engine (`e2e/engine/inputReplay.spec.ts`) is now part of the required per-PR engine gate, including a pause, cancel and restart scenario that must land within 0.01 world units of an uninterrupted run, and its timing limits are asserted on the median of five samples.
  
  The AI bot's runtime verdict now checks that the player moved and no longer requires a collectible to be collected (the bot's plan does not aim for one), while a manual Replay, the chat tool's recorded-trace replay and the E2E gate still do; the number of collectibles collected is still reported. A leftward bot move in a scene that binds only a digital `move_right` no longer presses right — it is left unbound until the scene binds `move_left` or a signed axis. And a key release the browser refuses no longer loses track of the held keys, so the cleanup after a failed or cancelled replay releases them (or names the ones it could not).
  
  In a scene that also binds a second player, the bot's replay now reads only the primary player's bindings — the ones the game's character controller answers — so a second player's binding of the same name can no longer make a leftward bot move press the wrong key. The `replay_input_trace` tool's description now says that a strategy run checks movement only and reports the collectible count without asserting it.

- [#10373](https://github.com/Tristan578/project-forge/pull/10373) [`9f15ad7`](https://github.com/Tristan578/project-forge/commit/9f15ad794bbc985b0689c32af7cdf0fade9e1c7e) Thanks [@Tristan578](https://github.com/Tristan578)! - Update three dependencies to their patched releases so the npm audit gate passes again. All three patched versions sit inside the ranges the manifests already declare, so this is a lockfile-only change with no application code changes.
  
  - `sharp`, the image-optimisation backend Next.js uses for image handling (installed as a root development dependency and reached by Next.js through its optional dependencies), moves from 0.35.4 to 0.35.5 with libvips 1.3.4. This fixes GHSA-wq5f-xc86-pv6w, a vulnerability in the librsvg library inside sharp's platform binaries (CVE-2026-96889).
  - `@modelcontextprotocol/sdk` moves from 1.30.1 to 1.32.0. This fixes GHSA-6qxp-vccf-f47h, where the SDK's OAuth client could send credentials to an authorization server chosen by the MCP server. The SpawnForge MCP server imports only the SDK's server, transport, types and validation modules, never its OAuth client, so nothing it runs changes.
  - `shell-quote`, a development-only dependency reached through `@changesets/cli` and its `launch-editor` helper, moves from 1.10.0 to 1.12.0, fixing a command-injection advisory. It never ships in a build.

- [#10512](https://github.com/Tristan578/project-forge/pull/10512) [`f25d4ba`](https://github.com/Tristan578/project-forge/commit/f25d4ba98bf86d2d329429c06013518b9525fce0) Thanks [@Tristan578](https://github.com/Tristan578)! - Five 2D skeleton tools now accept the parameters the MCP manifest publishes, so the AI assistant and MCP clients can use them as documented.
  
  - `add_bone2d` takes `boneName`. The manifest said `name`, which the editor rejected.
  - `create_skeletal_animation2d` takes `animName` and honours `duration` (default 1 second). The manifest said `name`, which the editor rejected, and the requested duration was ignored. The never-read `tracks` parameter is gone; add keyframes with `add_keyframe2d`.
  - `add_keyframe2d` takes `time` in seconds, as documented, and keeps the requested `easing`. The editor used to demand an undocumented `frame` index, so every documented call failed.
  - `update_bone2d` now applies `scale`, which it used to drop while reporting success.
  - `play_skeletal_animation2d` no longer lists `loop`, `speed` and `crossfade`, which it never applied.
  - `create_ik_chain2d` now lists `chainName`, the alias for `name` it already accepted.
  - `add_keyframe2d` and `update_bone2d` now report an error for an animation or bone name that does not exist, instead of reporting success without changing anything.
  - `create_ik_chain2d` now requires only `entityId` in its published schema, so MCP clients can send `chainName` instead of `name`, or `startBone` and `endBone` instead of `bones`. The editor still checks that one of each pair is present.
  
  Skeletal animations made through the AI assistant or MCP are now saved with the project. `create_skeletal_animation2d` and `add_keyframe2d` used to change only the editor's in-memory copy, so a saved and reopened project lost them; they now go to the engine, which is what a save writes. The engine holds one skeletal animation per entity, so creating a new one replaces the old one, and the tool says which one it replaced. On load, the engine reports each restored animation back to the editor, so the inspector and the assistant see it again. `play_skeletal_animation2d` now plays the 2D skeletal animation; it used to send the 3D animation command, which did nothing for a 2D rig.

- [#10353](https://github.com/Tristan578/project-forge/pull/10353) [`a1d7180`](https://github.com/Tristan578/project-forge/commit/a1d7180a99e07153001c30a0ceb94545098fd074) Thanks [@Tristan578](https://github.com/Tristan578)! - Update two transitive dependencies to their patched releases so the npm audit gate passes again: `source-map-js` from 1.2.1 to 1.2.2 (GHSA-68fv-2mgg-jv7q, an event-loop denial of service through indexed source-map section offsets; reached through postcss in the web and docs builds) and `proxy-addr` from 2.0.7 to 2.0.8 (GHSA-jqcg-44mw-7w3h, IP spoofing through an IPv4-mapped IPv6 trust subnet; reached through express in the MCP server). Both bumps stay inside the ranges postcss and express already declare, so this is a lockfile-only change: no `package.json` range moves, nothing else in the tree resolves differently, and no application code changes. The only runtime change is the two patches themselves. `source-map-js` runs in the Tailwind/PostCSS build step and never ships in a bundle; `proxy-addr` is reached only through the MCP SDK's express dependency, whose OAuth router the MCP server does not import, so neither patched code path is exercised by first-party code.

## 0.4.0

### Minor Changes

- [#10201](https://github.com/Tristan578/project-forge/pull/10201) [`689ac8d`](https://github.com/Tristan578/project-forge/commit/689ac8d7fb12cafdbbcdd295b74e90dbc562a906) Thanks [@Tristan578](https://github.com/Tristan578)! - Choose how a game counts as complete: Win, Endless, Sandbox or Narrative. Set it from the new Completion mode picker in Scene Settings (keyboard-accessible, with its own Undo and Redo), ask the in-app AI (`set_completion_mode`), or describe a sandbox, endless or story game when generating one. Only Win requires a win condition before Play and generated-game verification pass. A win condition the scene does have is still checked in every mode. Generated games no longer get an invented goal when their brief is Endless, Sandbox or Narrative.
  
  The mode is saved with the scene: `.forge` download, auto-save, cloud save, scene switching and checkpoints all carry it, and reopening restores it. Scenes saved before this change have no mode and still open as Win, with the same Play check as before.
  
  Completion-mode controls follow the active theme and use shared native radio controls with full-option touch targets. AI undo/redo can target completion-mode history explicitly.

- [#10199](https://github.com/Tristan578/project-forge/pull/10199) [`aaee823`](https://github.com/Tristan578/project-forge/commit/aaee8231c08bd9712baefe895a633d1cb7ab0335) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a timed, manifest-pinned performance report. The profiler's new Timed capture section and the in-app AI (`capture_performance_report`, `get_performance_report`, `compare_performance_reports`, `set_performance_baseline`, `cancel_performance_capture`) share one implementation: a 10 s warm-up and 60 s capture produce p50/p95/p99 frame time, first-interactive time and memory availability, pinned to the build, fixture checksum, exact browser version, GPU, backend, viewport and cache state, and judged against the versioned `desktop@1` budgets (p95 frame time at most 16.7 ms, cold first interactive at most 5 s). Anything the browser cannot measure is reported as unknown and never passes a budget. A comparison against a baseline from a different browser version or fixture is flagged incompatible instead of claiming an improvement. Reports download as JSON with raw samples.
  
  The performance profiler overlay now follows the editor theme instead of staying dark in every theme. It is built from the shared design-library controls, and its buttons, inputs and selects are 44px tall on mobile.
  
  Two pinned fixtures (`perf-2d@1`, `perf-3d@1`) and a dormant harness in every exported game (`?forgePerf=1`) let the same report be captured on an exported game.
  
  Exported games now send a scene load the engine accepts: the exporters sent `load_scene` as a JSON string immediately after `init_engine`, which the engine refused. They now send `{ json }` once the engine accepts commands, switch 2D projects to the 2D camera so sprites render, and send `set_quality` as an object. The runtime engine build still does not apply scene loads, so an export that carries it shows the default scene until [#10195](https://github.com/Tristan578/project-forge/issues/10195) is fixed; `/play` and exported script commands still send string payloads ([#10196](https://github.com/Tristan578/project-forge/issues/10196)). The profiler no longer reports 0 MB of memory when the browser does not expose the JS heap.

### Patch Changes

- [#10232](https://github.com/Tristan578/project-forge/pull/10232) [`33116b2`](https://github.com/Tristan578/project-forge/commit/33116b25de2fe3f65b42720ffb278d2f10808b7d) Thanks [@Tristan578](https://github.com/Tristan578)! - Enable `exactOptionalPropertyTypes` in the three small TypeScript workspaces ([#7592](https://github.com/Tristan578/project-forge/issues/7592)).
  
  `apps/docs`, `mcp-server` and `packages/ui` now distinguish an omitted optional property from one set to `undefined`. The handful of sites that relied on the old equivalence build their objects and JSX props with conditional spread instead, so no serialized output gains a literal `undefined` key. The stateless MCP HTTP transport drops its explicit `sessionIdGenerator: undefined` (the SDK gates stateless mode on the option being falsy, so an absent key is identical). No runtime behaviour changes. `web` is not touched: it measures 320 errors across 165 files and is tracked separately.

- [#10137](https://github.com/Tristan578/project-forge/pull/10137) [`7f4653b`](https://github.com/Tristan578/project-forge/commit/7f4653b46a0a10d16ec4b80095c7321a7c506540) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update runtime dependencies for AI providers, authentication, storage, monitoring, validation, and documentation. Refresh related development and test tooling.

## 0.3.0

### Minor Changes

- [#9665](https://github.com/Tristan578/project-forge/pull/9665) [`5c8e36c`](https://github.com/Tristan578/project-forge/commit/5c8e36c956c23356d81a5670a6a75567d83918f8) Thanks [@Tristan578](https://github.com/Tristan578)! - The MCP server can finally reach the editor: a loopback relay (`npm run relay` in `mcp-server`) sits between the server and an editor tab opened with `?mcp=<token>`, so the 351 MCP tools execute against the live editor instead of failing with "Not connected". The bridge is opt-in per tab, off in production builds, refuses commands that spend tokens, export or publish, and the server stops retrying a dead URL forever.

## 0.2.3

### Patch Changes

- [#9420](https://github.com/Tristan578/project-forge/pull/9420) [`d7bb9f3`](https://github.com/Tristan578/project-forge/commit/d7bb9f3123801d2ffe73b6b4411d81f1fecc5aed) Thanks [@Tristan578](https://github.com/Tristan578)! - Allow validated MCP HTTP rate-limit overrides while retaining safe production defaults.

- [#9408](https://github.com/Tristan578/project-forge/pull/9408) [`74ea49f`](https://github.com/Tristan578/project-forge/commit/74ea49f6f98358fccf026fe382b973f54b5197a1) Thanks [@Tristan578](https://github.com/Tristan578)! - Make the manifest category snapshot guard detect unexpected category drift.

## 0.2.2

### Patch Changes

- [#9089](https://github.com/Tristan578/project-forge/pull/9089) [`06c5e97`](https://github.com/Tristan578/project-forge/commit/06c5e97daf271b33967b19aaba0128ece04eff49) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps): bump the `hono` security-pin override 4.12.31→4.13.0 ([#9089](https://github.com/Tristan578/project-forge/issues/9089))

  Same shape as [#8995](https://github.com/Tristan578/project-forge/issues/8995): Dependabot's bump only edited the root `package.json` override, and npm does not re-resolve an already-pinned transitive when only its override value changes — so the bump shipped as a silent no-op with the lockfile still on 4.12.31 while Lockfile Sync stayed green (an override-forced package is a documented blind spot of that gate's `npm ls` stage). Relocked on Node 24 via `npm update hono --package-lock-only`; only the `hono` version/resolved/integrity lines changed, and the integrity matches the registry. `hono` reaches the tree through `@modelcontextprotocol/sdk` (mcp-server) and is a peer of `@hono/node-server`.

- [#9100](https://github.com/Tristan578/project-forge/pull/9100) [`fcf39f3`](https://github.com/Tristan578/project-forge/commit/fcf39f3c4678e2b709978b7af2254ab571e5e991) Thanks [@Tristan578](https://github.com/Tristan578)! - chore(deps): relock `nanoid`, `js-yaml` and `dompurify` to clear three published advisories ([#9099](https://github.com/Tristan578/project-forge/issues/9099))

  The `npm audit` gate was red on all three audited workspaces (`.`, `web`, `mcp-server`):

  - **GHSA-2v37-7h3g-55p8** (high) — `nanoid`: a custom generator can loop indefinitely when `size` is zero. `3.3.16` → `3.3.18`.
  - **GHSA-5p4m-2wfm-xmqj** (high) — `js-yaml`: quadratic CPU consumption resolving `!!omap`. `4.3.0` → `4.3.1` at the root, and the two nested `3.15.0` copies (under `gray-matter/` and `read-yaml-file/`) → `3.15.1`. A root-only bump would have left both nested copies vulnerable.
  - **GHSA-55q2-fjhq-7xh7** (moderate) — `dompurify`: an `IN_PLACE` hook removal leaves a detached subtree executable (XSS). The existing root override was pinned `>=3.4.12`, one patch short of the fix, so it actively held the vulnerable version in place; tightened to `>=3.4.13` and relocked to `3.4.13`.

  Every fix was already published, so no `ALLOWED_ADVISORIES` waiver was added — the allowlist stays empty, which is its correct steady state.

  Relocked on the pinned Node 24 toolchain with a scoped `npm update … --package-lock-only`. The committed lockfile carries exactly five changed nodes (`version`/`resolved`/`integrity` only) with zero nodes added or removed; the `libc` metadata that `npm update` strips from 34 Linux-only optional native nodes was restored so the file round-trips through `npm install --package-lock-only` unchanged.

## 0.2.1

### Patch Changes

- [#8995](https://github.com/Tristan578/project-forge/pull/8995) [`7371343`](https://github.com/Tristan578/project-forge/commit/7371343a8c7ac2e5052b0c585d4ea89fca4e9e30) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps): bump the `hono` security-pin override 4.12.26→4.12.31 ([#8995](https://github.com/Tristan578/project-forge/issues/8995))

  Dependabot's bump only edited the root `package.json` override; npm does not re-resolve an already-pinned transitive when only its override changes, so the lockfile kept `hono` at 4.12.26 while Lockfile Sync stayed green (same class as the `@clerk/shared` case in [#8964](https://github.com/Tristan578/project-forge/issues/8964)). Relocked on Node 24 via `npm update hono --package-lock-only` — only the `hono` version/resolved/integrity lines changed, regen verified byte-stable. `hono` reaches the tree through `@modelcontextprotocol/sdk` (mcp-server).

- [#9003](https://github.com/Tristan578/project-forge/pull/9003) [`983d0b5`](https://github.com/Tristan578/project-forge/commit/983d0b5d1efeef1cef925eb028c05e2d28e8165f) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(security): remediate all 10 open Dependabot alerts + the CodeQL alert, and add a scheduled gate so alert debt can't silently accumulate again (PF-1000)

  - **next 16.2.10 → 16.2.11** (`web`): clears 9 Dependabot alerts — SSRF (GHSA-89xv-2m56-2m9x, GHSA-p9j2-gv94-2wf4), middleware bypass (GHSA-6gpp-xcg3-4w24), DoS (GHSA-m99w-x7hq-7vfj), plus mediums.
  - **@hono/node-server override ^1.19.13 → ^2.0.5** (mcp-server, transitive via `@modelcontextprotocol/sdk`): clears GHSA-frvp-7c67-39w9 (Windows serve-static path traversal). The SDK only imports `getRequestListener`, which v2 retains with dual ESM/CJS exports; peer `hono ^4` is satisfied by the pinned 4.12.31. Relock required deleting the stale SDK subtree lock nodes first — npm neither re-resolves an already-pinned transitive on an override change, nor (after deleting only the package's own node) re-adds it.
  - **tools/agentic-sync/sync.mjs**: CodeQL js/incomplete-multi-character-sanitization — comment stripping now runs to a fixed point, so spliced-together bytes (`<!<!-- x -->--`) can no longer smuggle a live `<!-- AGENTIC-SYNC:END -->` sentinel through a single-pass replace.
  - **New scheduled gate** (`scripts/check-security-alerts.sh` + `.github/workflows/security-alerts.yml`): daily + on-demand check that fails while any open Dependabot or code-scanning alert exists (GHSA allowlist mirrors the npm-audit gate's two dev-only esbuild waivers; fails closed on tooling errors). Scheduled rather than PR-blocking because repo-level alerts only close after the fixing PR merges.

## 0.2.0

### Minor Changes

- [#8163](https://github.com/Tristan578/project-forge/pull/8163) [`d9e0f22`](https://github.com/Tristan578/project-forge/commit/d9e0f22dddde2b733f0792ffef1077fa6932306b) Thanks [@Tristan578](https://github.com/Tristan578)! - Adopt Changesets for automated versioning, changelog generation, and release management across the monorepo.

- [#8512](https://github.com/Tristan578/project-forge/pull/8512) [`878d835`](https://github.com/Tristan578/project-forge/commit/878d835272ca2c9c8b37607022bde8b4c23359f9) Thanks [@Tristan578](https://github.com/Tristan578)! - Add Streamable HTTP transport (MCP spec 2025-11-25) alongside the existing stdio transport. Enable with `MCP_TRANSPORT=http` and a Bearer token in `MCP_HTTP_TOKEN`. Supports both stateful (SDK-managed sessions) and stateless (`MCP_HTTP_STATELESS=1`, fresh transport per request) modes, per-IP rate limiting (Upstash with in-memory fallback), an unauthenticated `/health` probe, and a 4MB request body cap.

### Patch Changes

- [#8672](https://github.com/Tristan578/project-forge/pull/8672) [`a195378`](https://github.com/Tristan578/project-forge/commit/a1953783e5f81b465b16028eb37638743ec98803) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(ci): align the Node runtime version across the whole monorepo on the canonical major 24.

  The Node version was declared in many drifting places — `.node-version` (24, used by Vercel) disagreed with `.nvmrc` (20), with `engines.node` (`>=20 <25`), and with 31 hardcoded `node-version: 20` inputs to `actions/setup-node` across every GitHub workflow. CI therefore ran on Node 20 while Vercel built on Node 24, the "green in CI, broken on Vercel" footgun (PF-841, [#8665](https://github.com/Tristan578/project-forge/issues/8665)).

  - `.node-version` is now the single source of truth; every `actions/setup-node` step reads it via `node-version-file: .node-version` instead of a hardcoded literal, so there is exactly one place to bump.
  - `.nvmrc` and `engines.node` (`>=24 <25`) now agree, and the previously engines-less workspaces (`apps/docs`, `apps/design`, `packages/ui`) declare `engines.node`.
  - Dropped the now-obsolete `dependabot.yml` ignore that blocked `portless >=0.13.1` "until we adopt Node 24" — that condition is satisfied.
  - A node-environment vitest guard (`web/src/lib/config/__tests__/nodeVersionConsistency.test.ts`) fails CI if any of these sources drift apart again.

- [#8524](https://github.com/Tristan578/project-forge/pull/8524) [`b466682`](https://github.com/Tristan578/project-forge/commit/b466682d288d2d38d6da3fdece83428d5e4bb486) Thanks [@Tristan578](https://github.com/Tristan578)! - Replace the bearer-token regex in the MCP HTTP transport with a safe slice/trim parser. The previous `/^Bearer\s+(.+)$/i` pattern was a polynomial-ReDoS vector (CodeQL js/polynomial-redos [#59](https://github.com/Tristan578/project-forge/issues/59)) against attacker-controlled `Authorization` headers with long whitespace runs. The new parser runs in linear time.

- [#8406](https://github.com/Tristan578/project-forge/pull/8406) [`3e06d90`](https://github.com/Tristan578/project-forge/commit/3e06d90d8ca347196c4fa334176b1c1c0141b79b) Thanks [@Tristan578](https://github.com/Tristan578)! - Migrate MCP tool registration to non-deprecated registerTool API with ToolAnnotations for better tool discovery

- [#8787](https://github.com/Tristan578/project-forge/pull/8787) [`e971336`](https://github.com/Tristan578/project-forge/commit/e971336c18463d247b027d6db9f4a0be74052e3e) Thanks [@Tristan578](https://github.com/Tristan578)! - Security relock: bump npm `overrides` to clear three newly-published GHSAs that were failing the `Rust Security Audit` (npm-audit) gate on `main` and, by extension, every open PR sharing that gate:

  - `undici` → `^7.28.0` (transitive via `@neondatabase/serverless` / fetch stack)
  - `vite` → `^6.4.3` (transitive dev dep via the design/storybook toolchain)
  - `hono` → `4.12.26` (transitive via `@modelcontextprotocol/sdk`, which ranges `^4.11.4`; the high-severity advisory covers `<=4.12.24`). Pinned exact because `@modelcontextprotocol/sdk` is already at its latest (1.29.0) and an exact override is the only lever — and, critically, npm's _incremental_ `npm install --package-lock-only` (the Lockfile Sync gate's regen) does not honor a _range_ override for an already-pinned transitive, so an exact pin is required for the committed lock to remain a fixpoint of the sync gate.

  Root `package-lock.json` regenerated on the repo's Node 24 toolchain and verified idempotent against the Lockfile Sync gate (a second incremental regen produces no diff) and clean against the npm-audit gate for both `web` and `mcp-server`.

  Also documents a pre-existing OpenAPI drift: `/api/generate/pixel-art/status` shipped to `main` without an `openapi.json` entry or allowlist line. Because the `openapi-route-sync` gate is `pull_request`-only, `main` never tripped it, but every open PR that touches the API surface did. Added to `docs/api/openapi-internal-routes.json` as `async-status` (matching its sibling `sprite-sheet/status` / `tileset-gen/status` polling sub-routes), so this single first-merge clears the OpenAPI gate for the rest of the queue alongside the audit gate.
