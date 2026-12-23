import { afterEach, expect, it, vi } from 'vitest';
import { getBooleanFlag } from '@/lib/flags/posthogFlags';
import { arePublishedScriptsOn } from '../publishedScripts';

vi.mock('@/lib/flags/posthogFlags', async (original) => {
  const actual = await original<typeof import('@/lib/flags/posthogFlags')>();
  return { ...actual, getBooleanFlag: vi.fn(actual.getBooleanFlag) };
});
afterEach(() => { vi.unstubAllEnvs(); });

it('is off when flags are not configured, or have not been read yet', () => {
  expect(arePublishedScriptsOn()).toBe(false);
  vi.stubEnv('POSTHOG_PERSONAL_API_KEY', 'phx_test');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test');
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  expect(arePublishedScriptsOn()).toBe(false);
  vi.unstubAllGlobals();
});

it('follows the flag', () => {
  vi.mocked(getBooleanFlag).mockReturnValueOnce(true);
  expect(arePublishedScriptsOn()).toBe(true);
  expect(getBooleanFlag).toHaveBeenLastCalledWith('published-game-scripts', false);
});
