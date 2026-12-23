import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { RUNS_PER_SIDE, collect, runOrder, takeReport } from '../lighthouse-delta.mjs';

const SCRIPT = fileURLToPath(new URL('../lighthouse-delta.mjs', import.meta.url));
const workflow = readFileSync(new URL('../../.github/workflows/quality-gates.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const URLS = { off: 'http://localhost:3000', on: 'http://localhost:3001' };

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-lighthouse-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const report = (side, score, extra = {}) => JSON.stringify({
  requestedUrl: `${URLS[side]}/`,
  categories: { performance: { score } },
  audits: { 'largest-contentful-paint': { numericValue: 1205 } },
  ...extra,
});
const reports = (side, scores) => scores.map(score => report(side, score));

/** Run the command CI runs, on report files laid out as `collect` leaves them. */
function compare(t, off, on) {
  const out = tempDir(t);
  for (const [side, files] of [['off', off], ['on', on]]) {
    if (files === undefined) continue;
    mkdirSync(join(out, side));
    files.forEach((body, i) => writeFileSync(join(out, side, `lhr-${i}.json`), body));
  }
  const result = spawnSync(process.execPath, [SCRIPT, 'compare', out], { encoding: 'utf8', timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}
const compareScores = (t, off, on) => compare(t, reports('off', off), reports('on', on));

/** `slow` runs in the slow mode, the rest in the fast one, in a fixed shuffle. */
function twoModes(fast, slow, slowRuns) {
  return Array.from({ length: RUNS_PER_SIDE }, (_, i) => ((i * 4) % RUNS_PER_SIDE < slowRuns ? slow : fast) / 100);
}
const flat = score => Array(RUNS_PER_SIDE).fill(score);

// --- The comparison -------------------------------------------------------

// Median pairs (off / on) that CI reported for changes that touch neither the
// landing page nor the effects. Every run lands in a fast or a slow mode, so a
// median of three reports whichever mode came up twice.
for (const [off, on] of [[98, 79], [95, 77], [80, 98], [98, 98], [99, 81], [89, 77], [77, 96]]) {
  test(`passes when both sides mix the modes that CI reported as ${off} / ${on}`, t => {
    const fast = Math.max(off, on);
    const slow = Math.min(off, on, 81);
    // The unlucky draw: the slow mode wins the median on one side only.
    const mostlySlow = twoModes(fast, slow, 7);
    const mostlyFast = twoModes(fast, slow, 2);
    assert.equal([...mostlySlow].sort((a, b) => a - b)[5], slow / 100, 'fixture must defeat a median');
    for (const [a, b] of [[mostlyFast, mostlySlow], [mostlySlow, mostlyFast]]) {
      const result = compareScores(t, a, b);
      assert.equal(result.status, 0, result.stdout + result.stderr);
    }
  });
}

test('fails a real regression that slows both modes by more than ten points', t => {
  const result = compareScores(t, twoModes(98, 79, 3), twoModes(87, 68, 3));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /11\.0 point regression/);
});

test('fails a regression that forces nearly every run into the slow mode', t => {
  assert.equal(compareScores(t, twoModes(98, 79, 3), twoModes(98, 79, 10)).status, 1);
  assert.equal(compareScores(t, twoModes(98, 79, 3), twoModes(98, 79, 9)).status, 1);
});

test('fails nearly all slow runs even when the other side is noisy too', t => {
  const result = compareScores(t, twoModes(98, 79, 5), twoModes(98, 79, 9));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /best first/);
  assert.doesNotMatch(result.stderr, /Mean of/);
});

test('fails the reported medians when every run agrees with them', t => {
  assert.equal(compareScores(t, flat(0.98), flat(0.79)).status, 1);
  assert.equal(compareScores(t, flat(0.95), flat(0.77)).status, 1);
});

test('fails a regression that the rare mode hides from the third-best run', t => {
  // Seen with a blocked main thread: the common mode lost more than the rare one.
  const on = twoModes(75, 88, 3);
  assert.equal([...on].sort((a, b) => b - a)[2], 0.88, 'fixture must defeat the third-best run');
  const result = compareScores(t, twoModes(97, 78, 2), on);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Mean of 11 runs/);
  assert.doesNotMatch(result.stderr, /best first/);
});

test('one lucky run does not hide a regression', t => {
  assert.equal(compareScores(t, flat(0.98), [1, ...flat(0.79).slice(1)]).status, 1);
});

test('accepts exactly ten points and refuses eleven, at every score', t => {
  assert.equal(compareScores(t, flat(0.8), flat(0.7)).status, 0);
  assert.equal(compareScores(t, flat(0.98), flat(0.88)).status, 0);
  assert.equal(compareScores(t, flat(0.8), flat(0.69)).status, 1);
});

test('passes when effects-on scores higher, and keeps a legitimate zero', t => {
  assert.equal(compareScores(t, flat(0.7), flat(0.98)).status, 0);
  assert.equal(compareScores(t, flat(0), flat(0)).status, 0);
});

test('prints the score and metrics of every run', t => {
  const { stdout } = compareScores(t, flat(0.98), flat(0.97));
  assert.equal((stdout.match(/^(off|on) .*LCP=1205 /gm) ?? []).length, RUNS_PER_SIDE * 2);
  for (const name of ['FCP', 'LCP', 'TBT', 'CLS', 'SI', 'paint', 'load', 'cpu']) assert.match(stdout, new RegExp(`${name}=`));
});

// --- Broken input must fail, on either side -------------------------------

const rest = (side) => reports(side, flat(0.9).slice(1));
for (const [name, broken] of [
  ['missing directory', () => undefined],
  ['empty directory', () => []],
  ['incomplete sample', rest],
  ['extra stale report', side => [...rest(side), ...reports(side, [0.9, 0.9])]],
  ['malformed JSON', side => ['{', ...rest(side)]],
  ['missing score', side => [JSON.stringify({ requestedUrl: URLS[side] }), ...rest(side)]],
  ['null score', side => [report(side, null), ...rest(side)]],
  ['string score', side => [report(side, '0.9'), ...rest(side)]],
  ['negative score', side => [report(side, -0.1), ...rest(side)]],
  ['score over one', side => [report(side, 1.1), ...rest(side)]],
  ['non-finite score', side => [report(side, 0.9).replace('"score":0.9', '"score":1e400'), ...rest(side)]],
  ['runtime error', side => [report(side, 0.9, { runtimeError: { code: 'NO_FCP' } }), ...rest(side)]],
  ['report of the other server', side => [...rest(side), report(side === 'off' ? 'on' : 'off', 0.9)]],
]) {
  test(`fails on ${name} in either collection`, t => {
    assert.equal(compare(t, broken('off'), reports('on', flat(0.9))).status, 1);
    assert.equal(compare(t, reports('off', flat(0.9)), broken('on')).status, 1);
  });
}

test('fails when both sides measured the same server', t => {
  const result = compare(t, reports('off', flat(0.9)), reports('off', flat(0.9)));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /same server/);
});

