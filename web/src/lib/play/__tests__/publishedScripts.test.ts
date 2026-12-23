import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: vi.fn() }));

const fetchFlags = vi.fn();
const flag = (active: boolean) => async () => Response.json({
  flags: [{ key: 'published-game-scripts', active, filters: { groups: [{ properties: [], rollout_percentage: 100 }] } }],
});
let scripts: typeof import('../publishedScripts');

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubEnv('POSTHOG_PERSONAL_API_KEY', 'phx_test');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test');
  vi.stubGlobal('fetch', fetchFlags.mockReset().mockRejectedValue(new Error('offline')));
  // A server that has just started.
  vi.resetModules();
  scripts = await import('../publishedScripts');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('is off when flags are not configured, and asks nobody', async () => {
  vi.stubEnv('POSTHOG_PERSONAL_API_KEY', '');
  expect(await scripts.arePublishedScriptsOn()).toBe(false);
  expect(fetchFlags).not.toHaveBeenCalled();
});

it('is off when the flag could never be read, or does not exist', async () => {
  expect(await scripts.arePublishedScriptsOn()).toBe(false);
  vi.advanceTimersByTime(31_000);
  fetchFlags.mockResolvedValue(Response.json({ flags: [] }));
  expect(await scripts.arePublishedScriptsOn()).toBe(false);
});

it('follows the flag', async () => {
  fetchFlags.mockImplementation(flag(true));
  expect(await scripts.arePublishedScriptsOn()).toBe(true);
  fetchFlags.mockImplementation(flag(false));
  vi.advanceTimersByTime(31_000);
  // This one still has the last value, and starts the read.
  await scripts.arePublishedScriptsOn();
  await vi.advanceTimersByTimeAsync(0);
  expect(await scripts.arePublishedScriptsOn()).toBe(false);
});

it('goes off a few minutes after PostHog can no longer be read, and does not wait for it each time', async () => {
  fetchFlags.mockImplementation(flag(true));
  expect(await scripts.arePublishedScriptsOn()).toBe(true);
  fetchFlags.mockReset().mockRejectedValue(new Error('offline'));
  await vi.advanceTimersByTimeAsync(scripts.SCRIPTS_FLAG_MAX_AGE_MS);
  expect(await scripts.arePublishedScriptsOn()).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(await scripts.arePublishedScriptsOn()).toBe(false);
  const reads = fetchFlags.mock.calls.length;
  for (let i = 0; i < 5; i += 1) expect(await scripts.arePublishedScriptsOn()).toBe(false);
  expect(fetchFlags).toHaveBeenCalledTimes(reads);

  fetchFlags.mockImplementation(flag(true));
  await vi.advanceTimersByTimeAsync(31_000);
  expect(await scripts.arePublishedScriptsOn()).toBe(true);
});

it('is on for the first visitor of a server that was quiet for an hour', async () => {
  fetchFlags.mockImplementation(flag(true));
  expect(await scripts.arePublishedScriptsOn()).toBe(true);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(await scripts.arePublishedScriptsOn()).toBe(true);
});

it.each([['development', 'on', true], ['development', 'true', false], ['production', 'on', false], ['test', 'on', false]])(
  'in %s with PUBLISHED_GAME_SCRIPTS=%s is %s without PostHog', async (environment, value, expected) => {
    vi.stubEnv('NODE_ENV', environment);
    vi.stubEnv('PUBLISHED_GAME_SCRIPTS', value);
    expect(await scripts.arePublishedScriptsOn()).toBe(expected);
  },
);
