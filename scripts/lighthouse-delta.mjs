#!/usr/bin/env node
/**
 * Lighthouse effects delta gate (#10446). Used by the lighthouse-delta job in
 * .github/workflows/quality-gates.yml.
 *
 *   node scripts/lighthouse-delta.mjs collect <out> \
 *     --off <URL> --off-dir <web dir> --off-log <file> \
 *     --on <URL> --on-dir <web dir> --on-log <file>
 *   node scripts/lighthouse-delta.mjs compare <out>
 *
 * PAUSED until #10589: no code reads NEXT_PUBLIC_EFFECTS and the landing page
 * renders no ambient effects, so both builds behave the same and a red result
 * can only be noise.
 *
 * Why it does not compare medians of three: on the CI runner the landing page
 * scores in one of two modes, about 20 points apart. Which mode a run gets is
 * decided by a race between the first paint and the page's own scripts: when
 * the paint loses, Lighthouse's simulated throttling counts those scripts as
 * blocking it, and the largest paint goes from 1.4 s to 5.0 s. FCP and TBT stay
 * the same (22 runs in CI, #10590). In 55 CI jobs about one warm run in five was slow, and more
 * than half of the first runs on a fresh server. A median of three reports the
 * slow mode whenever two runs draw it, on either side.
 *
 * So the gate warms both servers, alternates the sides, runs each eleven times,
 * and fails when effects-on is worse by more than MAX_DELTA in either of:
 *   - the third-best run. It reads slow only if nine of eleven runs were slow.
 *     It catches a regression that lowers every run, and one that makes the
 *     slow mode the normal one.
 *   - the mean. It catches a regression that hits the common mode harder than
 *     the rare one, where a few rare runs would carry the third-best.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const RUNS_PER_SIDE = 11;
const COMPARED_RANK = 3;
const MAX_DELTA = 0.10;
// Absorbs floating-point subtraction only: 0.8 - 0.7 is a little over 0.1.
const ROUNDING = 1e-9;

const SIDES = ['off', 'on'];
const LHCI_DIR = '.lighthouseci';
const RUN_TIMEOUT_MS = 120_000;
const SERVER_TIMEOUT_MS = 60_000;
// The job has 25 minutes, and installs and builds come first. 24 runs take 3 to
// 5 minutes; stopping here still leaves time to upload the reports.
const COLLECT_DEADLINE_MS = 10 * 60_000;
const LOG_TAIL_LINES = 40;

const isReport = file => file.startsWith('lhr-') && file.endsWith('.json');
const listReports = dir => (existsSync(dir) ? readdirSync(dir).filter(isReport).sort() : []);

function parseRun(text, name) {
  const report = JSON.parse(text);
  const score = report?.categories?.performance?.score;
  if (!Number.isFinite(score) || score < 0 || score > 1 || report.runtimeError) {
    throw new Error(`Invalid Lighthouse performance result in ${name}. Inspect collection errors and re-run.`);
  }
  if (!report.requestedUrl) throw new Error(`No requestedUrl in ${name}.`);
  return { report, score, origin: new URL(report.requestedUrl).origin };
}

function describeRun(side, name, { report, score }) {
  const audit = id => report.audits?.[id]?.numericValue;
  const observed = report.audits?.metrics?.details?.items?.[0] ?? {};
  const show = (value, digits = 0) => (Number.isFinite(value) ? value.toFixed(digits) : 'n/a');
  const ms = value => (Number.isFinite(value) ? `${value.toFixed(0)}ms` : 'n/a');
  // "paint" and "load" are what the browser really did, before Lighthouse
  // simulates a slow phone. The slow mode shows a late paint. "cpu" is
  // Lighthouse's benchmark index of the runner: higher is faster, no unit.
  return [
    side.padEnd(3), name, `score=${show(score * 100)}/100`,
    `FCP=${ms(audit('first-contentful-paint'))}`,
    `LCP=${ms(audit('largest-contentful-paint'))}`,
    `TBT=${ms(audit('total-blocking-time'))}`,
    `CLS=${show(audit('cumulative-layout-shift'), 3)}`,
    `SI=${ms(audit('speed-index'))}`,
    `observed paint=${ms(observed.observedFirstContentfulPaint)}`,
    `load=${ms(observed.observedLoad)}`,
    `cpu=${show(report.environment?.benchmarkIndex)}`,
  ].join(' ');
}

/** off on | on off | off on ... so that neither side always runs first. */
export function runOrder(runsPerSide) {
  return Array.from({ length: runsPerSide }, (_, i) => (i % 2 === 0 ? SIDES : [...SIDES].reverse())).flat();
}

