/**
 * Playwright config for the per-PR @engine-smoke gate (#8602 / F10).
 *
 * This is the FIRST per-PR job that actually boots the WASM engine. Every other
 * CI Playwright config (ci, journey, smoke) launches Chromium with
 * `--disable-gpu`, which leaves the Rust/Bevy/wgpu renderer with no GL context —
 * so `init_engine()` never completes and `__FORGE_ENGINE_READY` never flips
 * (see web/e2e/fixtures/editor.fixture.ts `load()` comment). Those configs can
 * therefore only run store-less `@ui` / `@journey` specs.
 *
 * The make-or-break difference here is the launch flags: we use ANGLE's
 * SwiftShader software-WebGL2 backend instead of disabling the GPU, which gives
 * wgpu a real (software) GL2 context to initialise against:
 *   --use-gl=angle --use-angle=swiftshader-webgl --enable-unsafe-swiftshader
 * (`--enable-unsafe-swiftshader` is required on recent Chromium or SwiftShader
 * WebGL is refused). This validates the ECS / picking / play / export journeys
 * end-to-end through the real engine.
 *
 * DOCUMENTED GAP — SwiftShader is SOFTWARE WebGL2, NOT WebGPU. This job does NOT
 * validate the WebGPU code path or real-GPU rendering correctness (e.g. the
 * pink-material / `tonemapping_luts` class of bugs). Those still require a
 * GPU-capable runner and are out of per-PR scope. See
 * docs/audits/2026-05-30-security-testing-audit.md (F10) and
 * docs/testing-principles.md.
 *
 * Requirements (the CI job handles these):
 *   - The WebGL2 WASM binaries are built and copied into
 *     web/public/engine-pkg-webgl2/ BEFORE this runs (SwiftShader cannot drive
 *     WebGPU, so only the webgl2 variant is needed).
 *   - The editor.fixture `load()` seeds localStorage['forge:preferred-backend']
 *     = 'webgl2' so loadWasm() forces WebGL2 and never spends GPU_INIT_TIMEOUT_MS
 *     probing WebGPU first.
 *   - SKIP_ENV_VALIDATION=true (no Clerk/Stripe keys in CI).
 *
 * Timeouts are deliberately generous: software rendering + WASM load + Bevy init
 * is slow, so a too-tight cap would produce flaky reds that masquerade as real
 * regressions. E2E_TIMEOUT_ENGINE_FULL_MS (90s) is the default per-test cap;
 * pipeline-live-engine.spec.ts raises its own describe block to
 * E2E_TIMEOUT_PIPELINE_LIVE_MS (180s), since it pays for the same cold boot and
 * then runs a whole pipeline of engine round-trips on top of it. Both constants
 * live in e2e/constants.ts — no spec may inline a timeout literal.
 */
import { defineConfig, devices } from '@playwright/test';
import { E2E_NAVIGATION_TIMEOUT_MS } from './src/lib/config/timeouts';
import {
  E2E_TIMEOUT_ENGINE_FULL_MS,
  E2E_TIMEOUT_LOAD_MS,
} from './e2e/constants';

