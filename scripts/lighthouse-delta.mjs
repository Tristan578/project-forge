#!/usr/bin/env node
/**
 * Lighthouse effects delta gate (#10446). Used by the lighthouse-delta job in
 * .github/workflows/quality-gates.yml.
 *
 *   node scripts/lighthouse-delta.mjs collect <out> <effects-off URL> <effects-on URL>
 *   node scripts/lighthouse-delta.mjs compare <out>
 *
 * Why it does not compare medians of three: on the CI runner the landing page
 * scores in one of two modes, about 20 points apart. Which mode a run gets is
 * decided by a race between the first paint and the page's own scripts: when
 * the paint loses, Lighthouse's simulated throttling counts those scripts as
 * blocking it. In 55 CI jobs about one warm run in five was slow, and more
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

export const RUNS_PER_SIDE = 11;
const COMPARED_RANK = 3;
const MAX_DELTA = 0.10;
// Absorbs floating-point subtraction only: 0.8 - 0.7 is a little over 0.1.
const ROUNDING = 1e-9;

const SIDES = ['off', 'on'];
const LHCI_DIR = '.lighthouseci';
const RUN_TIMEOUT_MS = 120_000;
const SERVER_TIMEOUT_MS = 60_000;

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
  // "paint" and "load" are what the browser really did, before Lighthouse
  // simulates a slow phone. The slow mode shows a late paint next to them.
  return [
    side.padEnd(3), name, `score=${show(score * 100)}`,
    `FCP=${show(audit('first-contentful-paint'))}`,
    `LCP=${show(audit('largest-contentful-paint'))}`,
    `TBT=${show(audit('total-blocking-time'))}`,
    `CLS=${show(audit('cumulative-layout-shift'), 3)}`,
    `SI=${show(audit('speed-index'))}`,
    `observed paint=${show(observed.observedFirstContentfulPaint)}`,
    `load=${show(observed.observedLoad)}`,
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

function measureWithLhci(url) {
  rmSync(LHCI_DIR, { recursive: true, force: true });
  const result = spawnSync('lhci', [
    'collect', `--url=${url}`, '--numberOfRuns=1',
    '--settings.chromeFlags=--headless --no-sandbox --disable-gpu',
  ], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
  if (result.error || result.status !== 0) {
    throw new Error(`lhci collect failed for ${url} (exit ${result.status}).\n${result.stdout ?? ''}${result.stderr ?? ''}`, { cause: result.error });
  }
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

export async function collect({ out, urls, measure = measureWithLhci, waitFor = waitForServer, log = console.log }) {
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty. Remove the earlier reports first.`);
  for (const side of SIDES) mkdirSync(join(out, side), { recursive: true });
  for (const side of SIDES) await waitFor(urls[side]);

  // The first run on a fresh server is slow far more often than later ones.
  for (const side of SIDES) log(`warm-up, not counted: ${describeRun(side, '--', parseRun(measure(urls[side]), 'warm-up'))}`);

  for (const [i, side] of runOrder(RUNS_PER_SIDE).entries()) {
    const text = measure(urls[side]);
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
  [`Run ${COMPARED_RANK} of ${RUNS_PER_SIDE}, best first`, scores => [...scores].sort((a, b) => b - a)[COMPARED_RANK - 1]],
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
  if (passed) console.log('PASS: Effects delta within acceptable range');
  return passed;
}

async function main([command, out, off, on]) {
  if (command === 'collect' && out && off && on) return collect({ out, urls: { off, on } });
  if (command === 'compare' && out) {
    if (!compare(out)) process.exitCode = 1;
    return undefined;
  }
  throw new Error('Usage: lighthouse-delta.mjs collect <out> <effects-off URL> <effects-on URL> | compare <out>');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