/** The text of the single report that `lhci collect --numberOfRuns=1` wrote. */
export function takeReport(dir) {
  const files = listReports(dir);
  if (files.length !== 1) throw new Error(`Expected 1 Lighthouse report in ${dir}, found ${files.length}.`);
  return readFileSync(join(dir, files[0]), 'utf8');
}

/** Why a spawned lhci failed, or null when it succeeded. */
export function lhciFailure(result, timeoutMs) {
  if (result.error?.code === 'ETIMEDOUT') return `timed out after ${Math.round(timeoutMs / 1000)} s`;
  if (result.error) return result.error.message;
  if (result.signal) return `was killed by ${result.signal}`;
  return result.status === 0 ? null : `exited with code ${result.status}`;
}

function measureWithLhci(url, timeoutMs) {
  rmSync(LHCI_DIR, { recursive: true, force: true });
  const result = spawnSync('lhci', [
    'collect', `--url=${url}`, '--numberOfRuns=1',
    '--settings.chromeFlags=--headless --no-sandbox --disable-gpu',
  ], { encoding: 'utf8', timeout: timeoutMs });
  const failure = lhciFailure(result, timeoutMs);
  if (failure) throw new Error(`lhci collect for ${url} ${failure}.\n${result.stdout ?? ''}${result.stderr ?? ''}`);
  return takeReport(LHCI_DIR);
}

async function waitForServer(url) {
  const deadline = Date.now() + SERVER_TIMEOUT_MS;
  for (;;) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      await response.arrayBuffer();
      if (response.ok) return;
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) throw new Error(`No successful response from ${url} in ${SERVER_TIMEOUT_MS / 1000}s.`);
    await new Promise(done => setTimeout(done, 1000));
  }
}

function tail(file) {
  if (!file || !existsSync(file)) return '(no server output)';
  return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-LOG_TAIL_LINES).join('\n') || '(no server output)';
}

function readBuildId(dir) {
  const file = join(dir, '.next', 'BUILD_ID');
  if (!existsSync(file)) throw new Error(`No Next.js build in ${dir}: ${file} is missing.`);
  return readFileSync(file, 'utf8').trim();
}

