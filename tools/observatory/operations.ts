/**
 * What the product has to be able to do (#9773): 31 domains, their requirements, and the
 * operations that each requirement names. `operations.json` is written from the tables in the
 * issues by `fetchOperations.ts`, and never by hand. This module checks it, and finds the
 * source and the tests that name each operation.
 */

export interface Requirement {
  id: string;
  /** The issue that delivers it. */
  issue: number;
  title: string;
  /** Description by operation id. */
  operations: Record<string, string>;
}

export interface ProgramDomain {
  id: string;
  title: string;
  epic: number;
  /** The issue that accepts the whole domain. */
  acceptance: number;
  requirements: Requirement[];
}

/** Every domain has these too, accepted by the same issue. */
export const COMMON_REQUIREMENTS = ['FR-0', 'NFR-C1', 'NFR-C2', 'NFR-C3', 'NFR-C4', 'NFR-C5', 'NFR-C6', 'NFR-D1', 'NFR-D2'];

export interface OperationRecord {
  id: string;
  description: string;
  issue: number;
  acceptance: number;
  /** Files that name the operation: how a person and how the assistant does it, the rest, and the tests. */
  manual: string[];
  assistant: string[];
  source: string[];
  tests: string[];
}

export interface OperationsResult {
  operations: OperationRecord[];
  gaps: OperationGap[];
}

export type OperationGap =
  | { type: 'unknown-operation'; name: string; files: string[] }
  | { type: 'removed-operation'; name: string; files: string[] };

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** @returns The problems of the registry itself: an operation has one place, and two issues that own it. */
export function programProblems(domains: ProgramDomain[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const claim = (id: string, parent: string) => {
    if (seen.has(id)) problems.push(`${id} is there twice.`);
    if (parent && !id.startsWith(`${parent}.`)) problems.push(`${id} does not belong to ${parent}.`);
    seen.add(id);
  };
  const isIssue = (issue: unknown) => Number.isInteger(issue) && (issue as number) > 0;
  for (const { id, epic, acceptance, requirements } of domains) {
    claim(id, '');
    if (!isIssue(epic) || !isIssue(acceptance)) problems.push(`${id} has no epic or no issue that accepts it.`);
    for (const requirement of requirements) {
      claim(requirement.id, id);
      if (!isIssue(requirement.issue)) problems.push(`${requirement.id} has no issue that delivers it.`);
      const operations = Object.entries(requirement.operations);
      if (operations.length === 0) problems.push(`${requirement.id} names no operation.`);
      for (const [operation, description] of operations) {
        claim(operation, requirement.id);
        if (!description.trim()) problems.push(`${operation} has no description.`);
      }
    }
  }
  return problems;
}

export const OPERATION_ID = '[a-z0-9]+\\.FR-[0-9]+\\.OP-[0-9]+';

const isTest = (file: string) => /(^|\/)(__tests__|e2e)\/|\.(test|spec)\.\w+$/.test(file);
const isManual = (file: string) => file.startsWith('web/src/components/') && !file.startsWith('web/src/components/chat/');
const isAssistant = (file: string) => file.startsWith('web/src/lib/chat/') || file === 'mcp-server/manifest/commands.json';

/**
 * @param mentions Every file of the web app, the engine and the assistant's tools that names an operation.
 * @param before The registry that a change starts from: a requirement does not go away in silence.
 * @throws When the registry itself is wrong.
 */
export function bindOperations(
  domains: ProgramDomain[], mentions: { id: string; file: string }[], before: ProgramDomain[] = [],
): OperationsResult {
  const problems = programProblems(domains);
  if (problems.length > 0) throw new Error(`operations.json: ${problems.join(' ')}`);

  const operations = new Map(domains.flatMap(({ acceptance, requirements }) => requirements.flatMap((requirement) =>
    Object.entries(requirement.operations).map(([id, description]): [string, OperationRecord] =>
      [id, { id, description, issue: requirement.issue, acceptance, manual: [], assistant: [], source: [], tests: [] }]))));
  const unknown = new Map<string, Set<string>>();
  for (const { id, file } of mentions) {
    const operation = operations.get(id);
    if (!operation) {
      unknown.set(id, (unknown.get(id) ?? new Set()).add(file));
      continue;
    }
    const list = operation[isTest(file) ? 'tests' : isManual(file) ? 'manual' : isAssistant(file) ? 'assistant' : 'source'];
    if (!list.includes(file)) list.push(file);
  }
  for (const { manual, assistant, source, tests } of operations.values()) [manual, assistant, source, tests].forEach((list) => list.sort(byString));

  const gaps: OperationGap[] = [...unknown].map(([name, files]) => ({ type: 'unknown-operation', name, files: [...files].sort(byString) }));
  for (const { requirements } of before) {
    for (const name of requirements.flatMap((requirement) => Object.keys(requirement.operations))) {
      if (!operations.has(name)) gaps.push({ type: 'removed-operation', name, files: [] });
    }
  }
  return {
    operations: [...operations.values()].sort((a, b) => byString(a.id, b.id)),
    gaps: gaps.sort((a, b) => byString(`${a.type} ${a.name}`, `${b.type} ${b.name}`)),
  };
}