export default defineConfig({
  testDir: './e2e',
  // Match ONLY the curated engine specs so a slow @engine spec elsewhere can't
  // blow this job's budget. `grep` is a belt-and-suspenders tag filter.
  // pipeline-live-engine (PF-1202) is the second member: it runs the real
  // game-creation pipeline through the real engine and clicks the real Play
  // button, which is the only place a silently-rejected engine command shows up
  // (`dispatchCommand` returns void, so the fake-bridge integration suite can
  // never see one). Its describe block raises the cap to
  // E2E_TIMEOUT_PIPELINE_LIVE_MS.
  // The @engine-ui set (#9586) lives across ten editor spec files, so file
  // matching can no longer be the primary filter -- the TAG is. Every test
  // selected here still has to carry @engine-smoke or @engine-ui, so an
  // untagged slow spec elsewhere cannot wander into this job's budget.
  //
  // @engine-ui marks the 38 tests, across ten files, that assert on
  // #game-canvas (counted with `npx playwright test --list` against this config
  // on 1693d6d2: 42 tests in 13 files in all; this comment said 36 across nine
  // files before 9261e23f and 37 before 1693d6d2). The editor holds that canvas
  // `invisible` until the Bevy/wgpu renderer starts, so they can
  // only pass where there is a real engine and a software GL context — which is
  // this job and nowhere else. They were previously excluded from the @ui job
  // and selected by nothing, i.e. they ran nowhere at all.
  //
  // journey-evidence-canary.spec.ts (#10157) is the third @engine-smoke spec:
  // a /dev release journey that exists to prove the evidence pipeline on every
  // PR.
  // engine/inputReplay.spec.ts (#9902 → #10007) is the fourth: it replays a
  // bounded 120-tick input trace through the real runtime input path with the
  // engine's simulation clock PINNED (`pin_frame_rate`, one tick per rendered
  // frame), which is what makes its moved-entity / one-collectible assertions
  // deterministic under SwiftShader's variable frame rate, then exercises
  // pause / cancel / restart and checks the restarted run lands within 0.01
  // world units of the first. It raises its describe block to
  // E2E_TIMEOUT_PIPELINE_LIVE_MS for the same reason pipeline-live-engine does:
  // one cold boot, then three replays and two Play/Stop round-trips on top.
  // Justification for the added minutes: docs/testing-principles.md §9.
  // @release-journey is deliberately NOT in this grep — the account
  // journeys planned under #9723 need a database and must not wander into this
  // job; a journey lands here only by also carrying @engine-smoke. (Those
  // account journeys are also refused by describeJourney() until #10266 adds
  // trace/video redaction.)
  //
  // e2e/engine/referenceGames.spec.ts (#10159) is the fifth: it builds each
  // versioned reference game through real engine commands and checks the
  // engine's own export and scene graph against the fixture's expected-state
  // record before pressing Play. It runs under the default cap.
  // e2e/engine/qualityPersistence.spec.ts adds one bounded engine journey for
  // preset history, export/load/reset and the QUALITY_CHANGED editor mirror.
  // It uses real commands and engine exports, never optimistic store writes,
  // and shares a single engine boot for all transitions under the default cap.
  // e2e/engine/saveWhileTyping.spec.ts (#10643) types a value, presses Ctrl+S and
  // opens the saved file in a new page: two engine boots under the default cap.
  // e2e/engine/gameUiPersistence.spec.ts (#10557, #10562, #10571, #10563, #10570, #10559) saves a
  // HUD, a dialogue tree, a HUD that two scenes share, a scripted game that it then plays, and
  // a sprite animation with a tileset, in a test each, reloads the page and opens it again: two engine boots for each, under the
  // default cap. One more plays a Dialogue Trigger: one boot.
  // e2e/engine/openProject.spec.ts (#10659) opens the project page, not /dev: the only spec
  // here in which a stored scene waits for the engine. Two boots, for the reload.
  // e2e/engine/templates.spec.ts (#10670) opens and plays all eleven starter games in two
  // boots. Its cap is E2E_TIMEOUT_PER_TEMPLATE_MS for each game.
  // e2e/engine/undoDelete.spec.ts (#10579) deletes an object with children and undoes
  // it through the real bridge: one engine boot, under the default cap.
  // e2e/engine/mergeKeepsChildren.spec.ts (#10607) does the same for a combine and a
  // union: one engine boot each, under the default cap.
  // e2e/engine/stopRestores.spec.ts (#10608) lets a script delete a child and presses
  // Stop: one engine boot, under the default cap.
  // e2e/engine/modelImport.spec.ts (#10597) imports a model that cannot be shown and
  // another in its place: one engine boot, under the default cap.
  // e2e/engine/projectAssets.spec.ts (#10565) does it for an imported model and texture,
  // and looks at the pixels: two engine boots, under the default cap.
  // e2e/engine/sceneChanged.spec.ts (#10628) checks that an idle scene sends no graph and that
  // edits mark it as unsaved: two tests with one engine boot each, under the default cap.
  // e2e/engine/saveDuringPlay.spec.ts (#10615) saves while a script changes the scene,
  // while the game is paused, and after Stop: one engine boot, under the default cap.
  // e2e/engine/playerStands.spec.ts (#10666) presses Play six times on the first game of
  // a beginner: one engine boot, under the default cap. PLAY_PRESSES=50 is the full proof.
  // e2e/engine/selectAndDelete.spec.ts (#10721) changes and deletes an object in one frame:
  // one engine boot, under the default cap.
  // e2e/engine/inspectorOwnObject.spec.ts (#10665) selects one object after another and
  // gives both physics: one engine boot, under the default cap.
  testMatch: '**/*.spec.ts',
  grep: /@engine-smoke|@engine-ui/,
  fullyParallel: true,
  forbidOnly: true,
  // One retry absorbs a transient software-rendering blip; a genuine engine
  // break still fails (it fails on the retry too) — this does NOT mask real
  // regressions, it only de-flakes the slow SwiftShader path.
  retries: 1,
  // Software rendering is CPU-bound; keep workers low so parallel WASM inits
  // don't starve each other and trip the engine-ready timeout.
  workers: 1,
  // Stop after ten failed tests. `editor.load()` now really waits
  // E2E_HYDRATION_TIMEOUT_MS (45s) for __FORGE_ENGINE_READY (it used to get
  // actionTimeout's 10s, see #10336), so with a genuinely broken engine every
  // test in this gate fails at ~45s, twice (retries: 1), on one worker: 42
  // listed tests x 2 x 45s is ~63 minutes, past the job's 60-minute limit, and
  // a job timeout skips the `!cancelled()` report upload. Ten failures cost
  // ~15 minutes and still ship the report. A healthy engine never gets near it.
  maxFailures: 10,
  // The journey evidence reporter (#10157) writes web/journey-evidence/: one
  // record per @release-journey test plus each attempt's trace and video. The
  // CI job's post-run check (scripts/check-journey-evidence.ts) fails when a
  // journey test has no record, so unregistering this reporter turns it red.
  reporter: [
    ['github'],
    ['html', { open: 'never' }],
    ['./e2e/lib/journeyEvidenceReporter.ts', { outputDir: 'journey-evidence' }],
  ],
  timeout: E2E_TIMEOUT_ENGINE_FULL_MS,
  expect: { timeout: E2E_TIMEOUT_LOAD_MS },

  use: {
    baseURL: 'http://localhost:3000',
    actionTimeout: E2E_TIMEOUT_LOAD_MS,
    navigationTimeout: E2E_NAVIGATION_TIMEOUT_MS,
    // Defaults for the @engine-smoke / @engine-ui tests. Release journeys
    // override both to 'on' inside their describeJourney() block
    // (e2e/fixtures/journey.fixture.ts), so every journey attempt keeps a trace
    // and a video without the @engine-ui tests inflating the artifact.
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    // SwiftShader-via-ANGLE software WebGL2 — the whole point of this config.
    // Do NOT change to --disable-gpu: that is what makes the engine hang in the
    // other configs and is the exact bug #8602 fixes.
    launchOptions: {
      args: [
        '--no-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader-webgl',
        '--enable-unsafe-swiftshader',
      ],
    },
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: {
    command: 'npx next start',
    url: 'http://localhost:3000/api/health',
    reuseExistingServer: false,
    timeout: E2E_TIMEOUT_ENGINE_FULL_MS, // generous: WASM assets are large
  },
});
