/**
 * PF-689: Regression tests for Sentry-discovered anti-patterns.
 *
 * Each test documents a specific bug pattern from .claude/rules/lessons-learned.md,
 * verifies the fixed behavior, and would fail against the buggy code.
 *
 * Bug patterns covered:
 * - #2: Missing await on rate limiting calls (lesson #2)
 * - #3: `Number(undefined) ?? 60` → NaN (lesson #3)
 * - #3: `||` instead of `??` for numeric defaults (lesson #3)
 * - #17: Array spread on large arrays (lesson #17)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

beforeEach(() => {
  vi.resetModules();
});

// ---------------------------------------------------------------------------
// Bug #3: Number(undefined) ?? 60 → NaN regression
// ---------------------------------------------------------------------------

describe('Lesson #3: NaN guard — Number(undefined) ?? fallback', () => {
  /**
   * Regression for: saveSystemGenerator.ts line ~487
   * Pattern: `Number(data.config?.saveSlots) || 3` — works BUT
   *          `Number(data.config?.autoSaveInterval) ?? 60` — FAILS because
   *          Number(undefined) === NaN, and NaN ?? 60 === NaN (not 60!)
   * Fix: Use Number.isFinite check before accepting the value.
   */

  it('Number(undefined) produces NaN — NOT 0', () => {
    // This is the footgun: developers expect undefined to produce 0 or fallback
    expect(Number(undefined)).toBeNaN();
  });

  it('NaN ?? fallback returns NaN (nullish coalescing does NOT guard NaN)', () => {
    // ?? only catches null/undefined, not NaN
    const result = Number(undefined) ?? 60;
    expect(result).toBeNaN();
    // This is the bug: the developer intended to get 60, but gets NaN
  });

  /*
   * Two "safe pattern: Number.isFinite guard ..." cases were removed here.
   *
   * They are not in #9564's list of nine, but they are the same shape: each
   * declared its own `safeNumber` and asserted on it, so neither could fail for
   * any change to this repo. The ticket's acceptance criterion is categorical —
   * "no case asserts the behaviour of a lambda defined inside its own body" —
   * and leaving two behind would have satisfied the list while missing the rule.
   *
   * What they demonstrated is now asserted against the shipping coercion in
   * "generateSaveSystem coerces saveSlots and autoSaveInterval with a finite
   * guard": non-finite input falls back, and an explicit 0 survives.
   *
   * The cases above and below are kept deliberately. They assert EXPRESSIONS
   * (`Number(undefined)` is NaN; `NaN ?? 60` is NaN) rather than a locally
   * defined function, and those language facts are what make the guard
   * necessary — there is no module to point them at, and no lambda standing in
   * for one.
   */

  it('or-operator pattern || replaces zero with fallback — this is the bug', () => {
    // This demonstrates lesson #3: || treats 0 as falsy
    const volume = 0;
    const buggyDefault = volume || 1.0; // BUG: returns 1.0 when volume is 0
    expect(buggyDefault).toBe(1.0); // documents the bug

    const correctDefault = volume ?? 1.0; // CORRECT: returns 0 (but beware NaN)
    expect(correctDefault).toBe(0);
  });

  /**
   * The saveSlots / autoSaveInterval coercions live in `parseAIResponse`, which
   * is module-private — so this drives the exported `generateSaveSystem` with a
   * stub `aiComplete`, which is the only path that reaches them.
   *
   * It previously re-declared both formulas as lambdas and asserted on those,
   * touching no product code: reverting saveSystemGenerator to `Number(val) || 3`
   * left it green (#9564).
   */
  it('generateSaveSystem coerces saveSlots and autoSaveInterval with a finite guard', async () => {
    const { generateSaveSystem } = await import('@/lib/ai/saveSystemGenerator');

    const withConfig = (config: Record<string, unknown>) =>
      generateSaveSystem({
        description: 'test',
        fields: [],
        aiComplete: async () => JSON.stringify({ config, checkpoints: [] }),
      });

    // 0 is a real answer, not a missing one. Under `Number(val) || 3` this
    // silently became 3; the finite guard keeps it and the clamp lifts it to
    // the minimum of 1.
    expect((await withConfig({ saveSlots: 0 })).config.saveSlots).toBe(1);
    expect((await withConfig({ saveSlots: 10 })).config.saveSlots).toBe(10);
    // Absent stays absent-defaulted, and the clamp still bounds the top end.
    expect((await withConfig({})).config.saveSlots).toBe(3);
    expect((await withConfig({ saveSlots: 999 })).config.saveSlots).toBe(20);

    // autoSaveInterval is the case that produced NaN: `Number(undefined) ?? 60`
    // is NaN, because ?? only catches null/undefined — not NaN.
    const absent = (await withConfig({})).config.autoSaveInterval;
    expect(Number.isNaN(absent)).toBe(false);
    expect(absent).toBe(60);
    // ...and 0 is a valid interval, not a missing one.
    expect((await withConfig({ autoSaveInterval: 0 })).config.autoSaveInterval).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Bug #3: || vs ?? for numeric defaults — specific numeric-zero cases
// ---------------------------------------------------------------------------

describe('Lesson #3: ?? vs || for numeric defaults', () => {
  it('?? does not replace 0 with default', () => {
    const intensity = 0;
    expect(intensity ?? 1.0).toBe(0); // correct
    expect(intensity || 1.0).toBe(1.0); // bug: silently replaced
  });

  it('?? does not replace empty string with default', () => {
    const name = '';
    expect(name ?? 'default').toBe(''); // correct
    expect(name || 'default').toBe('default'); // may or may not be desired
  });

  it('?? does not replace false with default', () => {
    const flag = false;
    expect(flag ?? true).toBe(false); // correct
    expect(flag || true).toBe(true); // bug for boolean defaults
  });

  it('both ?? and || replace null', () => {
    const val: null = null;
    expect(val ?? 42).toBe(42);
    expect(val ?? 42).toBe(42);
  });

  it('both ?? and || replace undefined', () => {
    const val: undefined = undefined;
    expect(val ?? 42).toBe(42);
    expect(val ?? 42).toBe(42);
  });

  it('only || replaces NaN — ?? does NOT (NaN is not nullish)', () => {
    const val = NaN;
    expect(val ?? 42).toBeNaN(); // ?? doesn't help with NaN
    expect(val || 42).toBe(42); // || catches NaN (but also catches 0 and false)
  });
});

// ---------------------------------------------------------------------------
// Bug #2: Missing await on async rate limiting calls
// ---------------------------------------------------------------------------

describe('Lesson #2: Async rate-limit calls must be awaited', () => {
  /**
   * Regression for PF-719, PF-725, PF-730.
   * When rateLimit() is not awaited, you get a Promise<object> back.
   * A Promise is always truthy, so:
   *   - `if (result.allowed)` → always true (wrong: should check result)
   *   - `if (!result.allowed)` → always false (every request bypasses rate limit)
   */

  it('demonstrates that a Promise object is truthy (bypass scenario)', () => {
    // This is what happens when you forget await:
    const fakeAsync = async () => ({ allowed: false, remaining: 0 });
    const unawaited = fakeAsync(); // Returns Promise<{allowed:false}>, NOT the object
    // A Promise is an object, which is truthy — so allowed check always passes
    expect(typeof unawaited).toBe('object');
    expect(!!unawaited).toBe(true); // truthy! rate limit bypassed
  });

  it('awaited result returns the actual object (correct scenario)', async () => {
    const fakeAsync = async () => ({ allowed: false, remaining: 0, resetAt: Date.now() });
    const result = await fakeAsync();
    expect(result.allowed).toBe(false); // correct: rate limiting works
  });

  it('async function result.allowed check without await is always true', () => {
    // Document the exact failure mode
    const mockRateLimit = async (_key: string, _max: number, _window: number) => ({
      allowed: false,
      remaining: 0,
      resetAt: Date.now() + 60000,
    });

    // Buggy code (no await):
    const rl = mockRateLimit('test:user-1', 10, 60); // returns Promise, not result
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const buggyAllowed = (rl as any).allowed; // undefined — Promise has no .allowed
    expect(buggyAllowed).toBeUndefined();
    // `if (!buggyAllowed)` is true when buggyAllowed is undefined — so it WOULD block
    // But `if (rl.allowed)` treating rl as truthy means the bypass
    expect(!!rl).toBe(true); // Promise is truthy = rate limit bypassed
  });

  it('rate limit helper has the correct async interface', async () => {
    // Verify the actual rate limit signature returns a promise
    const { rateLimit } = await import('@/lib/rateLimit');
    // rateLimit IS async — calling without await is the bug
    const result = rateLimit('test:regression', 100, 1000);
    expect(result).toBeInstanceOf(Promise);
    const resolved = await result;
    expect(resolved).toHaveProperty('allowed');
    expect(resolved).toHaveProperty('remaining');
    expect(resolved).toHaveProperty('resetAt');
  });
});

// ---------------------------------------------------------------------------
// Bug #17: Array spread on large arrays causes RangeError
// ---------------------------------------------------------------------------

/*
 * THREE CASES WERE REMOVED FROM THIS BLOCK (#9564), NOT MOVED.
 *
 * They read:
 *
 *   const safeMax = (arr: number[]) => arr.reduce((m, x) => Math.max(m, x), -Infinity);
 *   expect(safeMax([42])).toBe(42);
 *
 * — a lambda declared in the case body, asserted against itself, three times
 * over ("single-element array", "negative numbers", "throws RangeError").
 * They exercised no product code and could not fail for any change to this
 * repo; they were assertions about `Array.prototype.reduce`.
 *
 * Searched before deleting: NO module in web/src uses a reduce-based max. The
 * pattern these were written to protect does not exist here any more, so there
 * is nothing to point them at. A case that cannot fail is not coverage — it is
 * three green checks implying a spread-overflow guard that is not being tested.
 *
 * The lesson itself is worth keeping, so it is stated here rather than dressed
 * up as a test: `Math.max(...arr)` and `arr.push(...other)` pass every element
 * as an argument and blow the call stack somewhere above ~65k elements. Use a
 * reduce or a for-of loop on anything unbounded. The `for-of` case below is
 * kept because it demonstrates the safe alternative concretely.
 */
describe('Lesson #17: Large array spread causes stack overflow', () => {
  it('for-of loop push avoids spread stack overflow', () => {
    // Demonstrates safe alternative to arr.push(...other) for large arrays
    const target: number[] = [1, 2, 3];
    const source = [4, 5, 6];

    // Safe pattern:
    for (const item of source) {
      target.push(item);
    }
    expect(target).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

// ---------------------------------------------------------------------------
// Bug patterns from Session 2026-03-20 (MEMORY.md)
// ---------------------------------------------------------------------------

describe('Sentry Session 2026-03-20: specific bug regressions', () => {
  /**
   * Regression for NaN in saveSystemGenerator saveSlots field.
   * Lesson: `Number(undefined) ?? 60` yields NaN, not 60.
   * The correct pattern is Number.isFinite check.
   */
  it('NaN guard regression: Number(undefined) ?? 60 returns NaN (regression for PF-756)', () => {
    // Verify the exact expression that caused the bug
    const value = Number(undefined) ?? 60;
    expect(Number.isNaN(value)).toBe(true);
    expect(value).not.toBe(60);
  });

  /*
   * "NaN guard fix: Number.isFinite pattern returns correct fallback" was
   * removed here (#9564). It declared `safeValue` in its own body and asserted
   * on that, so it could not fail for any change to this repo.
   *
   * The FIX it was named for is now covered against the shipping code, in
   * "generateSaveSystem coerces saveSlots and autoSaveInterval with a finite
   * guard" above — which asserts `autoSaveInterval` comes back as 60 rather
   * than NaN when the AI omits it. The case immediately above this comment is
   * kept: it pins the language behaviour (`Number(undefined) ?? 60` IS NaN)
   * that makes the guard necessary, and that assertion is about JavaScript, not
   * about a module, so a lambda is the honest subject there.
   */

  /**
   * Regression for `audioManager.getBusVolume` returning 1.0 for a bus whose
   * volume is legitimately 0 (fully muted).
   *
   * This pair used to assert a lambda declared in its own body
   * (`(v: number) => v || 1.0`), so it touched no product code: reintroducing
   * `|| 1.0` in audioManager left it green, and it simultaneously pinned the
   * BUGGY behaviour — anyone correcting the lambda to match the shipped `??`
   * turned the suite red. It now drives the real getter (#9564).
   */
  it('getBusVolume honours an explicit 0 instead of falling back to 1.0', async () => {
    const { audioManager } = await import('@/lib/audio/audioManager');

    // createBus needs an AudioContext, and `ensureContext` calls it with `new`,
    // so the stub has to be a real constructor — an arrow function is not one.
    const makeGain = () => ({ gain: { value: 1 }, connect: vi.fn().mockReturnThis() });
    class StubAudioContext {
      state = 'running';
      destination = {};
      createGain = makeGain;
    }
    vi.stubGlobal('AudioContext', StubAudioContext);
    audioManager.ensureContext();

    audioManager.createBus('regression-muted', 0);
    // The assertion that matters: 0 is a valid volume, not a missing one.
    expect(audioManager.getBusVolume('regression-muted')).toBe(0);

    audioManager.createBus('regression-half', 0.5);
    expect(audioManager.getBusVolume('regression-half')).toBe(0.5);

    // The 1.0 fallback is still correct for a bus that does not exist — that is
    // the case `??` is there to serve, and it must keep working.
    expect(audioManager.getBusVolume('no-such-bus')).toBe(1.0);
  });

  /**
   * Regression for `load_scene_with_transition` replacing an explicit
   * `duration: 0` (instant) with 500ms.
   *
   * This pair also asserted a lambda declared in its own body, and its docblock
   * still pointed at `sceneManagementHandlers.ts line ~237: duration || 500` —
   * a line that has read `?? 500` since :264. A fossil of a bug that no longer
   * exists, pinning the buggy value. It now drives the real handler (#9564).
   */
  it('load_scene_with_transition preserves an explicit duration of 0', async () => {
    const { sceneManagementHandlers } = await import(
      '@/lib/chat/handlers/sceneManagementHandlers'
    );

    const startSceneTransition = vi.fn().mockResolvedValue(undefined);
    const ctx = { store: { startSceneTransition } } as unknown as Parameters<
      typeof sceneManagementHandlers.load_scene_with_transition
    >[1];

    await sceneManagementHandlers.load_scene_with_transition(
      { sceneName: 'Level 2', duration: 0 },
      ctx,
    );

    expect(startSceneTransition).toHaveBeenCalledWith(
      'Level 2',
      expect.objectContaining({ duration: 0 }),
    );
  });

  it('load_scene_with_transition still defaults duration when it is omitted', async () => {
    const { sceneManagementHandlers } = await import(
      '@/lib/chat/handlers/sceneManagementHandlers'
    );

    const startSceneTransition = vi.fn().mockResolvedValue(undefined);
    const ctx = { store: { startSceneTransition } } as unknown as Parameters<
      typeof sceneManagementHandlers.load_scene_with_transition
    >[1];

    await sceneManagementHandlers.load_scene_with_transition({ sceneName: 'Level 3' }, ctx);

    // The 500ms fallback is the behaviour `??` exists to preserve.
    expect(startSceneTransition).toHaveBeenCalledWith(
      'Level 3',
      expect.objectContaining({ duration: 500 }),
    );
  });
});

// ---------------------------------------------------------------------------
// PF-892: anthropicAIIntegration must never appear in client config
// ---------------------------------------------------------------------------

describe('PF-892: Sentry client config must not include server-only AI integrations', () => {
  /**
   * vercelAIIntegration is a server-only Sentry integration. Including it in
   * the browser (client) config causes runtime errors.
   *
   * instrumentation-client.ts must only use browser-safe integrations:
   *   - browserTracingIntegration
   *   - replayIntegration
   *
   * sentry.server.config.ts and sentry.edge.config.ts may use:
   *   - vercelAIIntegration
   *
   * anthropicAIIntegration is pinned ABSENT everywhere (#9632): the
   * @anthropic-ai/sdk it instruments was removed — it had no import sites, so
   * the integration could never emit a span while reading as AI coverage.
   */
  it('instrumentation-client.ts does not contain anthropicAIIntegration', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const clientConfigPath = path.resolve(
      process.cwd(),
      'instrumentation-client.ts',
    );
    const content = fs.readFileSync(clientConfigPath, 'utf-8');
    expect(content).not.toContain('anthropicAIIntegration');
  });

  it('the browser leaves out the error of a closed code editor, and no other (#10689)', async () => {
    const { eventFiltersIntegration } = await import('@sentry/core');
    const { IGNORED_BROWSER_ERRORS } = await import('@/lib/monitoring/sentryConfig');
    const fs = await import('fs');
    const path = await import('path');
    const source = fs.readFileSync(path.resolve(process.cwd(), 'instrumentation-client.ts'), 'utf-8');
    expect(source).toMatch(/^\s+ignoreErrors: IGNORED_BROWSER_ERRORS,$/m);

    const filter = eventFiltersIntegration({ ignoreErrors: IGNORED_BROWSER_ERRORS });
    const client = { getOptions: () => ({}) } as unknown as Parameters<NonNullable<typeof filter.processEvent>>[2];
    const kept = (type: string, value: string) =>
      filter.processEvent?.({ exception: { values: [{ type, value }] } } as never, {}, client) !== null;
    expect(kept('Canceled', 'Canceled')).toBe(false);
    expect(kept('Error', 'Canceled')).toBe(true);
    expect(kept('Error', 'Payment Canceled: Canceled by the bank')).toBe(true);
  });

  it('instrumentation-client.ts does not contain vercelAIIntegration', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const clientConfigPath = path.resolve(
      process.cwd(),
      'instrumentation-client.ts',
    );
    const content = fs.readFileSync(clientConfigPath, 'utf-8');
    expect(content).not.toContain('vercelAIIntegration');
  });

  it('sentry.server.config.ts keeps vercelAIIntegration — the integration that sees our AI traffic', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const serverConfigPath = path.resolve(
      process.cwd(),
      'sentry.server.config.ts',
    );
    const content = fs.readFileSync(serverConfigPath, 'utf-8');
    expect(content).toContain('vercelAIIntegration');
  });

  it('no Sentry config registers anthropicAIIntegration — the SDK it instruments is gone (#9632)', async () => {
    const fs = await import('fs');
    const path = await import('path');
    for (const file of ['sentry.server.config.ts', 'sentry.edge.config.ts', 'instrumentation-client.ts']) {
      const content = fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8');
      expect(content, file).not.toContain('anthropicAIIntegration');
    }
  });

  it('web/package.json no longer depends on @anthropic-ai/sdk or @google/generative-ai (#9632)', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(all).not.toHaveProperty('@anthropic-ai/sdk');
    expect(all).not.toHaveProperty('@google/generative-ai');
  });
});

// ---------------------------------------------------------------------------
// F03/F04 (#8778): Sentry dataCollection opt-out must stay exhaustive
// ---------------------------------------------------------------------------

describe('F03/F04 (#8778): Sentry dataCollection opt-out must stay exhaustive', () => {
  /**
   * The migration off the deprecated `sendDefaultPii: false` to the
   * `dataCollection` framework introduced a silent footgun: once ANY
   * `dataCollection` key is set, Sentry resolves every OMITTED field to its
   * permissive DEFAULT (cookies / urlQueryParams / httpHeaders / genAI /
   * stackFrameVariables all ON). A future edit that drops a single field — or
   * flips one to `true` — would re-enable PII capture while still passing tsc
   * and every existing test. These guards fail on that regression, preserving
   * the F03/F04 audit posture (no default PII, no stack-frame locals) across all
   * three Sentry init sites.
   *
   * See web/src/lib/monitoring/sentryConfig.ts and the three init configs.
   */
  const CONFIG_FILES = [
    'sentry.server.config.ts',
    'sentry.edge.config.ts',
    'instrumentation-client.ts',
  ] as const;

  // The field list is DERIVED from the installed SDK, not restated here
  // (lessons-learned #18). A hand-written list is what let @sentry v11's
  // default-ON `databaseQueryData`, `graphQL` and `queues` go unset in every
  // config while this suite stayed green. Reading the installed
  // `DataCollection` interface means a field Sentry adds in a future version
  // fails here until each config opts out of it.
  //
  // Fields that are not a data class Sentry collects about a user or request,
  // with the reason. Each one must still exist in the installed interface (the
  // vacuity guard below), so a renamed field cannot hide behind a stale entry.
  const NOT_A_DATA_CLASS: Record<string, string> = {
    frameContextLines:
      'a line COUNT of our own source around each frame, not user data; the lines are scrubbed by scrubStacktraceFrames',
  };

  async function installedDataCollectionFields(): Promise<string[]> {
    const fs = await import('fs');
    const path = await import('path');
    const { createRequire } = await import('module');
    const req = createRequire(path.resolve(process.cwd(), 'package.json'));
    const corePkg = req.resolve('@sentry/core/package.json');
    const nextjsPkg = req.resolve('@sentry/nextjs/package.json');
    const coreVersion = JSON.parse(fs.readFileSync(corePkg, 'utf-8')).version;
    const nextjsVersion = JSON.parse(fs.readFileSync(nextjsPkg, 'utf-8')).version;
    // The @sentry/core read here must be the one @sentry/nextjs runs on.
    expect(coreVersion, '@sentry/core resolved from web/ is not the version @sentry/nextjs ships with').toBe(
      nextjsVersion,
    );
    const dts = fs.readFileSync(
      path.join(path.dirname(corePkg), 'build', 'types', 'types', 'datacollection.d.ts'),
      'utf-8',
    );
    const body = dts.match(/export interface DataCollection \{([\s\S]*?)\n\}/)?.[1];
    expect(body, 'could not find `export interface DataCollection` in the installed @sentry/core').toBeDefined();
    return [...(body ?? '').matchAll(/^ {4}(\w+)\?:/gm)].map((m) => m[1]);
  }

  /** `key: value` pairs written directly inside a config's dataCollection block. */
  function configuredDataCollection(content: string): Map<string, string> {
    const start = content.indexOf('dataCollection: {');
    expect(start, 'no dataCollection block').toBeGreaterThanOrEqual(0);
    const open = content.indexOf('{', start);
    let depth = 0;
    let end = -1;
    for (let i = open; i < content.length; i++) {
      if (content[i] === '{') depth++;
      else if (content[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    expect(end, 'unterminated dataCollection block').toBeGreaterThan(open);
    const block = content.slice(open + 1, end);
    const fields = new Map<string, string>();
    for (const m of block.matchAll(/^ {6}(\w+):\s*(.+?),?\s*$/gm)) fields.set(m[1], m[2]);
    return fields;
  }

  // A field is opted out when its value is `false`, an empty array, or an
  // object whose every member is `false`. Members are comma-delimited inside the
  // repetition so each whitespace run has exactly one way to match (CodeQL
  // js/redos flagged the earlier `(?:\w+:\s*false\s*,?\s*)+` form).
  const OPT_OUT_VALUE = /^(?:false|\[\]|\{\s*\w+:\s*false(?:\s*,\s*\w+:\s*false)*\s*(?:,\s*)?\})$/;

  it('derives a non-empty field list from the installed DataCollection type', async () => {
    const fields = await installedDataCollectionFields();
    // Vacuity guard: a parse that matched nothing would make every config check
    // below pass. The v11 interface has 11 fields; known ones must be found.
    expect(fields.length).toBeGreaterThanOrEqual(11);
    for (const known of ['userInfo', 'cookies', 'urlQueryParams', 'databaseQueryData', 'queues', 'graphQL']) {
      expect(fields).toContain(known);
    }
    for (const exempt of Object.keys(NOT_A_DATA_CLASS)) {
      expect(fields, `exemption "${exempt}" no longer exists in DataCollection; remove it`).toContain(exempt);
    }
  });

  it.each(CONFIG_FILES)(
    '%s opts out of every data class in the installed DataCollection type',
    async (file) => {
      const required = (await installedDataCollectionFields()).filter((f) => !(f in NOT_A_DATA_CLASS));
      const configured = configuredDataCollection(await readConfig(file));
      expect(configured.size, `${file}: parsed no fields from dataCollection`).toBeGreaterThan(0);
      for (const field of required) {
        const value = configured.get(field);
        expect(
          value,
          `${file} does not set dataCollection.${field}; an omitted field falls back to Sentry's permissive default`,
        ).toBeDefined();
        expect(value, `${file} sets dataCollection.${field} to "${value}", which is not an opt-out`).toMatch(
          OPT_OUT_VALUE,
        );
      }
    },
  );

  it.each(CONFIG_FILES)(
    '%s sets no dataCollection field the installed SDK does not define',
    async (file) => {
      // A renamed field (v11 `queryParams` → `urlQueryParams`) leaves the old
      // key in place doing nothing while the new one falls back to its default.
      const known = new Set(await installedDataCollectionFields());
      const unknown = [...configuredDataCollection(await readConfig(file)).keys()].filter((k) => !known.has(k));
      expect(unknown, `${file} sets dataCollection keys the SDK ignores`).toEqual([]);
    },
  );

  // Any of these literals inside a config means a field was flipped back ON.
  // (None collide with unrelated config: the AI integration uses
  // `recordInputs`/`recordOutputs`, not `inputs:`/`outputs:`.)
  const FORBIDDEN_OPT_INS = [
    'userInfo: true',
    'cookies: true',
    'urlQueryParams: true',
    'stackFrameVariables: true',
    'request: true',
    'response: true',
    'inputs: true',
    'outputs: true',
  ] as const;

  // Strip block + line comments so the guards inspect ACTIVE config only. The
  // configs intentionally DOCUMENT the migration in prose (e.g. "Migrated off
  // the deprecated `sendDefaultPii: false`"), so a raw-text scan would conflate
  // explanatory comments with real Sentry.init options.
  function stripComments(src: string): string {
    return src
      .replace(/\/\*[\s\S]*?\*\//g, '') // block comments (incl. JSDoc)
      .replace(/\/\/.*$/gm, ''); // line comments
  }

  async function readConfig(file: string): Promise<string> {
    const fs = await import('fs');
    const path = await import('path');
    const raw = fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8');
    return stripComments(raw);
  }

  it.each(CONFIG_FILES)('%s declares a dataCollection block', async (file) => {
    const content = await readConfig(file);
    expect(content).toContain('dataCollection: {');
  });

  it.each(CONFIG_FILES)(
    '%s never flips a dataCollection field back on',
    async (file) => {
      const content = await readConfig(file);
      for (const optIn of FORBIDDEN_OPT_INS) {
        expect(
          content,
          `${file} re-enables PII via "${optIn}"`,
        ).not.toContain(optIn);
      }
    },
  );

  it.each(CONFIG_FILES)(
    '%s no longer uses the deprecated sendDefaultPii flag',
    async (file) => {
      const content = await readConfig(file);
      expect(content).not.toContain('sendDefaultPii');
    },
  );

  it.each(CONFIG_FILES)(
    '%s keeps scrubSentryEvent as defence-in-depth on beforeSend',
    async (file) => {
      const content = await readConfig(file);
      expect(content).toContain('beforeSend: scrubSentryEvent');
    },
  );
});

describe('@sentry v11 span streaming: beforeSendSpan: scrubSentrySpan is required in every init', () => {
  /**
   * @sentry v11 made span streaming the default. No transaction event is built,
   * so `beforeSendTransaction: scrubSentryEvent` is never called, and without a
   * `beforeSendSpan` every span name and attribute ships unscrubbed: URLs with
   * query strings, header attributes, error text. v11 also ignores a
   * `beforeSendSpan` that does not match the configured lifecycle. A plain
   * function runs only under `'stream'`. So two things are pinned: the hook is
   * wired as an EXECUTABLE line (anchored, comments stripped, counted, per
   * lessons-learned #16), and no config switches the lifecycle in code.
   * `beforeSendTransaction` stays wired on the server and edge configs, because
   * Node and Edge can be switched to `'static'` by the SENTRY_TRACE_LIFECYCLE
   * env var, and then that hook is the one that runs. The browser config must
   * NOT set it: the browser cannot reach `'static'`, so the hook is dead there,
   * and v11 warns about it on every page load.
   */
  const CONFIG_FILES = [
    'sentry.server.config.ts',
    'sentry.edge.config.ts',
    'instrumentation-client.ts',
  ] as const;

  function stripComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  }

  async function readConfig(file: string): Promise<string> {
    const fs = await import('fs');
    const path = await import('path');
    return stripComments(fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8'));
  }

  function countLines(content: string, line: RegExp): number {
    return [...content.matchAll(line)].length;
  }

  it.each(CONFIG_FILES)('%s wires beforeSendSpan: scrubSentrySpan exactly once', async (file) => {
    const content = await readConfig(file);
    expect(
      countLines(content, /^ {4}beforeSendSpan: scrubSentrySpan,$/gm),
      `${file} must route streamed spans through scrubSentrySpan; beforeSendTransaction is a no-op under @sentry v11 span streaming`,
    ).toBe(1);
    // A second, different beforeSendSpan key later in the object would win.
    expect(countLines(content, /^\s*beforeSendSpan\s*:/gm), `${file} sets beforeSendSpan more than once`).toBe(1);
  });

  // Only Node and Edge can reach the static lifecycle (SENTRY_TRACE_LIFECYCLE is
  // read by @sentry/node and @sentry/vercel-edge alone), so only they keep the
  // transaction hook.
  const STATIC_CAPABLE_CONFIG_FILES = ['sentry.server.config.ts', 'sentry.edge.config.ts'] as const;

  it.each(STATIC_CAPABLE_CONFIG_FILES)(
    '%s keeps beforeSendTransaction: scrubSentryEvent for the static lifecycle',
    async (file) => {
      const content = await readConfig(file);
      expect(countLines(content, /^ {4}beforeSendTransaction: scrubSentryEvent,$/gm)).toBe(1);
    },
  );

  it('instrumentation-client.ts does not set beforeSendTransaction (dead in the browser, and v11 warns on every page load)', async () => {
    // The browser cannot enter traceLifecycle 'static', so the hook never runs,
    // and @sentry/core's maybeWarnAboutIgnoredTransactionOptions() prints a
    // console.warn at Client.init() whenever it is set under 'stream'.
    const content = await readConfig('instrumentation-client.ts');
    // Vacuity guard: the file this asserts against really is the Sentry init.
    expect(countLines(content, /^ {4}beforeSendSpan: scrubSentrySpan,$/gm)).toBe(1);
    expect(content).not.toMatch(/\bbeforeSendTransaction\b/);
    expect(content).not.toMatch(/\bignoreTransactions\b/);
  });

  it.each(CONFIG_FILES)('%s does not set traceLifecycle or wrap the span hook', async (file) => {
    // `traceLifecycle: 'static'` makes v11 ignore the unwrapped scrubSentrySpan,
    // and withStaticSpan(...) makes it ignored under the default 'stream'.
    const content = await readConfig(file);
    expect(content).not.toMatch(/\btraceLifecycle\b/);
    expect(content).not.toMatch(/\bwithStaticSpan\b/);
  });

  it('scrubSentrySpan is exported by sentryConfig and actually scrubs', async () => {
    const { scrubSentrySpan } = await import('@/lib/monitoring/sentryConfig');
    const span = scrubSentrySpan({
      name: 'GET /x',
      attributes: { 'url.full': 'https://a.example/x?token=leakme' },
    });
    expect(JSON.stringify(span)).not.toContain('leakme');
  });
});

describe('Sentry Logs scrubber gap: beforeSendLog: scrubSentryLog is required unconditionally', () => {
  /**
   * `Sentry.logger.*` calls route through a SEPARATE delivery pipeline
   * (`beforeSendLog`) that `beforeSend` / `beforeSendTransaction` — and
   * therefore `scrubSentryEvent` — never touch. Without a `beforeSendLog`
   * scrubber, a stray log call could ship a prompt, BYOK key, or PII
   * unredacted, bypassing the F03/F04 posture.
   *
   * This used to be gated on `content.includes('enableLogs: true')`, which
   * coupled the scrubber requirement to a line that @sentry/core was already
   * making redundant (the default flipped to TRUE in 10.71.0). @sentry v11 then
   * REMOVED the `enableLogs` option outright: logs are captured whenever
   * `Sentry.logger.*` is called, and there is no switch — on or off — left to
   * grep for. That makes the scrubber pin (below) the ONLY control on the
   * pipeline, so it is asserted unconditionally for every init, and a second
   * pin (below that) fails if a config ever grows an `enableLogs` line again:
   * on v11 it would be a silent no-op that reads as though it gates something.
   */
  const CONFIG_FILES = [
    'sentry.server.config.ts',
    'sentry.edge.config.ts',
    'instrumentation-client.ts',
  ] as const;

  function stripComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  }

  async function readConfig(file: string): Promise<string> {
    const fs = await import('fs');
    const path = await import('path');
    const raw = fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8');
    return stripComments(raw);
  }

  it.each(CONFIG_FILES)(
    '%s wires beforeSendLog: scrubSentryLog',
    async (file) => {
      const content = await readConfig(file);
      expect(
        content,
        `${file} initializes Sentry but does not route Sentry Logs through scrubSentryLog — Sentry.logger.* bypasses scrubSentryEvent, and @sentry v11 has no enableLogs option, so there is no opt-in line gating the pipeline`,
      ).toContain('beforeSendLog: scrubSentryLog');
    },
  );

  it('no config carries an enableLogs line — @sentry v11 has no such option', async () => {
    // v11 removed `enableLogs` (logs ship on every Sentry.logger.* call). An
    // `enableLogs: true` would be a no-op that READS like an opt-in, and an
    // `enableLogs: false` would be a no-op that READS like an opt-out — either
    // one lets a reader believe the pipeline is gated when only the scrubber
    // above stands between a stray log and the wire. The pin covers both
    // spellings by rejecting the key itself, on ACTIVE config only (comments
    // are stripped by readConfig, so this prose does not trip it).
    const carrying = await Promise.all(
      CONFIG_FILES.map(async (f) => [f, (await readConfig(f)).includes('enableLogs')] as const),
    );
    const offenders = carrying.filter(([, has]) => has).map(([f]) => f);
    expect(
      offenders,
      `these configs still set enableLogs, which @sentry v11 no longer reads: ${offenders.join(', ')} — remove it; Sentry.logger.* ships regardless and beforeSendLog is the only control`,
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// PF-1053: Sentry Metrics scrubber gap — metrics are ON BY DEFAULT
// ---------------------------------------------------------------------------

describe('PF-1053: Sentry Metrics require beforeSendMetric: scrubSentryMetric', () => {
  /**
   * Metrics are a THIRD delivery pipeline, independent of both `beforeSend`
   * (scrubSentryEvent) and `beforeSendLog` (scrubSentryLog). Two facts make the
   * scrubber load-bearing rather than precautionary:
   *
   *   1. Metrics have no enable flag: @sentry v11 has no `enableMetrics` option
   *      (nor `enableLogs`), so there is no opt-in line to grep for. Any
   *      `Sentry.metrics.*` call anywhere in the tree ships immediately.
   *   2. The SDK auto-attaches the active scope's `user.id`, `user.email`, and
   *      `user.name` to EVERY metric — unconditionally, and BEFORE the hook
   *      runs (@sentry/core `metrics/internal.js` → `_enrichMetricAttributes`).
   *      `dataCollection.userInfo: false` does NOT gate this; it is read at
   *      envelope time and governs server-side IP inference only. So
   *      beforeSendMetric is the only place the stamping can be removed.
   *      Nothing calls `Sentry.setUser()` in web/src today, so this is
   *      defense-in-depth against the first caller, not a live leak.
   *
   * So the requirement is unconditional: every init that could emit a metric —
   * all three — must route metrics through the scrubber.
   */
  const CONFIG_FILES = [
    'sentry.server.config.ts',
    'sentry.edge.config.ts',
    'instrumentation-client.ts',
  ] as const;

  function stripComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  }

  async function readConfig(file: string): Promise<string> {
    const fs = await import('fs');
    const path = await import('path');
    const raw = fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8');
    return stripComments(raw);
  }

  it.each(CONFIG_FILES)(
    '%s wires beforeSendMetric: scrubSentryMetric',
    async (file) => {
      const content = await readConfig(file);
      expect(
        content,
        `${file} does not route Sentry Metrics through scrubSentryMetric — metrics are enabled by default and the SDK attaches user.email/user.name to every one`,
      ).toContain('beforeSendMetric: scrubSentryMetric');
    },
  );

  it.each(CONFIG_FILES)(
    '%s uses the top-level beforeSendMetric, not the deprecated _experiments form',
    async (file) => {
      const content = await readConfig(file);
      // `_experiments.beforeSendMetric` still works but is @deprecated in
      // @sentry/core 10.x; the top-level option wins when both are present, so a
      // future removal of the experimental key would silently unhook the scrubber.
      expect(content).not.toContain('_experiments');
    },
  );

  it('keeps the requirement honest: no config silently opts out of metrics', async () => {
    // The pin above is unconditional because metrics default ON. If a future
    // edit set `enableMetrics: false` somewhere, the scrubber assertion for that
    // file would become busywork rather than protection — surface that here
    // instead of letting the two drift apart unnoticed.
    const optedOut = await Promise.all(
      CONFIG_FILES.map(async (f) => (await readConfig(f)).includes('enableMetrics: false')),
    );
    expect(optedOut.filter(Boolean)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// PF-967 (#8956): Sentry feedback widget config must stay pinned
// ---------------------------------------------------------------------------

describe('PF-967: Sentry feedback widget config must stay pinned', () => {
  /**
   * The feedback widget's host element id and the #sentry-feedback CSS rules in
   * globals.css are a coupled pair: the CSS overrides the widget's default
   * --z-index of 100000 (which would paint over every app surface, including
   * CookieConsent and toasts) and lifts the trigger above the fixed
   * MobileToolbar on small screens. Dropping `id` from the integration, or the
   * CSS block, silently reverts the widget to painting over everything.
   * `showBranding: false` is the no-vendor-attribution policy applied to the
   * widget footer.
   */
  function stripComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  }

  async function readFile(file: string): Promise<string> {
    const fs = await import('fs');
    const path = await import('path');
    return fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8');
  }

  it('instrumentation-client.ts registers feedbackIntegration with the pinned id and no branding', async () => {
    const content = stripComments(await readFile('instrumentation-client.ts'));
    expect(content).toContain('feedbackIntegration(');
    expect(
      content,
      'feedbackIntegration must pin id: sentry-feedback — the globals.css layering rules target that element id',
    ).toContain("id: 'sentry-feedback'");
    expect(
      content,
      'feedbackIntegration must set showBranding: false (no vendor attribution in product UI)',
    ).toContain('showBranding: false');
    expect(
      content,
      'feedbackIntegration must set enableScreenshot: false — feedback screenshots are raw page captures with no masking pipeline (unlike replay maskAllText, #8001), so a screenshot taken while ApiKeyManager shows a freshly-generated MCP key would ship the plaintext credential to Sentry',
    ).toContain('enableScreenshot: false');
  });

  it('globals.css carries the #sentry-feedback layering override', async () => {
    // Raw read — the assertions target CSS declarations, not comments, and the
    // JS comment-stripping regex would also eat CSS /* */ blocks.
    const css = await readFile('src/app/globals.css');
    expect(
      css,
      'globals.css must style #sentry-feedback — without it the widget defaults to z-index 100000 over every app surface',
    ).toContain('#sentry-feedback');
    expect(
      css,
      'the widget must sit above bottom chrome (z-30) but below CookieConsent/AchievementToast (z-50); sonner toasts use their own stylesheet default (999999999) and are above everything regardless',
    ).toContain('--z-index: 40');
    expect(
      css,
      'globals.css must hide the feedback trigger while the cookie banner is visible — CookieConsent (z-50) anchors at the same bottom-right corner and would fully cover the z-40 trigger for first-time visitors',
    ).toContain("body:has([aria-label='Cookie consent']) #sentry-feedback");
  });

  it('CookieConsent keeps the aria-label the feedback-trigger hide rule is coupled to', async () => {
    // The globals.css :has() selector targets this exact aria-label; renaming
    // it in the component silently re-breaks the covered-trigger bug.
    const consent = await readFile('src/components/CookieConsent.tsx');
    expect(
      consent,
      'CookieConsent must keep aria-label="Cookie consent" — the #sentry-feedback hide rule in globals.css selects on it',
    ).toContain('aria-label="Cookie consent"');
  });
});

// ---------------------------------------------------------------------------
// Sentry profiling: every prerequisite is silent when missing
// ---------------------------------------------------------------------------

describe('Sentry profiling config must stay pinned', () => {
  /**
   * Profiling has an unusual failure mode: EVERY prerequisite fails SILENTLY.
   * A version skew, a missing header, a bundled native addon, or an unset
   * sample rate each produce zero profiles, zero errors, and zero log lines —
   * the feature simply never reports and nothing tells you why. These pins turn
   * each silent prerequisite into a red test.
   *
   * The four independent prerequisites:
   *   1. `@sentry/profiling-node` must resolve to the SAME version as
   *      `@sentry/nextjs` (Sentry ships them as a matched pair; a skew fails
   *      silently at load).
   *   2. `@sentry/profiling-node` must be externalized from the server bundle —
   *      it is a native `.node` addon Turbopack cannot bundle. Next 16.2.12
   *      already externalizes it by default (it is listed under "Native Node.js
   *      addons" in next/dist/lib/server-external-packages.jsonc), so the
   *      explicit entry is redundant TODAY and is pinned here precisely because
   *      that built-in list is an implementation detail: if a Next upgrade drops
   *      the entry, the only symptom is an opaque native-binary bundling error.
   *   3. Browser profiling is gated behind the `Document-Policy: js-profiling`
   *      response header. Without it the JS Self-Profiling API is unavailable
   *      and `browserProfilingIntegration()` no-ops even in Chromium.
   *   4. `profileSessionSampleRate` must be set wherever profiling is enabled —
   *      it defaults to 0, i.e. profiling on with nothing ever collected.
   *
   * Plus one hard constraint: the Edge runtime cannot load native addons, so
   * `nodeProfilingIntegration` must never appear in the edge config.
   */

  function stripComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  }

  async function readSource(file: string): Promise<string> {
    const fs = await import('fs');
    const path = await import('path');
    return stripComments(fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8'));
  }

  /**
   * Assert `profileSessionSampleRate` is present AND that every rate it can
   * resolve to is non-zero.
   *
   * A bare `toContain('profileSessionSampleRate')` pins only the key name, which
   * makes the pin vacuous against the exact regression it names: the SDK default
   * is 0, so `profileSessionSampleRate: 0` — or `IS_PROD ? 0 : 1.0`, which
   * disables profiling in production only — leaves the substring intact and the
   * test green while collecting nothing. Both configs assign a ternary, so every
   * numeric literal in the assignment is a rate this build can actually use and
   * each one has to be checked.
   */
  function expectNonZeroProfileSampleRate(source: string, label: string): void {
    const match = source.match(/profileSessionSampleRate:\s*([^,\n]+)/);
    expect(
      match,
      `${label}: profileSessionSampleRate must be assigned — it defaults to 0, so profiling enabled without it collects nothing, silently`,
    ).not.toBeNull();

    const rates = (match![1].match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
    expect(
      rates.length,
      `${label}: profileSessionSampleRate must resolve to numeric literals this test can verify, got "${match![1].trim()}"`,
    ).toBeGreaterThan(0);

    for (const rate of rates) {
      expect(
        rate,
        `${label}: profileSessionSampleRate resolves to ${rate} on at least one branch of "${match![1].trim()}" — a zero rate is indistinguishable from profiling being off`,
      ).toBeGreaterThan(0);
    }
  }

  it('pins @sentry/profiling-node to the same declared range as @sentry/nextjs', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8'),
    ) as { dependencies?: Record<string, string> };

    const nextjsRange = pkg.dependencies?.['@sentry/nextjs'];
    const profilingRange = pkg.dependencies?.['@sentry/profiling-node'];

    // Shape-asserted, not merely truthy: a non-string or a garbage value would
    // satisfy toBeTruthy() while telling us nothing about what npm will install.
    expect(nextjsRange, '@sentry/nextjs must be a declared dependency').toMatch(
      /^[\^~]?\d+\.\d+\.\d+/,
    );
    expect(
      profilingRange,
      '@sentry/profiling-node must be a declared dependency — nodeProfilingIntegration is imported from it',
    ).toMatch(/^[\^~]?\d+\.\d+\.\d+/);
    expect(
      profilingRange,
      'the two ranges must be IDENTICAL strings so npm can never resolve them to different versions — Sentry ships @sentry/nextjs and @sentry/profiling-node as a matched pair and a skew fails silently at load',
    ).toBe(nextjsRange);
  });

  it('resolves both Sentry packages to the same version in the root lockfile', async () => {
    // The manifest ranges matching is necessary but not sufficient: the ranges
    // are carets, so the LOCKFILE is what decides the installed pair. A relock
    // that floated one node and not the other is exactly the silent skew this
    // guards. Single-root-lockfile monorepo — the lockfile lives at the repo
    // root, one level above web/.
    const fs = await import('fs');
    const path = await import('path');
    const lock = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), '..', 'package-lock.json'), 'utf-8'),
    ) as { packages: Record<string, { version?: string }> };

    const nextjs = lock.packages['node_modules/@sentry/nextjs']?.version;
    const profiling = lock.packages['node_modules/@sentry/profiling-node']?.version;

    // Exact-version shape, not truthiness — a lockfile node must carry a
    // concrete resolved version, and asserting that is what makes the
    // equality check below meaningful.
    expect(nextjs, '@sentry/nextjs must be present in the root lockfile').toMatch(
      /^\d+\.\d+\.\d+/,
    );
    expect(
      profiling,
      '@sentry/profiling-node must be present in the root lockfile — a manifest entry without a locked node means npm ci installs nothing',
    ).toMatch(/^\d+\.\d+\.\d+/);
    expect(
      profiling,
      `lockfile skew: @sentry/nextjs resolves to ${nextjs} but @sentry/profiling-node resolves to ${profiling} — mismatched versions make nodeProfilingIntegration fail silently`,
    ).toBe(nextjs);
  });

  it('never loads nodeProfilingIntegration in the Edge runtime', async () => {
    const edge = await readSource('sentry.edge.config.ts');
    expect(
      edge,
      'the Edge runtime cannot load native addons — nodeProfilingIntegration must never appear in sentry.edge.config.ts',
    ).not.toContain('nodeProfilingIntegration');
    expect(
      edge,
      '@sentry/profiling-node must never be imported into the Edge bundle',
    ).not.toContain('@sentry/profiling-node');
  });

  it('wires nodeProfilingIntegration with a sample rate in the Node runtime', async () => {
    const server = await readSource('sentry.server.config.ts');
    expect(server).toContain('nodeProfilingIntegration');
    expect(
      server,
      'profileLifecycle must be "trace" so profiles auto-attach to sampled spans; without it profiling stays in manual mode and collects nothing',
    ).toContain("profileLifecycle: 'trace'");
    expectNonZeroProfileSampleRate(server, 'sentry.server.config.ts');
  });

  it('registers browserProfilingIntegration AFTER browserTracingIntegration', async () => {
    const client = await readSource('instrumentation-client.ts');
    expect(client).toContain('browserProfilingIntegration');
    expectNonZeroProfileSampleRate(client, 'instrumentation-client.ts');

    const tracingAt = client.indexOf('browserTracingIntegration');
    const profilingAt = client.indexOf('browserProfilingIntegration');
    expect(tracingAt).toBeGreaterThanOrEqual(0);
    expect(
      profilingAt,
      'browserProfilingIntegration must be listed AFTER browserTracingIntegration — registered before it, profileSessionSampleRate is silently ignored',
    ).toBeGreaterThan(tracingAt);
  });

  it('externalizes the native profiling addon from the server bundle', async () => {
    const config = await readSource('next.config.ts');
    expect(
      config,
      '@sentry/profiling-node ships a native .node addon Turbopack cannot bundle. Next currently externalizes it by default, so this explicit entry is deliberate redundancy: it keeps the requirement declared here if a Next upgrade ever drops it from server-external-packages.jsonc, where the only symptom would be an opaque native-binary bundling error',
    ).toContain('serverExternalPackages');
    expect(config).toContain('"@sentry/profiling-node"');
  });

  it('imports withSentryConfig from the @sentry/nextjs/config entry, not the runtime root', async () => {
    // #8947: `@sentry/nextjs/config` is the v11 entry for build-time config
    // helpers. The runtime root still re-exports `withSentryConfig` on 10.x, so
    // a revert (an editor auto-import, say) would type-check and build; only
    // this pin sees it. Anchored to an executable import line, not a
    // containment grep a comment could satisfy (lessons-learned #16).
    const config = await readSource('next.config.ts');
    const importLines = config
      .split('\n')
      .filter((line) => /^import\s*\{[^}]*\bwithSentryConfig\b[^}]*\}\s*from\s*["'][^"']+["']/.test(line));
    expect(importLines, 'exactly one executable withSentryConfig import').toHaveLength(1);
    expect(importLines[0]).toMatch(/from\s*["']@sentry\/nextjs\/config["']/);
  });

  it('serves the Document-Policy header browser profiling requires', async () => {
    const config = await readSource('next.config.ts');
    expect(
      config,
      'the JS Self-Profiling API is gated behind `Document-Policy: js-profiling` — without the header browserProfilingIntegration no-ops silently, even in Chromium',
    ).toContain('Document-Policy');
    expect(config).toContain('js-profiling');
  });
});

/**
 * #9736: the Sentry redactor is INJECTED, and only a source check can see it.
 *
 * `sentryConfig.ts` runs in all three runtimes, including the browser through
 * `instrumentation-client.ts`. Routing its `scrubString` through `redactSecrets`
 * dragged a ~1,200-line server module — environment enumeration, tree traversal,
 * index-mapped decoders — into the client bundle and pushed total JS past its
 * hard limit, for a capability that can match nothing in a browser.
 *
 * So the module defaults to a shape-only pass and the server and edge configs
 * install the deep one. NO RUNTIME TEST CAN CATCH A MISSING INSTALL: both
 * redactors have the same signature, the shallow one succeeds on every input,
 * and every event still comes back scrubbed — just without the exact-value half.
 * That is the silent-downgrade shape this repo keeps paying for, so it is pinned
 * on the source, the way the MCP bridge's literal-member-expression gate is.
 */
describe('#9736: the deep Sentry redactor is installed server-side and not imported client-side', () => {
  /**
   * Read a file with its COMMENTS STRIPPED, so every pin below asserts
   * EXECUTABLE code.
   *
   * Anchoring to line start rejected a line comment but not a block comment:
   * wrapping the install in a block comment still matched
   * `/^setSentryDeepRedactor\(/m`, because the call keeps its own line inside
   * the block. So the pin stayed green with the install gone — the same
   * containment weakness one round earlier, one spelling further along.
   * Stripping closes both at once.
   *
   * The strip is itself checked: one that ate the file would make every
   * `not.toContain` pass and every `toMatch` fail for the wrong reason, which
   * is a scan over nothing reading as coverage (lessons-learned #9).
   */
  const read = async (file: string) => {
    const fs = await import('fs');
    const path = await import('path');
    const raw = fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8');
    const stripped = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(stripped.trim().length).toBeGreaterThan(100);
    return stripped;
  };

  it.each(['sentry.server.config.ts', 'sentry.edge.config.ts'])(
    '%s installs redactSecrets as the deep redactor',
    async (file) => {
      const content = await read(file);
      // An EXECUTABLE call at top level, not containment. `toContain` passed a
      // commented-out call when I mutation-tested this assertion: the name
      // stays byte-present in the comment while the install is gone. That is
      // the containment-grep weakness this repo documents for its CI gates,
      // and it applies just as well to a source pin.
      expect(
        content,
        `${file} must CALL setSentryDeepRedactor — without it the shape-only default stays, every event still scrubs, and nothing fails while the exact-value half is silently gone`,
      ).toMatch(/^setSentryDeepRedactor\(/m);
      expect(content).toMatch(/^import\s+\{[^}]*\bredactSecrets\b[^}]*\}\s+from/m);
    },
  );

  it('instrumentation-client.ts does not pull redactSecrets into the browser bundle', async () => {
    const content = await read('instrumentation-client.ts');
    expect(content).not.toContain('redactSecrets');
    expect(content).not.toContain('setSentryDeepRedactor');
  });

  it('sentryConfig.ts imports only the client-safe shapes module', async () => {
    const content = await read('src/lib/monitoring/sentryConfig.ts');
    expect(content).toContain("from '@/lib/security/redactShapes'");
    // A value import of redactSecrets here is the bundle edge itself. `import
    // type` is erased and would be harmless, so the assertion is scoped to the
    // value form rather than to the word appearing anywhere in the file.
    expect(content).not.toMatch(/import\s+\{[^}]*\bredactSecrets\b[^}]*\}\s+from/);
  });
});