/** `sides` maps "off" and "on" to { url, dir, log }. */
export async function collect({
  out, sides, measure = measureWithLhci, waitFor = waitForServer, log = console.log,
  now = Date.now, deadlineMs = COLLECT_DEADLINE_MS,
}) {
  const deadline = now() + deadlineMs;
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty. Remove the earlier reports first.`);
  const [offId, onId] = SIDES.map(side => readBuildId(sides[side].dir));
  if (offId === onId) throw new Error(`Both directories hold the same build, ${offId}.`);
  log(`Builds: effects off ${offId}, effects on ${onId}`);
  for (const side of SIDES) mkdirSync(join(out, side), { recursive: true });
  for (const side of SIDES) {
    try {
      await waitFor(sides[side].url);
    } catch (error) {
      throw new Error(`${error.message}\nLast output of the effects-${side} server:\n${tail(sides[side].log)}`, { cause: error });
    }
  }

  const attempt = side => {
    const left = deadline - now();
    if (left <= 0) throw new Error(`Collection passed its deadline of ${deadlineMs / 60_000} minutes.`);
    return measure(sides[side].url, Math.min(RUN_TIMEOUT_MS, left));
  };
  // One retry for a run that lhci could not finish. A finished run is never
  // repeated, whatever it scored.
  const run = side => {
    try {
      return attempt(side);
    } catch (error) {
      log(`Retrying once. Effects-${side}: ${error.message}`);
      return attempt(side);
    }
  };

  // The first run on a fresh server is slow far more often than later ones.
  for (const side of SIDES) log(`warm-up, not counted: ${describeRun(side, '--', parseRun(run(side), 'warm-up'))}`);

  for (const [i, side] of runOrder(RUNS_PER_SIDE).entries()) {
    const text = run(side);
    const name = `lhr-${String(i + 1).padStart(2, '0')}.json`;
    // Saved before it is checked, so that a broken report gets uploaded too.
    writeFileSync(join(out, side, name), text);
    log(describeRun(side, name, parseRun(text, name)));
  }
}

function readSide(out, side) {
  const dir = join(out, side);
  const files = listReports(dir);
  if (files.length !== RUNS_PER_SIDE) {
    throw new Error(`Expected ${RUNS_PER_SIDE} Lighthouse reports in ${dir}, found ${files.length}. Re-run collection.`);
  }
  const runs = files.map(file => ({ file, ...parseRun(readFileSync(join(dir, file), 'utf8'), join(dir, file)) }));
  const origins = new Set(runs.map(run => run.origin));
  if (origins.size !== 1) throw new Error(`Reports in ${dir} come from different servers: ${[...origins].join(', ')}.`);
  return { runs, origin: runs[0].origin };
}

const COMPARISONS = [
  [`Third-best of ${RUNS_PER_SIDE} runs`, scores => [...scores].sort((a, b) => b - a)[COMPARED_RANK - 1]],
  [`Mean of ${RUNS_PER_SIDE} runs`, scores => scores.reduce((sum, score) => sum + score, 0) / scores.length],
];

/** Returns true when the effects stay within the budget. */
export function compare(out) {
  const [off, on] = SIDES.map(side => readSide(out, side));
  if (off.origin === on.origin) throw new Error(`Both sides measured the same server, ${off.origin}.`);
  for (const [side, { runs }] of [['off', off], ['on', on]]) {
    for (const run of runs) console.log(describeRun(side, run.file, run));
  }
  const points = value => (value * 100).toFixed(1);
  let passed = true;
  for (const [name, statistic] of COMPARISONS) {
    const [offScore, onScore] = [off, on].map(({ runs }) => statistic(runs.map(run => run.score)));
    const delta = offScore - onScore;
    console.log(`${name}: effects off ${points(offScore)}, effects on ${points(onScore)}, delta ${points(delta)} points`);
    if (delta > MAX_DELTA + ROUNDING) {
      console.error(`FAIL: ${name}: effects-on has a ${points(delta)} point regression (max allowed: ${MAX_DELTA * 100})`);
      passed = false;
    }
  }
  if (!passed) console.error('Until #10589, both builds behave the same, so this difference is noise: run this job again.');
  if (passed) console.log('PASS: Effects delta within acceptable range');
  return passed;
}

const SIDE_OPTIONS = SIDES.flatMap(side => [side, `${side}-dir`, `${side}-log`]);

async function main(args) {
  const { values, positionals: [command, out] } = parseArgs({
    args, allowPositionals: true,
    options: Object.fromEntries(SIDE_OPTIONS.map(name => [name, { type: 'string' }])),
  });
  if (command === 'collect' && out && SIDE_OPTIONS.every(name => values[name])) {
    const sides = Object.fromEntries(SIDES.map(side => [side, { url: values[side], dir: values[`${side}-dir`], log: values[`${side}-log`] }]));
    return collect({ out, sides });
  }
  if (command === 'compare' && out) {
    if (!compare(out)) process.exitCode = 1;
    return undefined;
  }
  throw new Error(`Usage: lighthouse-delta.mjs compare <out> | collect <out> ${SIDE_OPTIONS.map(name => `--${name} <value>`).join(' ')}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
