# Testing Principles

> Canonical testing guide for SpawnForge. All contributors (human and AI) must follow these principles. CI enforces them via ESLint, TypeScript strict mode, and coverage thresholds.

## 1. Test Real Behavior, Not Implementation

Every test must assert a **meaningful outcome** — a state change, a rendered element, an API response, a dispatched command. If you can delete the implementation and the test still passes, the test is worthless.

```ts
// BAD — no-op assertion (string is always truthy)
expect('Search entities').toBeTruthy();

// BAD — only checks that something was called, not what it did
expect(handleCommand).toHaveBeenCalled();

// GOOD — asserts the actual command dispatched
expect(handleCommand).toHaveBeenCalledWith({
  type: 'set_material',
  entity_id: 'cube-1',
  material: { base_color: [1, 0, 0, 1] },
});
```

### Rules
- **No no-op assertions.** `expect(literal).toBeTruthy()` is banned. Every `expect` must reference a value produced by the code under test.
- **Prefer `.toHaveBeenCalledWith()` over `.toHaveBeenCalled()`.** Verify arguments, not just invocation.
- **Assert outcomes, not call counts** unless the count itself is the behavior (e.g., deduplication).

---

## 2. Mock at Boundaries, Not Internals

Mock **external dependencies** — network, WASM bridge, browser APIs, auth providers. Never mock the module you're testing.

### Boundary mocks (approved)
| Boundary | What to mock |
|----------|-------------|
| Network | `global.fetch`, `NextResponse` |
| WASM bridge | `handle_command()`, `wasmModule` |
| Auth | `@clerk/nextjs` — `auth()`, `currentUser()` |
| Browser APIs | `localStorage`, `navigator.gpu`, `crypto.subtle`, `HTMLCanvasElement` |
| Time | `vi.useFakeTimers()` for debounce/polling, never raw `setTimeout` in tests |
| Database | `@/lib/db` — mock the Drizzle query builder |

### Forbidden mocks
- Do not mock Zustand stores when testing store logic. Test the real store.
- Do not mock the function you're testing to make it "pass."
- Do not mock child components in integration tests — render the real tree.

### Type-safe mocks
```ts
// BAD — loses type safety, hides breaking changes
vi.mocked(useEditorStore.getState).mockReturnValue(actions as any);

// GOOD — compiler catches if the store shape changes
vi.mocked(useEditorStore.getState).mockReturnValue(
  actions as unknown as ReturnType<typeof useEditorStore.getState>
);
```

**Rule:** `as any` is banned in test files. Use `as unknown as T` with the actual return type.

---

## 3. No Flaky Async

Tests must be deterministic. No sleeping, no race conditions, no timing-dependent assertions.

```ts
// BAD — arbitrary sleep, will flake in CI
await new Promise((r) => setTimeout(r, 50));
expect(store.status).toBe('complete');

// GOOD — wait for the specific condition
await vi.waitFor(() => {
  expect(store.getState().status).toBe('complete');
});

// GOOD — advance fake timers explicitly
vi.useFakeTimers();
store.startPolling();
await vi.advanceTimersByTimeAsync(5000);
expect(store.getState().status).toBe('complete');
vi.useRealTimers();
```

### Rules
- **No `setTimeout`/`sleep` in tests** except via `vi.useFakeTimers()`.
- **Use `vi.waitFor()`** for async state that settles within an event loop tick.
- **Use `vi.advanceTimersByTimeAsync()`** for code that uses `setTimeout`/`setInterval` internally.
- **Set explicit timeouts** on async tests via vitest config (`testTimeout: 10000`), not per-test overrides.

---

## 4. No Skipped Tests

Skipped tests are dead code. They rot, they mislead, and they hide regressions.

### Rules
- **`it.skip` / `test.skip` / `describe.skip` must not be committed** to `main`. If a test can't pass, fix it or delete it.
- **Temporary skips during development** are acceptable on feature branches only.
- **If a test is blocked by missing infrastructure**, create a GitHub issue and delete the test. Don't leave a skip.

---

## 5. No Snapshot Tests

Snapshots are brittle, hard to review, and encourage "update snapshot" over "understand the failure."

### Rules
- **`toMatchSnapshot()` and `toMatchInlineSnapshot()` are banned.**
- **Assert specific properties** of rendered output or data structures instead.
- For component tests, use `getByRole`, `getByText`, `getByTestId` to assert the presence and content of elements.

