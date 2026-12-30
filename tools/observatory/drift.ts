/**
 * What a change does to the inventory (#9752): `node drift.ts <commit it starts from>`.
 *
 * It lists the routes, commands and events that come and go, and fails for a gap that the
 * change makes. It compares with the commit that the change starts from, and not with a list
 * in the repository: a gap that is on main stops nobody, and two changes never collide in
 * such a list. It needs git and Node alone, so CI can run it on every change.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractEdges, isEdgeSource, type Contract, type EdgeKind, type EdgeResult } from './edges.ts';
import { bindOperations, type OperationsResult, type ProgramDomain } from './operations.ts';
import { findMentions, findRoot, gapDetails, LINK_GAPS, mapFiles, parseAliases, readInventory, resolveCapabilityId, type Gap } from './scan.ts';

/** What the inventory itself is made of. */
const OWN_FILES = ['capabilityRules.ts', 'aliases.json', 'operations.json'].map((name) => `tools/observatory/${name}`);

/** @returns All files of the commit, and the text of those that the inventory reads. */
function readCommit(repoRoot: string, commit: string): { tracked: string[]; text: Map<string, string> } {
  const git = (args: string[], input?: string) => execFileSync('git', args, { cwd: repoRoot, input, maxBuffer: 1 << 30 });
  const tracked = git(['ls-tree', '-r', '-z', '--name-only', commit]).toString('utf8').split('\0').filter(Boolean);
  const files = tracked.filter((file) => isEdgeSource(file) || OWN_FILES.includes(file));
  const out = git(['cat-file', '--batch'], files.map((file) => `${commit}:${file}\n`).join(''));
  const text = new Map<string, string>();
  let at = 0;
  for (const file of files) {
    const end = out.indexOf('\n', at);
    const size = Number(out.toString('utf8', at, end).split(' ')[2]);
    text.set(file, out.toString('utf8', end + 1, end + 1 + size));
    at = end + size + 2;
  }
  return { tracked, text };
}

/**
 * The gaps that the commit has already, by the rules that it has itself. By the rules of the
 * change, a gap that a change to the rules makes would look like one that was always there.
 */
