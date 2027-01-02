/**
 * Whether the whole difference between two commits is only version numbers or only coverage
 * thresholds. Then CI can leave out what those numbers cannot change (#10826).
 *
 *     node scripts/number-changes.mjs <base> <head>    # versions, coverage or none
 *
 * versions  the version numbers of our own packages, in their package.json and in the
 *           lockfile, their changelogs, and deleted changesets. The branch
 *           changeset-release/main is made of these.
 * coverage  higher thresholds in web/vitest.config.ts, and the generated lines that repeat
 *           them. The branch auto/coverage-ratchet is made of these.
 * none      anything else.
 *
 * The CONTENT decides, never the name of the branch: every changed file is read on both
 * sides, the numbers are taken out, and the rest has to be the same. An unknown file, a file
 * that changed its mode, an added or deleted file that is not named here, and everything that
 * cannot be read is "none", and then all of CI runs. scripts/resolve-ci-diff-range.sh asks
 * this before anything is installed, so it uses only Node itself.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const VERSION = /^\d+\.\d+\.\d+$/;
const METRICS = ['statements', 'branches', 'functions', 'lines'];
const REGULAR = '100644';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Order counts: the files are written by tools that keep it. */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Take the version out of an object; undefined when it has none that we would write. */
function takeVersion(object) {
  if (!isObject(object) || !VERSION.test(object.version)) return undefined;
  const { version } = object;
  object.version = '';
  return version;
}

function onlyVersions(changes, workspaces) {
  let versions = 0;
  for (const { file, status, before, after } of changes) {
    if (status === 'D') {
      if (!/^\.changeset\/[\w.-]+\.md$/.test(file) || file === '.changeset/README.md') return false;
      continue;
    }
    if (status !== 'M') return false;
    if (workspaces.some((dir) => file === `${dir}/CHANGELOG.md`)) continue;
    if (file === 'package-lock.json') {
      const [old, now] = [JSON.parse(before), JSON.parse(after)];
      for (const lock of [old, now]) for (const dir of workspaces) if (lock.packages?.[dir]) takeVersion(lock.packages[dir]);
      if (!same(old, now)) return false;
      continue;
    }
    if (!workspaces.some((dir) => file === `${dir}/package.json`)) return false;
    const [old, now] = [JSON.parse(before), JSON.parse(after)];
    if (takeVersion(old) === undefined || takeVersion(now) === undefined || !same(old, now)) return false;
    versions += 1;
  }
  return versions > 0;
}

/** The thresholds of web/vitest.config.ts, and the file without them. */
function takeThresholds(source) {
  const blocks = [...source.matchAll(/\bthresholds: \{([^{}]*)\}/g)];
  if (blocks.length !== 1) return undefined;
  const values = {};
  const rest = blocks[0][1].replace(/^( *)(\w+): (\d{1,3}),$/gm, (line, space, name, value) => {
    if (!METRICS.includes(name) || name in values) return line;
    values[name] = Number(value);
    return `${space}${name}: ,`;
  });
  if (Object.keys(values).length !== METRICS.length) return undefined;
  return { values, rest: source.replace(blocks[0][1], () => rest) };
}

const REPEATED_IN = ['.codex/AGENTS.md', '.cursorrules', '.github/copilot-instructions.md', 'AGENTS.md'];

function onlyThresholds(changes) {
  const config = changes.find(({ file }) => file === 'web/vitest.config.ts');
  if (!config || changes.some(({ status }) => status !== 'M')) return false;
  const [old, now] = [takeThresholds(config.before), takeThresholds(config.after)];
  if (!old || !now || old.rest !== now.rest) return false;
  if (METRICS.some((name) => now.values[name] < old.values[name] || now.values[name] > 100)) return false;
  const line = (values) => METRICS.map((name) => `${name} ${values[name]}`).join(' · ');
  return changes.every(({ file, before, after }) => {
    if (file === config.file) return true;
    if (file === 'tools/agentic-sync/canonical.json') {
      const [a, b] = [JSON.parse(before), JSON.parse(after)];
      if (!same(b.facts?.coverageThresholds, now.values)) return false;
      a.facts.coverageThresholds = b.facts.coverageThresholds;
      return same(a, b);
    }
    return REPEATED_IN.includes(file) && before.split(line(old.values)).length === 2 && before.replace(line(old.values), () => line(now.values)) === after;
  });
}

/**
 * @param {{ file: string, status: string, before: string, after: string }[]} changes
 * @param {string[]} workspaces The directories of our own packages.
 * @returns {'versions' | 'coverage' | 'none'}
 */
export function numberChanges(changes, workspaces) {
  try {
    if (changes.length === 0) return 'none';
    if (onlyVersions(changes, workspaces)) return 'versions';
    if (onlyThresholds(changes)) return 'coverage';
  } catch {
    // Not the shape that it should have, so not a proof.
  }
  return 'none';
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });

/** The changed files between two commits, or undefined when one is more than its content. */
export function readChanges(base, head) {
  const fields = git('diff', '--raw', '-z', '--no-renames', '--no-abbrev', base, head).split('\0');
  const changes = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, oldMode, newMode, , , status] = fields[i].match(/^:(\d+) (\d+) (\w+) (\w+) (\w)$/) ?? [];
    const file = fields[i + 1];
    if (!status || oldMode !== REGULAR || (status !== 'D' && newMode !== REGULAR)) return undefined;
    changes.push({ file, status, before: git('show', `${base}:${file}`), after: status === 'D' ? '' : git('show', `${head}:${file}`) });
  }
  return changes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let answer = 'none';
  try {
    const [base, head] = process.argv.slice(2);
    // The packages as the base has them: a change of that list is no version number.
    const lock = JSON.parse(git('show', `${base}:package-lock.json`));
    const workspaces = Object.keys(lock.packages).filter((dir) => dir !== '' && !dir.includes('node_modules'));
    const changes = readChanges(base, head);
    if (changes) answer = numberChanges(changes, workspaces);
  } catch {
    // git could not answer, so there is no proof.
  }
  console.log(answer);
}