---

## 6. Test File Organization

### Naming
- Unit tests: `<module>.test.ts` or `__tests__/<module>.test.ts` — colocated with source.
- Component tests: `__tests__/<Component>.test.tsx` — colocated in the component directory.
- Integration tests: `__tests__/<feature>.integration.test.ts` — test multiple modules together.
- E2E tests: `e2e/tests/<feature>.spec.ts` — Playwright, in the `web/e2e/` directory.

### Structure
```ts
describe('ModuleName', () => {
  // Setup shared across all tests in this describe
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('methodName', () => {
    it('should [expected behavior] when [condition]', () => {
      // Arrange
      // Act
      // Assert
    });

    it('should throw when [error condition]', () => {
      // ...
    });
  });
});
```

### Rules
- **One logical unit per test file.** Don't test `chatStore` and `editorStore` in the same file.
- **Descriptive test names.** Use `should [verb] when [condition]` format.
- **Arrange-Act-Assert** pattern in every test. No interleaving.
- **`beforeEach` for cleanup**, not `afterEach`. Clear mocks at the start of each test.

---

## 7. Component Testing

Use `@testing-library/react` with the project's `componentTestUtils.tsx` wrapper.

### Rules
- **Query by role first** (`getByRole`), then by text (`getByText`), then by test ID (`getByTestId`) as a last resort.
- **Simulate real user interactions** — `userEvent.click()`, `userEvent.type()`, not `fireEvent`.
- **Assert store mutations** via `useEditorStore.getState()` after interactions, not DOM internals.
- **Mock the engine bridge**, not the store. Test the full UI → store → command path.

```ts
// GOOD — tests the real interaction path
it('should dispatch set_position command when X input changes', async () => {
  const user = userEvent.setup();
  render(<Vec3Input entityId="cube-1" />, { wrapper: TestProviders });

  const xInput = screen.getByRole('spinbutton', { name: /x/i });
  await user.clear(xInput);
  await user.type(xInput, '5.0');

  expect(mockHandleCommand).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'set_position', x: 5.0 })
  );
});
```

---

## 8. API Route Testing

Use `mockNextResponse` from `@/test/utils/apiTestUtils` and test route handlers as functions.

### Rules
- **Mock auth at the boundary** — `authenticateRequest` returns a user or a 401 response.
- **Mock database queries** — cast with `as unknown as ReturnType<typeof getDb>`, never `as any`.
- **Test all response codes** — happy path, auth failure, validation error, internal error.
- **Verify response body shape** — parse `res.json()` and assert specific fields.

---

## 9. E2E Testing (Playwright)

E2E tests validate the full application from the browser.