async function gapsOf(tracked: string[], rulesText: string | undefined, aliases: string | undefined, program: ProgramDomain[]): Promise<Set<string>> {
  if (rulesText === undefined) return new Set();
  const dir = mkdtempSync(join(tmpdir(), 'inventory-'));
  try {
    // The rules import types alone, so they load from anywhere.
    const file = join(dir, 'rules.mts');
    writeFileSync(file, rulesText);
    const rules = await import(pathToFileURL(file).href) as typeof import('./capabilityRules.ts');
    const { gaps } = mapFiles(tracked, rules, parseAliases(JSON.parse(aliases ?? '{"aliases":[]}')), program);
    return new Set(gaps.map((gap) => JSON.stringify(gap)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function offered({ edges }: EdgeResult, contract: Contract, kind: EdgeKind): string[] {
  return edges.filter((edge) => edge.contract === contract && edge.kind === kind).map(({ name }) => name);
}

/** @returns The names that come and go. Not a problem by itself. */
export function describeChange(before: EdgeResult, after: EdgeResult): string[] {
  const contracts: [string, Contract, EdgeKind][] = [['Routes', 'route', 'serves'], ['Commands', 'command', 'serves'], ['Events', 'event', 'emits']];
  return contracts.flatMap(([label, contract, kind]) => {
    const [was, is] = [offered(before, contract, kind), offered(after, contract, kind)];
    const changes = [...is.filter((name) => !was.includes(name)).map((name) => `+${name}`), ...was.filter((name) => !is.includes(name)).map((name) => `-${name}`)];
    return changes.length > 0 ? [`${label}: ${changes.join(', ')}`] : [];
  });
}

/** @returns The gaps of the map. A new folder is one thing to put right, however many files it has. */
export function describeGaps(gaps: Gap[]): string[] {
  const folders = new Map<string, string[]>();
  const lines: string[] = [];
  for (const gap of gaps) {
    const [kind, reference, action] = gapDetails(gap);
    if (gap.type !== 'unmapped-in-covered-scope') {
      lines.push(`${kind}: ${reference}. ${action}`);
      continue;
    }
    const folder = dirname(gap.path).replace(/\/__tests__$/, '');
    folders.set(folder, [...(folders.get(folder) ?? []), gap.path]);
  }
  for (const [folder, [file, ...others]] of folders) {
    lines.push(`No capability: ${others.length > 0 ? `${folder}/ (${others.length + 1} files)` : file}. Add the name to a domain in FOLDER_RULES, or a rule for it.`);
  }
  return lines;
}

/** @returns What the change has to put right about names that only one side has. */
export function newLinkProblems(before: EdgeResult, after: EdgeResult, exceptions: Record<string, string>): string[] {
  for (const [name, reason] of Object.entries(exceptions)) {
    if (!reason.trim()) throw new Error(`LINK_EXCEPTIONS: ${name} needs a reason.`);
  }
  const known = new Set(before.gaps.map(({ type, name }) => `${type} ${name}`));
  return after.gaps
    .filter(({ type, name }) => !known.has(`${type} ${name}`) && !Object.hasOwn(exceptions, name))
    .map(({ type, name, files }) => `${LINK_GAPS[type][0]}: ${name} (${files.join(', ')}). ${LINK_GAPS[type][1]} If it is right as it is, add it to LINK_EXCEPTIONS with the reason.`);
}

/** @returns What the change has to put right about the operations of the product. */
export function newOperationProblems(before: OperationsResult, after: OperationsResult, isRenamed: (id: string) => boolean): string[] {
  const tested = new Set(after.operations.filter(({ tests }) => tests.length > 0).map(({ id }) => id));
  return [
    ...after.gaps.filter(({ type, name }) => type === 'unknown-operation' || !isRenamed(name)).map(({ type, name, files }) => type === 'unknown-operation'
      ? `Unknown operation: ${name} (${files.join(', ')}). Correct the ID. If it is new in its issue, run \`npm run observatory:operations\`.`
      : `Operation taken away: ${name}. Restore it, or say in aliases.json what it became.`),
    ...before.operations.filter(({ id, tests }) => tests.length > 0 && !tested.has(id) && !isRenamed(id))
      .map(({ id, tests }) => `Operation without its last test: ${id} (it was in ${tests.join(', ')}). Keep a test that names it.`),
  ];
}

async function main(): Promise<void> {
  const [base] = process.argv.slice(2);
  if (!base) throw new Error('Name the commit that the change starts from: node drift.ts origin/main');
  const repoRoot = findRoot(import.meta.dirname);
  const commit = execFileSync('git', ['merge-base', base, 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();

  const { tracked, text } = readCommit(repoRoot, commit);
  const [rulesBefore, aliasesBefore, program] = OWN_FILES.map((file) => text.get(file));
  for (const file of OWN_FILES) text.delete(file);
  const programBefore = JSON.parse(program ?? '[]') as ProgramDomain[];
  const gapsBefore = await gapsOf(tracked, rulesBefore, aliasesBefore, programBefore);
  const linksBefore = extractEdges(text);
  const operationsBefore = bindOperations(programBefore, findMentions(repoRoot, commit));
  const { rules, aliases, operations, result, links } = await readInventory(repoRoot, programBefore);

  const changes = describeChange(linksBefore, links);
  const problems = [
    ...describeGaps(result.gaps.filter((gap) => !gapsBefore.has(JSON.stringify(gap)))),
    ...newLinkProblems(linksBefore, links, rules.LINK_EXCEPTIONS),
    ...newOperationProblems(operationsBefore, operations, (id) => resolveCapabilityId(aliases, id) !== id),
  ];
  const report = [
    '## Inventory of the repository', '',
    ...(changes.length > 0 ? changes : ['No route, command or event comes or goes.']).map((line) => `- ${line}`), '',
    ...(problems.length === 0 ? ['Everything has its place.'] : [
      `${problems.length} to put right. The rules are in \`tools/observatory/capabilityRules.ts\`, and its README says how. ` +
        'Run `node tools/observatory/drift.ts origin/main` to check.', '',
      ...problems.map((problem) => `- ${problem}`),
    ]), '',
  ].join('\n');
  process.stdout.write(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (problems.length > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.main) await main();
