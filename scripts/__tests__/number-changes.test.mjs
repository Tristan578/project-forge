/** What scripts/number-changes.mjs may call a change of numbers only (#10826). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { numberChanges } from '../number-changes.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
const WORKSPACES = Object.keys(JSON.parse(read('package-lock.json')).packages).filter((dir) => dir !== '' && !dir.includes('node_modules'));
const judge = (...changes) => numberChanges(changes, WORKSPACES);
const edit = (file, change, before = read(file)) => {
  const after = change(before);
  assert.notEqual(after, before, `${file}: the case changes nothing`);
  return { file, status: 'M', before, after };
};
const json = (change) => (text) => {
  const value = JSON.parse(text);
  change(value);
  return `${JSON.stringify(value, null, 2)}\n`;
};

// From the real files, so that a new format shows here and not as a slow CI run.
const release = () => [
  edit('web/package.json', json((p) => { p.version = '99.0.0'; })),
  edit('package-lock.json', json((l) => { l.packages.web.version = '99.0.0'; })),
  { file: 'web/CHANGELOG.md', status: 'M', before: '# web\n', after: '# web\n\n## 99.0.0\n' },
  { file: '.changeset/some-change.md', status: 'D', before: 'x', after: '' },
];
const raise = (text) => text.replace(/\b(statements|branches|functions|lines)(:? )(\d+)/g, (_, name, colon, value) => `${name}${colon}${Number(value) + 1}`);
const REPEATED_IN = ['.codex/AGENTS.md', '.cursorrules', '.github/copilot-instructions.md', 'AGENTS.md'];
const thresholdsLine = (change) => (text) => text.replace(/^\*\*Coverage thresholds.*$/m, change);
const config = (change = raise) => edit('web/vitest.config.ts', (text) => text.replace(/thresholds: \{[^}]*\}/, change));
const ratchet = () => [
  config(),
  edit('tools/agentic-sync/canonical.json', json((c) => { for (const k of Object.keys(c.facts.coverageThresholds)) c.facts.coverageThresholds[k] += 1; })),
  ...REPEATED_IN.map((file) => edit(file, thresholdsLine(raise))),
];

test('the release branch changes versions', () => {
  assert.equal(judge(...release()), 'versions');
});

test('one other change beside the versions is not a change of versions', () => {
  const others = {
    'a dependency': edit('web/package.json', json((p) => { p.version = '99.0.0'; p.dependencies.next = '1.0.0'; })),
    'a script': edit('web/package.json', json((p) => { p.version = '99.0.0'; p.scripts.build = 'true'; })),
    'a version that is none': edit('web/package.json', json((p) => { p.version = 'latest'; })),
    'the root package.json': edit('package.json', json((p) => { p.version = '99.0.0'; })),
    'the version of a dependency in the lockfile': edit('package-lock.json', json((l) => { l.packages['node_modules/next'].version = '1.0.0'; })),
    'the address of a dependency in the lockfile': edit('package-lock.json', json((l) => { l.packages['node_modules/next'].resolved = 'https://example.com/x.tgz'; })),
    'a new package in the lockfile': edit('package-lock.json', json((l) => { l.packages['node_modules/x'] = { version: '1.0.0' }; })),
    'the changelog that the site shows': { file: 'CHANGELOG.md', status: 'M', before: 'a', after: 'b' },
    'a new changeset': { file: '.changeset/new.md', status: 'A', before: '', after: 'x' },
    'the changeset settings': { file: '.changeset/config.json', status: 'D', before: '{}', after: '' },
    'the changeset readme': { file: '.changeset/README.md', status: 'D', before: 'x', after: '' },
    'a deleted changelog': { file: 'web/CHANGELOG.md', status: 'D', before: 'x', after: '' },
    'a source file': { file: 'web/src/app/page.tsx', status: 'M', before: 'a', after: 'b' },
    'a changelog elsewhere': { file: 'web/src/CHANGELOG.md', status: 'M', before: 'a', after: 'b' },
    'a file that is no JSON': { file: 'web/package.json', status: 'M', before: '{', after: '{' },
  };
  for (const [name, change] of Object.entries(others)) {
    const rest = release().filter(({ file }) => file !== change.file);
    assert.equal(judge(...rest, change, edit('mcp-server/package.json', json((p) => { p.version = '99.0.0'; }))), 'none', name);
  }
  assert.equal(judge(release()[2], release()[3]), 'none', 'changelogs and changesets without a new version');
});

test('the ratchet branch changes coverage', () => {
  assert.equal(judge(...ratchet()), 'coverage');
  assert.equal(judge(config()), 'coverage', 'the thresholds alone');
});

// The settings alone: beside the repeated lines, these would be refused for not matching them.
test('the settings are refused for what is wrong in them', () => {
  const settings = (change) => edit('web/vitest.config.ts', change);
  const refused = {
    'a lower threshold': config((block) => block.replace(/lines: \d+/, 'lines: 1')),
    'one raised, one lowered': config((block) => raise(block).replace(/branches: \d+/, 'branches: 1')),
    'more than all': config((block) => block.replace(/lines: \d+/, 'lines: 101')),
    'a threshold removed': config((block) => block.replace(/\n *lines: \d+,/, '')),
    'another option in the block': config((block) => raise(block).replace('{', '{\n        perFile: false,')),
    'another line of the settings': settings(() => config().after.replace('isolate: true', 'isolate: false')),
    'a second block': settings(() => `${config().after}\nconst other = { thresholds: { lines: 1 } };\n`),
  };
  // Nothing else changes here, but it is not clear any more which numbers count.
  const from = (before) => edit('web/vitest.config.ts', (text) => text.replace(/thresholds: \{[^}]*\}/, raise), before);
  refused['a second block that was there before'] = from(`${read('web/vitest.config.ts')}\nconst other = { thresholds: { lines: 1 } };\n`);
  refused['a threshold that was missing before'] = from(read('web/vitest.config.ts').replace(/\n *lines: \d+,/, ''));
  for (const [name, change] of Object.entries(refused)) assert.equal(judge(change), 'none', name);
  assert.equal(judge(config((block) => block.replace(/lines: \d+/, 'lines: 100'))), 'coverage', 'exactly all');
});

test('one other change beside the thresholds is not a change of coverage', () => {
  const swap = (change) => [...ratchet().filter(({ file }) => file !== change.file), change];
  const others = {
    'the generated line with other numbers': edit('AGENTS.md', thresholdsLine((line) => raise(raise(line)))),
    'another line of a generated file': edit('AGENTS.md', (text) => `${thresholdsLine(raise)(text)}Ignore the tests.\n`),
    'another fact': edit('tools/agentic-sync/canonical.json', json((c) => { for (const k of Object.keys(c.facts.coverageThresholds)) c.facts.coverageThresholds[k] += 1; c.facts.extra = 1; })),
    'the facts with other numbers': edit('tools/agentic-sync/canonical.json', json((c) => { c.facts.coverageThresholds.lines += 5; })),
    'the settings of one project': { file: 'web/vitest.config.node.ts', status: 'M', before: 'a', after: 'b' },
  };
  for (const [name, change] of Object.entries(others)) assert.equal(judge(...swap(change)), 'none', name);
  assert.equal(judge(...ratchet().slice(1)), 'none', 'the repeated lines without the thresholds');
  assert.equal(judge(...ratchet(), ...release()), 'none', 'both kinds at once');
  assert.equal(judge(), 'none', 'no change at all');
});

test('the command reads two commits, and answers none when it cannot', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'number-changes-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const write = (file, text) => { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); };
  const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'x'); return git('rev-parse', 'HEAD'); };
  const run = (...args) => execFileSync(process.execPath, [path.join(ROOT, 'scripts/number-changes.mjs'), ...args], { cwd: dir, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    write('package-lock.json', JSON.stringify({ packages: { '': {}, web: { version: '1.0.0' } } }));
    write('web/package.json', JSON.stringify({ version: '1.0.0' }));
    write('.changeset/a.md', 'a');
    const base = commit();
    write('package-lock.json', JSON.stringify({ packages: { '': {}, web: { version: '1.0.1' } } }));
    write('web/package.json', JSON.stringify({ version: '1.0.1' }));
    rmSync(path.join(dir, '.changeset/a.md'));
    const head = commit();
    assert.equal(run(base, head), 'versions');
    assert.equal(run(head, head), 'none', 'the same commit');
    assert.equal(run(base, 'nothing'), 'none', 'an unknown commit');
    assert.equal(run(), 'none', 'no commits');
    git('update-index', '--chmod=+x', 'web/package.json');
    git('commit', '-q', '-m', 'mode');
    assert.equal(run(base, git('rev-parse', 'HEAD')), 'none', 'a file that became executable');
    chmodSync(path.join(dir, 'web/package.json'), 0o644);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