### Rules
- **Tag UI-only tests with `@ui`** — these run in CI without a WASM build.
- **Tag engine tests with `@engine`** — these require WASM binaries. The broad `@engine` sweep runs only on a GPU-capable / nightly runner.
- **Tag a curated per-PR engine flow with `@engine-smoke`** — this tag selects the specs the `test-e2e-engine-smoke` job runs (`web/playwright.engine.config.ts`), the only per-PR job that boots the real WASM engine. It uses ANGLE/SwiftShader software WebGL2 (`--use-gl=angle --use-angle=swiftshader-webgl --enable-unsafe-swiftshader`) — NEVER `--disable-gpu`, which leaves wgpu with no GL context and hangs `init_engine()`. GAP: software WebGL2 does NOT cover WebGPU or real-GPU rendering correctness — that still needs a GPU runner. See `docs/audits/2026-05-30-security-testing-audit.md` (F10).
- **Tag a DB-backed account journey with `@engine-journey`** — this tag selects the specs the `test-e2e-engine-journeys` job runs (`web/playwright.journeys.config.ts`, #10161): the same hooks-flag production build and SwiftShader flags as the smoke gate, served against a Postgres created for that run, migrated with the real `db:migrate`, drift-checked with the real `db:drift`, and reached by the real neon HTTP driver through Neon's local proxy (`docs/decisions/2026-10-05-engine-journeys-database.md`). It is the ONLY per-PR job with a database, so journeys 3 and 4 of #9723 (#10153, #10154) land there and never in the smoke gate. A spec must not carry both `@engine-journey` and `@ui` (the keyless @ui shard has no database), and the smoke config's grep never selects `@engine-journey` — `scripts/__tests__/e2e-tag-routing.test.sh` pins both. Today's only member is `e2e/tests/engine-journeys-health.spec.ts`, which asserts `/api/health` reports the per-run database `connected`; the journey-evidence reporter is wired into that config by #10153, not before.
- **The curated set is the list below, and it stays small on purpose.** Software rendering puts every frame on the CPU, so the job's budget is spent on boot and round-trips rather than on assertions:
  - `e2e/tests/engine-smoke.spec.ts` — load → spawn → play → export. The breadth check: does the engine come up and answer at all.
  - `e2e/tests/pipeline-live-engine.spec.ts` — runs the real game-creation pipeline, clicks the real Play button, and asserts `engineMode === 'play'` through a genuine engine round-trip, plus the negative case where the winnability gate refuses. The depth check: does a *generated* game actually reach Play.
  - `e2e/tests/journey-evidence-canary.spec.ts` (#10157) — the smallest real release journey (open `/dev`, boot the engine, see the canvas and the default scene), run through `describeJourney` so that the journey fixture attaches an evidence record, the reporter writes the `journey-evidence` artifact, and `scripts/check-journey-evidence.ts` fails the job when a journey-tagged test has no record or the server under test is not this run's commit. The evidence check: it proves no product capability of its own, only that the pipeline every #9723 journey will report through is alive on every PR.
  - `e2e/engine/inputReplay.spec.ts` (#9902, promoted by #10007) — builds the minimal 2D replay fixture through real engine commands, enters Play, and replays a bounded 120-tick input trace through the real runtime input path with the engine's simulation clock **pinned** (`pin_frame_rate`: one simulation tick per rendered frame, so the result does not depend on SwiftShader's frame rate), asserting the player moved and exactly one collectible was collected; then pauses a second replay at tick 60, cancels it, restarts from the restored snapshot and checks the restart lands within 0.01 world units of the first run. The interaction check: does a creator's *input* reach the running game, and does the record/replay/recover loop hold. **Justification for the added minutes:** this is the first per-PR proof that input drives the engine (every other curated flow issues commands, none presses a key), it is the gate Journey 1 (#10152, #10163) builds on, and it was authored real-engine evidence that ran nowhere until the clock pin made it deterministic. Measured cost is one cold boot plus three 120-tick replays and two Play/Stop round-trips, which is why its describe block raises the cap to `E2E_TIMEOUT_PIPELINE_LIVE_MS`.
  - `e2e/engine/referenceGames.spec.ts` (#10159) — builds each versioned reference game (`e2e/fixtures/reference-games/`) through real engine commands, compares the engine's own `export_scene` answer and scene graph with the fixture's expected-state record, and presses Play. The input check: every release journey that plays a reference game (#10152, #10163) depends on that game loading exactly as recorded, so a fixture the engine no longer accepts fails here, per PR, before it can fail a slower journey. Justification for the added time: two tests, each paying one cold boot plus about a dozen export round-trips. CI's own measurement is the primary number: on PR #10354 at `0a5cdbb5` (run 37409005904) the `E2E Engine Smoke Gate` job took 7m33s wall-clock for the whole job, of which the Playwright step — all four flows, 44 tests — took 6m01s (`44 passed (6.0m)`); the rest is checkout, `npm ci`, restoring the prebuilt engine and the Next.js build. A secondary, single-machine figure: 11–26 s per test, measured locally by the original builder on one Windows 11 machine under other load (locally built WebGL2 engine, SwiftShader, `next start` production build). The two games are separate tests rather than one, so a broken 2D fixture cannot hide the 3D result.
  - `e2e/engine/saveWhileTyping.spec.ts` (#10643) — types a value into the inspector, presses Ctrl+S while the field has the focus, opens the page again and loads the saved file. Justification for the added time (one test, two cold boots): the save has to wait until the engine has the value, and the order of work inside an engine frame cannot be reproduced by a stand-in.
  - `e2e/engine/qualityPersistence.spec.ts` — changes the quality preset through real commands and checks undo, export, load and reset against the engine's own export. One boot.
  - `e2e/engine/gameUiPersistence.spec.ts` (#10557, #10562, #10571, #10563, #10570) — five tests: one makes a HUD in the UI builder, the second a tree in the dialogue editor, the third a HUD that it renames in another scene, with the browser's scene list cleared before the reload, and the fourth a script and a goal, which play after the reload with nothing selected. Each of these saves, reloads the page, opens the scene and saves again. The fifth plays a one-shot Dialogue Trigger through a pause and a restart, in one boot. The save check. **Justification for the added minutes:** the engine reads the `gameUi` key itself and refuses a scene that has the wrong type there, so a mistake would stop every saved project from opening, and no test with a fake engine can see that. It does not know the `dialogue` key, and only the real one can show that it accepts a scene that has it. It cannot extend another flow, because the reload that proves nothing came from memory would discard that flow's state. Two boots for each test. The HUD test took 30 s locally on one Windows 11 machine, including starting the server; the other four have not been measured.
  - `e2e/engine/openProject.spec.ts` (#10659) — opens a project page with the real engine, and again after a reload. The only flow that does not start at `/dev`, which has no stored scene: no project could be opened, and every other flow was green. It pays for two boots, because the reload is the second half of what broke.
  - `e2e/engine/selectAndDelete.spec.ts` (#10721) — an object gets physics, a script, a component and particles and is deleted within one frame, three times, and the engine must go on. It ended the published engine of 70d7f157e at the first round. One boot. **Justification for the added minutes:** the fault ended the engine, and with it all unsaved work; the order of the systems and the error handler exist only in the web build.
  - `e2e/engine/undoDelete.spec.ts` (#10579) — deletes an object with children, undoes, redoes and undoes again, and compares the hierarchy panel's graph and the engine's own export. One boot. **Justification for the added minutes:** the systems that delete and undo are registered in the bridge, which no native test compiles, and a mistake there loses the creator's work.
  - `e2e/engine/mergeKeepsChildren.spec.ts` (#10607) — combines and unites objects with children, checks the place of the shape and of the children, then undoes and redoes. The combine case also has a light, which must stay, and the union case also subtracts and intersects. A third test (#10635) imports real models and checks that a merge or cut without two shapes changes nothing and says why, and that the answer carries the id of the request. Three boots. **Justification for the added minutes:** as for `undoDelete.spec.ts`.
  - `e2e/engine/stopRestores.spec.ts` (#10608) — a script deletes a child object, Stop puts it back under its parent, and the undo history is as before. A second test (#10616, #10641) sends a 2D physics edit together with Play, lets a body fall and a script switch the physics off, and checks three times that Stop leaves every pose as it was, to the last digit. Two boots. **Justification for the added minutes:** as for `undoDelete.spec.ts`.
  - `e2e/tests/generated-2d-game.spec.ts` (#10464) — builds a 2D game from a design with the real pipeline and wins it with key presses, once from the side and once from above; a third test saves it, opens it on a new page and looks at the picture. Four boots, and its describe block raises the cap to twice `E2E_TIMEOUT_PIPELINE_LIVE_MS`, because a player walks for several seconds of game time. **Justification for the added minutes:** whether a generated level can be won depends on the jump, the gravity, the layout and the camera together, in the 2D simulation, and every test of one part was green while no such game could be played.
  - `e2e/engine/hiddenObjects.spec.ts` (#10700) — a script hides an object and shows another time one that its author has hidden, and Stop puts both back. It counts the pixels of the object in the picture. One boot. **Justification for the added minutes:** the engine marked the object as hidden and drew it all the same, so every test that asks the engine was green.
  - `e2e/engine/playerStands.spec.ts` (#10666) — a Plane as ground and a Cube with a character controller; Play is pressed six times, with the player above the ground, exactly on it and half in it, and each time it must stand on the visible surface. One boot. `PLAY_PRESSES=50` is the full proof. **Justification for the added minutes:** the fault came and went with the length of the first frame and with the order of systems in one build, so a native test alone cannot show that a creator's player stands.
  - `e2e/engine/saveDuringPlay.spec.ts` (#10615, #10627) — the author changes the mixer, then a script deletes, moves and makes objects and changes the mixer; saves during Play, Pause and after Stop equal the save from before Play, also after another scene is opened during Play. A second test lets a script hang and checks that an edit after the timeout is saved. Two boots, and the second waits for the 5 s watchdog. **Justification for the added minutes:** the export is in the bridge, and a mistake there replaces a creator's stored project.
  - `e2e/engine/templates.spec.ts` (#10670) — opens every starter game, compares the objects and scripts in the engine's own save with the template, and presses Play. **Justification for the added minutes:** nine of eleven templates could not be played and all lost their scripts, while every test with a stand-in engine was green, because no stand-in knew that the engine keeps its camera. Two boots, for 2D and 3D, which took 3.4 minutes together on one busy Windows 11 machine.
  - `e2e/engine/templates2d.spec.ts` (#9815) — plays each of the six 2D starter games to its end with the keys that its hint names. On the way a slime sends the player back while the coin stays counted, player 2 wins a round with keys of their own, and two games begin again after a lost round. Six boots, one for each game, and its describe block raises the cap to twice `E2E_TIMEOUT_PIPELINE_LIVE_MS`. **Justification for the added minutes:** `templates.spec.ts` was green while no 2D game could be played: they opened and their scripts ran, but nobody could jump. Whether one can be finished depends on its script, the 2D simulation and the keys together. The games share no state, so one boot for all of them would hide the others behind the first failure.
- **Per-spec time budget:** the config's default per-test cap is `E2E_TIMEOUT_ENGINE_FULL_MS` (90s); `pipeline-live-engine.spec.ts`, `engine/inputReplay.spec.ts` and `engine/openProject.spec.ts` raise their own cap to `E2E_TIMEOUT_PIPELINE_LIVE_MS` (180s) because each pays for a cold WASM boot AND dozens of engine round-trips, or for two boots of the project page; `engine/templates.spec.ts` gets `E2E_TIMEOUT_PER_TEMPLATE_MS` (60s) for each starter game in its group; `referenceGames.spec.ts` stays under the default. All of them live in `web/e2e/constants.ts` — **no spec may inline a timeout literal.** A further curated flow needs a written justification for the added minutes, not just a tag; prefer extending one of the flows above.
- **A curated flow's assertion must not depend on frame cadence.** A traversal, a collection or a `game_win` reached by *moving* an entity for N frames is a function of how long each frame took unless the simulation clock is pinned for the run (`pin_frame_rate` / `ReplayEnvironment.pinFrameRate`, ADR `docs/decisions/2026-10-05-pinned-simulation-clock-for-replay.md`). Pin it, or keep the spec off the required gate.
- **Use page objects or fixtures** for shared setup (editor page, dashboard page).
- **Assert visible outcomes** — text on screen, navigation, element visibility. Not network requests.
- **Keep E2E tests focused** — one user flow per test. Don't chain unrelated actions.

---

## 10. Coverage

Coverage thresholds are enforced in `vitest.config.ts` and ratcheted up per sprint (see `docs/coverage-plan.md`).

### Rules
- **No PR may lower coverage** below the current thresholds.
- **Target per-file minimum: 50% statements** for any file over 50 statements. Below that is a red flag in code review.
- **Exclude generated code** from coverage (already configured in vitest.config.ts).
- **Coverage is a floor, not a ceiling.** 55% is the minimum, not the goal. Aim for 80%+ on core logic.

---

## Quick Reference: Banned Patterns

| Pattern | Replacement |
|---------|------------|
| `as any` in tests | `as unknown as T` with the real type |
| `expect(literal).toBeTruthy()` | Remove or replace with a real assertion |
| `.toHaveBeenCalled()` without args | `.toHaveBeenCalledWith(...)` |
| `await new Promise(r => setTimeout(r, N))` | `vi.waitFor()` or `vi.useFakeTimers()` |
| `toMatchSnapshot()` | Specific property assertions |
| `it.skip` / `test.skip` on main | Fix the test, delete it, or file an issue |
| `eslint-disable` in test files | Fix the lint error properly |

---

## Test Infrastructure

| Utility | Location | Purpose |
|---------|----------|---------|
| `mockNextResponse` | `src/test/utils/apiTestUtils.ts` | Type-safe NextResponse for API route tests |
| `makeUser` | `src/test/utils/apiTestUtils.ts` | Create mock authenticated user |
| `TestProviders` | `src/test/utils/componentTestUtils.tsx` | React wrapper with Zustand + providers |
| `makeEntity` | `src/test/utils/fixtures.ts` | Create test entities with defaults |

### Planned additions (see coverage-plan.md)
- **Engine command spy** — mock `handle_command()` that records commands
- **Store factory** — pre-populated Zustand for component tests
- **Streaming response mock** — for chat API SSE tests
- **Canvas mock** — for PixelArtEditor/shader tests in jsdom
