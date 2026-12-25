/** V8's garbage collection of WebAssembly code must stay off in both test pools (#10664). */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const setFlagsFromString = vi.hoisted(() => vi.fn());
vi.mock('node:v8', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:v8')>();
  return { ...actual, default: { ...actual, setFlagsFromString }, setFlagsFromString };
});

describe('WebAssembly code garbage collection in the test pools', () => {
  beforeAll(() => vi.resetModules());
  afterAll(() => vi.resetModules());

  it('is switched off by loading the config of the thread pool', async () => {
    const { default: config } = await import('../../vitest.config.node');
    // Threads share the flags of the process that starts them, which is the one
    // that loads this config. Another pool needs `execArgv` instead.
    expect(config.test?.pool).toBe('threads');
    expect(setFlagsFromString.mock.calls).toEqual([['--no-wasm-code-gc']]);
  });

  it('is switched off in every child process of the fork pool', async () => {
    const { default: config } = await import('../../vitest.config.jsdom');
    expect(config.test?.pool).toBe('forks');
    expect(config.test?.execArgv).toContain('--no-wasm-code-gc');
  });

  it('is only here for Node 24', () => {
    const major = Number.parseInt(readFileSync(resolve('../.node-version'), 'utf8'), 10);
    // Node 26 has the fix in V8 (nodejs/node#66366). When this fails, delete
    // web/vitest.wasm-code-gc.ts, its two uses and this file.
    expect(major, 'Remove the WebAssembly code GC workaround').toBeLessThan(26);
  });

  it('uses a flag that this version of Node knows', () => {
    const options = execFileSync(process.execPath, ['--v8-options'], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      cwd: resolve('.'),
    });
    expect(options).toMatch(/^\s*--wasm-code-gc \(/m);
  });
});
