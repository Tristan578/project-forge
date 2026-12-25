/**
 * The list in scripts/engine-build-changes.mjs has to know every file that "WASM Build" is made
 * of. The job runs this itself, first: every change that could make the list too short, in the
 * engine, in the job or in the list, runs the job.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ENGINE_BUILD_PATHS, isEngineBuildPath } from '../engine-build-changes.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
const tracked = (...patterns) =>
  execFileSync('git', ['ls-files', '--', ...patterns], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter(Boolean);
const withoutComments = (text) => text.split('\n').filter((line) => !/^\s*(#|\/\/|\/?\*)/.test(line)).join('\n');

/** The text of a job, up to the next key at its level. */
function job(workflow, name) {
  const block = read(workflow).split(`\n  ${name}:\n`)[1]?.split(/\n  [\w-]+:\n/)[0];
  assert.ok(block, `${workflow} has no job ${name}`);
  return withoutComments(block);
}

test('the list knows every script and workflow that the job runs or reads', () => {
  const known = new Set(tracked('scripts', '.github/workflows'));
  const mentioned = (text) => (text.match(/(?:scripts|\.github\/workflows)\/[\w./-]*\w/g) ?? []).filter((file) => known.has(file));
  const found = new Set(['.github/workflows/quality-gates.yml', ...mentioned(job('.github/workflows/quality-gates.yml', 'build-wasm'))]);
  // A Set also visits what is added on the way: the files that those scripts name. Not those
  // of a test, which names files to say that they do not belong here.
  for (const file of found) if (!/\.yml$|\.test\.mjs$/.test(file)) for (const next of mentioned(withoutComments(read(file)))) found.add(next);
  // The derivation itself works: these three are named by the job, and cd.yml only by the key script.
  for (const file of ['scripts/install-wasm-bindgen-cli.sh', 'scripts/verify-engine-wasm.mjs', 'scripts/engine-wasm-cache-key.sh', '.github/workflows/cd.yml']) {
    assert.ok(found.has(file), `not derived: ${file}`);
  }
  assert.deepEqual([...found].filter((file) => !isEngineBuildPath(file)), []);
});

/** The paths in a Rust source that lead out of its own directory, without the way up. */
const pathsUpward = (source) => [...source.matchAll(/"\/?(?:\.\.\/)+([\w.@-]+\/[^"\n]*)"/g)].map(([, name]) => name);

test('every way to write a path out of the engine is seen', () => {
  assert.deepEqual(pathsUpward('Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/src/a.ts")'), ['web/src/a.ts']);
  assert.deepEqual(pathsUpward('include_str!("../../../web/src/b.json")'), ['web/src/b.json']);
  assert.deepEqual(pathsUpward('include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../web/src/c.json"))'), ['web/src/c.json']);
  assert.deepEqual(pathsUpward('let own = "/src/core/commands"; let up = "..";'), []);
});

test('the list knows every file outside the engine that the Rust code reads', () => {
  const outside = new Set();
  const all = tracked().filter((file) => !file.startsWith('engine/'));
  for (const source of tracked('engine/*.rs', '.transform-gizmo-fork/*.rs')) {
    for (const name of pathsUpward(read(source))) {
      for (const file of all) if (file === name || file.startsWith(name.endsWith('/') ? name : `${name}/`)) outside.add(file);
    }
  }
  assert.ok(outside.has('web/src/lib/scripting/scriptAllowlist.ts'));
  assert.ok(outside.has('web/src/hooks/events/__tests__/fixtures/terrainChanged.json'));
  assert.deepEqual([...outside].filter((file) => !isEngineBuildPath(file)), []);
});

test('the list knows the path dependencies of the engine', () => {
  const dependencies = [...read('engine/Cargo.toml').matchAll(/\bpath\s*=\s*"\.\.\/([^"]+)"/g)].map(([, name]) => `${name}/`);
  assert.ok(dependencies.length > 0);
  assert.deepEqual(dependencies.filter((name) => !isEngineBuildPath(name)), []);
});

test('the list has no path that is gone, and matches whole names', () => {
  const files = tracked();
  for (const known of ENGINE_BUILD_PATHS) assert.ok(files.some((file) => file === known || (known.endsWith('/') && file.startsWith(known))), known);
  assert.equal(isEngineBuildPath('engine/src/lib.rs'), true);
  for (const file of ['engine-notes.md', 'web/engine/x.ts', 'package-lock.json', 'scripts/check-npm-audit.sh', '.github/workflows/ci.yml', 'scripts/verify-engine-wasm.mjs.bak']) {
    assert.equal(isEngineBuildPath(file), false, file);
  }
});

test('the command answers true or false, and an empty list is not "nothing changed"', () => {
  const run = (input) => execFileSync(process.execPath, [path.join(ROOT, 'scripts/engine-build-changes.mjs')], { input, encoding: 'utf8' }).trim();
  assert.equal(run('docs/a.md\nengine/src/lib.rs\n'), 'true');
  assert.equal(run('docs/a.md\npackage-lock.json\n'), 'false');
  assert.equal(run(''), 'true');
});

test('the job runs exactly for this list, and runs this test first', () => {
  const block = job('.github/workflows/quality-gates.yml', 'build-wasm');
  assert.deepEqual(block.match(/^    if:.*$/gm), ['    if: inputs.engine-changed']);
  assert.doesNotMatch(block, /continue-on-error/);
  const commands = block.match(/^        run:.*$|^      - run:.*$/gm);
  assert.equal(commands[0], '        run: node --test scripts/__tests__/engine-build-changes.test.mjs');
  assert.match(job('.github/workflows/ci.yml', 'quality-gates'), /^      engine-changed: \$\{\{ fromJSON\(needs\.ci-gate\.outputs\.needs-engine-build\) \}\}$/m);
});
