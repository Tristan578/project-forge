/** @vitest-environment node */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { REQUIRED_WORKER_POLICY } from '../scriptWorkerPolicy';

type Violation = Pick<SecurityPolicyViolationEvent, 'disposition' | 'effectiveDirective' | 'originalPolicy'>;
const posted = vi.fn();
let report: (event: Violation) => void;

/** A worker whose browser refuses what the probe tries, or not. */
async function probe({ loads = false, connects = false } = {}) {
  vi.stubGlobal('postMessage', posted);
  vi.stubGlobal('addEventListener', (_type: string, listener: typeof report) => { report = listener; });
  vi.stubGlobal('importScripts', () => { if (!loads) throw new Error('refused'); });
  vi.stubGlobal('fetch', async () => { if (!connects) throw new Error('refused'); });
  await import('../policyProbe');
}
const violation: Violation = { disposition: 'enforce', effectiveDirective: 'connect-src', originalPolicy: REQUIRED_WORKER_POLICY };

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  posted.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('is locked in when the browser names our policy as the reason', async () => {
  await probe();
  report(violation);
  await vi.advanceTimersByTimeAsync(0);
  expect(posted).toHaveBeenCalledExactlyOnceWith({ type: 'policy', locked: true });
});

it.each<[string, Parameters<typeof probe>[0], Partial<Violation> | null]>([
  ['nothing is refused', { loads: true, connects: true }, null],
  ['scripts can be loaded', { loads: true }, {}],
  ['it can connect', { connects: true }, {}],
  ['the browser names no reason', {}, null],
  ['the policy is another one', {}, { originalPolicy: "default-src * 'unsafe-eval'" }],
  ['the policy has one more directive', {}, { originalPolicy: `${REQUIRED_WORKER_POLICY}; script-src-elem *` }],
  ['the policy only reports', {}, { disposition: 'report' }],
  ['only something else was refused', {}, { effectiveDirective: 'script-src-elem' }],
])('is not locked in when %s', async (_why, browser, event) => {
  await probe(browser);
  if (event) report({ ...violation, ...event });
  await vi.advanceTimersByTimeAsync(2000);
  expect(posted).toHaveBeenCalledExactlyOnceWith({ type: 'policy', locked: false });
});
