/**
 * Writes `operations.json` from the tables in the issues of the program (#9773), with the
 * GitHub CLI: `npm run observatory:operations`. It stops when the issues do not agree.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { programProblems, type ProgramDomain } from './operations.ts';

const PROGRAM = 9773;

function issue(number: number): { title: string; body: string } {
  return JSON.parse(execFileSync('gh', ['api', `repos/{owner}/{repo}/issues/${number}`], { encoding: 'utf8', maxBuffer: 1 << 26 }));
}
const numbers = (cell: string) => [...cell.matchAll(/#(\d+)/g)].map(([, number]) => Number(number));

const program = issue(PROGRAM).body;
const expected = /(\d+) product domains; (\d+) functional-requirement delivery owners; (\d+) minimum operation families/.exec(program)?.slice(1).map(Number);
const domains = [...program.matchAll(/^\| #(\d+) ([^|]+) \| ([^|]+) \| #(\d+) \|$/gm)].map(([, epic, title, owners, acceptance]): ProgramDomain => {
  const requirements = numbers(owners).map((owner) => {
    const { title: name, body } = issue(owner);
    const rows = [...body.matchAll(/^\|\s*`([\w-]+\.FR-\d+)\.(OP-\d+)`\s*\|\s*([^|]+?)\s*\|\s*#(\d+)\s*\|\s*#(\d+)\s*\|$/gm)];
    const [id] = new Set(rows.map(([, requirement]) => requirement));
    for (const [row, requirement, , , delivers, accepts] of rows) {
      if (requirement !== id || Number(delivers) !== owner || accepts !== acceptance) throw new Error(`#${owner} does not agree with #${PROGRAM}: ${row}`);
    }
    if (!id) throw new Error(`#${owner} has no table of operations.`);
    return {
      id, issue: owner, title: name.replace(/ — manual and AI$/, ''),
      operations: Object.fromEntries(rows.map(([, , operation, description]) => [`${id}.${operation}`, description])),
    };
  });
  return { id: requirements[0].id.split('.')[0], title, epic: Number(epic), acceptance: Number(acceptance), requirements };
});

const count = [domains.length, domains.flatMap((d) => d.requirements).length, domains.flatMap((d) => d.requirements.flatMap((r) => Object.keys(r.operations))).length];
const problems = programProblems(domains);
if (String(count) !== String(expected)) problems.push(`#${PROGRAM} speaks of ${expected} domains, requirements and operations, and its issues hold ${count}.`);
if (problems.length > 0) throw new Error(problems.join('\n'));
writeFileSync(new URL('operations.json', import.meta.url), `${JSON.stringify(domains, null, 2)}\n`);
process.stdout.write(`observatory: ${count[0]} domains, ${count[1]} requirements, ${count[2]} operations\n`);