test('refuses an unknown command', () => {
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'nope'], { timeout: 10000 }).status, 1);
});

// --- The collection -------------------------------------------------------

test('alternates the sides and swaps which one goes first', () => {
  const order = runOrder(RUNS_PER_SIDE);
  assert.deepEqual(order.slice(0, 8), ['off', 'on', 'on', 'off', 'off', 'on', 'on', 'off']);
  for (const side of ['off', 'on']) assert.equal(order.filter(s => s === side).length, RUNS_PER_SIDE);
});

test('warms both servers, discards those runs, and archives the rest per side', async t => {
  const out = join(tempDir(t), 'reports');
  const calls = [];
  await collect({
    out, urls: URLS, log: () => {},
    waitFor: async url => { calls.push(`wait ${url}`); },
    measure: url => {
      calls.push(url);
      return report(url === URLS.off ? 'off' : 'on', 0.9);
    },
  });
  const { off, on } = URLS;
  assert.deepEqual(calls.slice(0, 6), [`wait ${off}`, `wait ${on}`, off, on, off, on]);
  assert.equal(calls.length, 2 + 2 + RUNS_PER_SIDE * 2);
  for (const side of ['off', 'on']) assert.equal(readdirSync(join(out, side)).length, RUNS_PER_SIDE);
  // The real gate must accept what the real collector wrote.
  const result = spawnSync(process.execPath, [SCRIPT, 'compare', out], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
});

test('refuses to collect over reports of an earlier run', async t => {
  const out = tempDir(t);
  writeFileSync(join(out, 'stale.json'), '{}');
  await assert.rejects(collect({ out, urls: URLS, log: () => {}, waitFor: async () => {}, measure: () => report('off', 1) }), /not empty/);
});

test('stops at the first run that fails', async t => {
  const out = join(tempDir(t), 'reports');
  await assert.rejects(collect({
    out, urls: URLS, log: () => {}, waitFor: async () => {}, measure: () => { throw new Error('lhci failed'); },
  }), /lhci failed/);
});

test('takes the one report lhci wrote and refuses any other number', t => {
  const dir = tempDir(t);
  assert.throws(() => takeReport(dir), /found 0/);
  writeFileSync(join(dir, 'lhr-1.json'), '{"a":1}');
  writeFileSync(join(dir, 'lhr-1.html'), '');
  assert.equal(takeReport(dir), '{"a":1}');
  writeFileSync(join(dir, 'lhr-2.json'), '{}');
  assert.throws(() => takeReport(dir), /found 2/);
  assert.throws(() => takeReport(join(dir, 'missing')), /found 0/);
});

// --- The workflow runs all of the above -----------------------------------

const job = workflow.match(/\n  lighthouse-delta:\n([\s\S]*?)(?=\n  [a-z][a-z0-9-]*:\n)/)?.[1] ?? '';
const steps = job.split(/\n(?=      - )/).slice(1).map(step => step.split('\n').filter(line => !/^\s*#/.test(line)).join('\n').trimEnd());
const only = (pattern) => {
  const found = steps.filter(step => pattern.test(step));
  assert.equal(found.length, 1, `expected one step matching ${pattern}, found ${found.length}`);
  return { text: found[0], index: steps.indexOf(found[0]) };
};

test('workflow tests, collects, compares and uploads, and can fail', () => {
  const suite = only(/^        run: node --test scripts\/__tests__\/lighthouse-delta\.test\.mjs$/m);
  const collectStep = only(/^        run: node scripts\/lighthouse-delta\.mjs collect lighthouse-reports http:\/\/localhost:3000 http:\/\/localhost:3001$/m);
  const compareStep = only(/^        run: node scripts\/lighthouse-delta\.mjs compare lighthouse-reports$/m);
  const upload = only(/uses: actions\/upload-artifact@/);
  assert.ok(suite.index < collectStep.index && collectStep.index < compareStep.index && compareStep.index < upload.index);
  assert.match(upload.text, /^        if: always\(\)$/m);
  assert.match(upload.text, /^          path: lighthouse-reports\/?$/m);
  for (const step of [suite, collectStep, compareStep]) {
    assert.equal((step.text.match(/^        run:/gm) ?? []).length, 1);
    assert.doesNotMatch(step.text, /^        if:/m);
  }
  assert.doesNotMatch(job, /^\s*continue-on-error:/m);
});

test('workflow serves each build from its own directory, both at once', () => {
  const buildOff = only(/NEXT_PUBLIC_EFFECTS: 'off'/);
  const buildOn = only(/NEXT_PUBLIC_EFFECTS: 'on'/);
  // The second build overwrites web/.next, so the first has to be saved first.
  const save = only(/run: cp -a web\/\.next "\$RUNNER_TEMP\/next-effects-off"$/m);
  const layout = only(/cp -a web web-effects-off\n\s+rm -rf web-effects-off\/\.next\n\s+mv "\$RUNNER_TEMP\/next-effects-off" web-effects-off\/\.next$/);
  const serve = only(/start -p/);
  const collectStep = only(/lighthouse-delta\.mjs collect/);
  assert.match(buildOff.text, /run: npm run build$/m);
  assert.match(buildOn.text, /run: npm run build$/m);
  assert.ok(buildOff.index < save.index && save.index < buildOn.index);
  assert.ok(buildOn.index < layout.index && layout.index < serve.index && serve.index < collectStep.index);
  assert.match(serve.text, /\(cd web-effects-off && .* start -p 3000\) &/);
  assert.match(serve.text, /\(cd web && .* start -p 3001\) &/);
});
