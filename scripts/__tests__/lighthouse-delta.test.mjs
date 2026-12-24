import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { RUNS_PER_SIDE, collect, lhciFailure, runOrder, takeReport } from '../lighthouse-delta.mjs';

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
  assert.match(result.stderr, /#10589.*run this job again/);
});

test('fails a regression that forces nearly every run into the slow mode', t => {
  assert.equal(compareScores(t, twoModes(98, 79, 3), twoModes(98, 79, 10)).status, 1);
  assert.equal(compareScores(t, twoModes(98, 79, 3), twoModes(98, 79, 9)).status, 1);
});

test('fails nearly all slow runs even when the other side is noisy too', t => {
  const result = compareScores(t, twoModes(98, 79, 5), twoModes(98, 79, 9));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Third-best of 11 runs/);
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
  assert.doesNotMatch(result.stderr, /Third-best of 11 runs/);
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
  assert.equal((stdout.match(/^(off|on) .*LCP=1205ms /gm) ?? []).length, RUNS_PER_SIDE * 2);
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

/** Two build directories and server logs, as the workflow lays them out. */
function fakeSides(t, ids = { off: 'build-a', on: 'build-b' }) {
  const root = tempDir(t);
  return Object.fromEntries(['off', 'on'].map(side => {
    const dir = join(root, side);
    mkdirSync(join(dir, '.next'), { recursive: true });
    writeFileSync(join(dir, '.next', 'BUILD_ID'), ids[side]);
    const log = join(root, `${side}.log`);
    writeFileSync(log, `the ${side} server says hello\n`);
    return [side, { url: URLS[side], dir, log }];
  }));
}
const sideOf = url => (url === URLS.off ? 'off' : 'on');
/** Everything `collect` needs, with fakes that work; override what a test is about. */
const collectWith = (t, options = {}) => {
  const lines = [];
  const all = {
    out: join(tempDir(t), 'reports'), sides: fakeSides(t), log: line => lines.push(line),
    waitFor: async () => {}, measure: url => report(sideOf(url), 0.9), ...options,
  };
  return { lines, out: all.out, done: collect(all) };
};

test('warms both servers, discards those runs, and archives the rest per side', async t => {
  const calls = [];
  const { out, done } = collectWith(t, {
    waitFor: async url => { calls.push(`wait ${url}`); },
    measure: url => { calls.push(url); return report(sideOf(url), 0.9); },
  });
  await done;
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
  await assert.rejects(collectWith(t, { out }).done, /not empty/);
});

test('refuses two copies of one build, and a directory without a build', async t => {
  await assert.rejects(collectWith(t, { sides: fakeSides(t, { off: 'same', on: 'same' }) }).done, /same build, same/);
  const sides = fakeSides(t);
  rmSync(join(sides.on.dir, '.next'), { recursive: true });
  await assert.rejects(collectWith(t, { sides }).done, /No Next\.js build/);
});

test('shows the output of a server that does not answer', async t => {
  const waitFor = async url => { if (url === URLS.on) throw new Error('No successful response'); };
  await assert.rejects(collectWith(t, { waitFor }).done, error => {
    assert.match(error.message, /No successful response[\s\S]*effects-on server:\nthe on server says hello/);
    return true;
  });
});

test('retries a failed run once and says so', async t => {
  let calls = 0;
  const { lines, out, done } = collectWith(t, {
    measure: url => { if (++calls === 5) throw new Error('lhci broke'); return report(sideOf(url), 0.9); },
  });
  await done;
  assert.equal(lines.filter(line => /Retrying once.*lhci broke/.test(line)).length, 1);
  for (const side of ['off', 'on']) assert.equal(readdirSync(join(out, side)).length, RUNS_PER_SIDE);
});

test('stops when the retry fails too', async t => {
  let calls = 0;
  await assert.rejects(collectWith(t, { measure: () => { calls++; throw new Error('lhci broke'); } }).done, /lhci broke/);
  assert.equal(calls, 2);
});

test('does not retry a finished run for its score', async t => {
  let calls = 0;
  await collectWith(t, { measure: url => { calls++; return report(sideOf(url), 0); } }).done;
  assert.equal(calls, 2 + RUNS_PER_SIDE * 2);
});

test('stops at the overall deadline and shortens the last run to fit it', async t => {
  let clock = 0;
  const timeouts = [];
  await assert.rejects(collectWith(t, {
    now: () => clock, deadlineMs: 300_000,
    measure: (url, timeoutMs) => { timeouts.push(timeoutMs); clock += 100_000; return report(sideOf(url), 0.9); },
  }).done, /deadline of 5 minutes/);
  assert.deepEqual(timeouts, [120_000, 120_000, 100_000]);
});

test('says why lhci failed', () => {
  assert.equal(lhciFailure({ status: 0, signal: null }, 120_000), null);
  assert.equal(lhciFailure({ status: 3, signal: null }, 120_000), 'exited with code 3');
  assert.equal(lhciFailure({ status: null, signal: 'SIGKILL' }, 120_000), 'was killed by SIGKILL');
  const timedOut = spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { timeout: 1000 });
  assert.equal(lhciFailure(timedOut, 1000), 'timed out after 1 s');
  assert.match(lhciFailure(spawnSync('no-such-program-for-lhci'), 1000), /ENOENT/);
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

test('workflow collects, compares and uploads, and can fail', () => {
  const collectStep = only(/ node scripts\/lighthouse-delta\.mjs collect lighthouse-reports \\\n/);
  assert.match(collectStep.text, /--off http:\/\/localhost:3000 --off-dir web-effects-off --off-log "\$RUNNER_TEMP\/server-off\.log" \\\n/);
  assert.match(collectStep.text, /--on http:\/\/localhost:3001 --on-dir web --on-log "\$RUNNER_TEMP\/server-on\.log"$/);
  const compareStep = only(/^        run: node scripts\/lighthouse-delta\.mjs compare lighthouse-reports$/m);
  const upload = only(/uses: actions\/upload-artifact@/);
  assert.ok(collectStep.index < compareStep.index && compareStep.index < upload.index);
  assert.match(upload.text, /^        if: always\(\)$/m);
  assert.match(upload.text, /^          path: lighthouse-reports\/?$/m);
  for (const step of [collectStep, compareStep]) {
    assert.equal((step.text.match(/^        run:/gm) ?? []).length, 1);
    assert.doesNotMatch(step.text, /^        if:/m);
  }
  assert.doesNotMatch(job, /^\s*continue-on-error:/m);
});

test('workflow pins the versions of lhci and puppeteer', () => {
  const install = only(/npm install -g @lhci\/cli/).text;
  assert.match(install, /npm install -g @lhci\/cli@\d+\.\d+\.\d+$/m);
  assert.match(install, /npx --yes puppeteer@\d+\.\d+\.\d+ browsers install chrome$/m);
});

test('the gate is paused only by its switch, and says so when it is', () => {
  const read = name => readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const jobLines = pattern => job.match(pattern) ?? [];
  assert.deepEqual(jobLines(/^    if:.*$/gm), ['    if: ${{ !inputs.lighthouse-paused && inputs.web-build-inputs-changed }}']);
  const input = workflow.match(/\n      lighthouse-paused:\n((?:        .*\n)+)/)?.[1] ?? '';
  assert.match(input, /^        type: boolean$/m);
  assert.equal((input.match(/^        default: (true|false)$/gm) ?? []).length, 1, 'the switch must be a literal boolean');
  // The gate and its notice, and no other job: a check that used it would be skipped without a word.
  assert.equal(workflow.match(/^(?! *#).*inputs\.lighthouse-paused/gm)?.length, 2);
  for (const caller of ['ci.yml', 'cd.yml']) assert.doesNotMatch(read(caller), /lighthouse-paused:/, `${caller} must not override the switch`);

  const notice = workflow.match(/\n  lighthouse-paused-notice:\n([\s\S]*?)(?=\n  [a-z][a-z0-9-]*:\n)/)?.[1] ?? '';
  assert.match(notice, /^    name: Lighthouse Effects Delta Gate \(PAUSED - not checked\)$/m);
  assert.deepEqual(notice.match(/^    if:.*$/gm), ['    if: ${{ inputs.lighthouse-paused && inputs.web-build-inputs-changed }}']);
  assert.match(notice, /echo "::warning title=[^"]*NOT checked::[^"]*#10589/);
  assert.match(notice, /GITHUB_STEP_SUMMARY/);

  // A change to the gate's files sets needs-ci, which always runs this job.
  const selfDefense = read('ci.yml').match(/\n  lockfile-sync-tests:\n([\s\S]*?)(?=\n  [a-z][a-z0-9-]*:\n)/)?.[1] ?? '';
  assert.match(selfDefense, /^        run: node --test scripts\/__tests__\/lighthouse-delta\.test\.mjs$/m);
  assert.match(selfDefense, /^    if: .*needs-ci == 'true'/m);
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
  assert.match(serve.text, /\(cd web-effects-off && .* start -p 3000\) > "\$RUNNER_TEMP\/server-off\.log" 2>&1 &/);
  assert.match(serve.text, /\(cd web && .* start -p 3001\) > "\$RUNNER_TEMP\/server-on\.log" 2>&1 &/);
});
