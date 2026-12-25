/**
 * E2E test timing constants.
 *
 * All timeout values used across Playwright spec files must be imported
 * from this module instead of using inline numeric literals.
 */

/** Very quick probe timeout (e.g. conditional visibility check) */
export const E2E_TIMEOUT_QUICK_MS = 2_000;

/** Short timeout for quick element appearances (e.g. tooltip, toast) */
export const E2E_TIMEOUT_SHORT_MS = 3_000;

/** Standard element visibility timeout */
export const E2E_TIMEOUT_ELEMENT_MS = 5_000;

/** Interaction timeout for UI responses after user actions */
export const E2E_TIMEOUT_INTERACTION_MS = 8_000;

/** Page / component load timeout */
export const E2E_TIMEOUT_LOAD_MS = 10_000;

/**
 * Slack kept between a wait and the test's own timeout, so a wait sized to
 * the running config fails on its own line (naming what it waited for) instead
 * of as the generic "Test timeout of Nms exceeded". See
 * `waitForEditorHydration` in `e2e/fixtures/editor.fixture.ts`.
 */
export const E2E_TIMEOUT_TEST_MARGIN_MS = 2_000;

/** Navigation timeout (page.goto) */
export const E2E_TIMEOUT_NAV_MS = 15_000;

/**
 * For something to be drawn in the viewport, looked at with screenshots. On the CI runner
 * the engine draws about 5 frames a second in software, and every step waits for the page:
 * one look took 7.7 s there (trace of #10610), so a shorter limit ends before the first.
 * The first picture of a new model and texture held the page for 12 s (trace of #10614).
 */
export const E2E_TIMEOUT_DRAWN_MS = 30_000;

/** Auth flow timeout */
export const E2E_TIMEOUT_AUTH_MS = 30_000;

/** WASM engine init / hydration timeout */
export const E2E_TIMEOUT_WASM_MS = 45_000;

/** Global per-test timeout */
export const E2E_TIMEOUT_TEST_MS = 60_000;

/** Full engine cold-start timeout (first load, CI webpack compile) */
export const E2E_TIMEOUT_ENGINE_FULL_MS = 90_000;

/**
 * Per-test cap for the live-engine pipeline gate (`pipeline-live-engine.spec.ts`).
 *
 * Deliberately double `E2E_TIMEOUT_ENGINE_FULL_MS`: these tests pay for a cold
 * WASM boot under ANGLE/SwiftShader (a software rasteriser — every frame is on
 * the CPU) AND then run the whole game-creation pipeline, which is dozens of
 * engine round-trips. Measured locally against a production build on an M2
 * (`npx playwright test --config playwright.engine.config.ts
 * pipeline-live-engine`): 7.2s and 6.1s, 16.8s wall for the pair. The CI engine
 * shard is the slowest machine either flow ever runs on and boots cold, so the
 * cap is sized for the worst plausible cold start rather than that median.
 */
export const E2E_TIMEOUT_PIPELINE_LIVE_MS = 180_000;

/**
 * What `e2e/engine/templates.spec.ts` gives each starter game, which it opens, saves twice,
 * plays and stops. Software rendering in CI can take a second for a frame.
 */
export const E2E_TIMEOUT_PER_TEMPLATE_MS = 60_000;

/**
 * Shared NFR-C1 targets (#9773, carried by #10007) that
 * `e2e/engine/inputReplay.spec.ts` measures in the browser for the replay
 * controls: a local control (pause / resume / cancel) is acknowledged within
 * this many milliseconds (p95), and a long job shows its pending / progress
 * state within `REPLAY_NFR_PENDING_DISPLAY_MS`. These are acceptance limits,
 * not timeouts; the measured values are attached to the test's evidence.
 */
export const REPLAY_NFR_ACK_P95_MS = 100;
export const REPLAY_NFR_PENDING_DISPLAY_MS = 250;

/**
 * Slack added on top of a performance capture's warm-up + capture window
 * (`e2e/perf/fixtureCapture.spec.ts`, #10013): cold WASM fetch and compile,
 * scene load, the exporter's play settle and environment collection.
 */
export const E2E_PERF_CAPTURE_SLACK_MS = 120_000;
