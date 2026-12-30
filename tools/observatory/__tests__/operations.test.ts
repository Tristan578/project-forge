import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bindOperations, programProblems, type ProgramDomain } from '../operations.ts';

/** A catalogue of its own: the checks must not depend on the list that they check. */
const program = (): ProgramDomain[] => [{
  id: 'kite', title: 'Kites', epic: 1, acceptance: 9,
  requirements: [
    { id: 'kite.FR-1', issue: 2, title: 'Fly', operations: { 'kite.FR-1.OP-01': 'Start', 'kite.FR-1.OP-02': 'Land' } },
    { id: 'kite.FR-2', issue: 3, title: 'Paint', operations: { 'kite.FR-2.OP-01': 'Choose a colour' } },
  ],
}];

describe('bindOperations', () => {
  it('sorts the files that name an operation by who uses it, each once', () => {
    const { operations, gaps } = bindOperations(program(), [
      { id: 'kite.FR-1.OP-01', file: 'web/src/components/editor/Kite.tsx' },
      { id: 'kite.FR-1.OP-01', file: 'web/src/components/editor/Kite.tsx' },
      { id: 'kite.FR-1.OP-01', file: 'web/src/lib/chat/handlers/kite.ts' },
      { id: 'kite.FR-1.OP-01', file: 'engine/src/core/kite.rs' },
      { id: 'kite.FR-1.OP-01', file: 'web/src/components/editor/__tests__/Kite.test.tsx' },
    ]);
    expect(gaps).toEqual([]);
    expect(operations.map(({ id }) => id)).toEqual(['kite.FR-1.OP-01', 'kite.FR-1.OP-02', 'kite.FR-2.OP-01']);
    expect(operations[0]).toEqual({
      id: 'kite.FR-1.OP-01', description: 'Start', issue: 2, acceptance: 9,
      manual: ['web/src/components/editor/Kite.tsx'],
      assistant: ['web/src/lib/chat/handlers/kite.ts'],
      source: ['engine/src/core/kite.rs'],
      tests: ['web/src/components/editor/__tests__/Kite.test.tsx'],
    });
    expect(operations[2]).toMatchObject({ manual: [], assistant: [], source: [], tests: [] });
  });

  it('reports a name that is not in the registry', () => {
    expect(bindOperations(program(), [{ id: 'kite.FR-9.OP-01', file: 'web/src/a.ts' }]).gaps)
      .toEqual([{ type: 'unknown-operation', name: 'kite.FR-9.OP-01', files: ['web/src/a.ts'] }]);
  });

  it('reports an operation that a change takes away', () => {
    const after = program();
    delete after[0].requirements[0].operations['kite.FR-1.OP-02'];
    expect(bindOperations(after, [], program()).gaps).toEqual([{ type: 'removed-operation', name: 'kite.FR-1.OP-02', files: [] }]);
  });

  it.each([
    ['an operation twice', (d: ProgramDomain) => { d.requirements.push(d.requirements[0]); }, 'kite.FR-1.OP-01 is there twice.'],
    ['an operation in the wrong place', (d: ProgramDomain) => { d.requirements[1].operations = { 'kite.FR-3.OP-01': 'x' }; }, 'kite.FR-3.OP-01 does not belong to kite.FR-2.'],
    ['a requirement that nobody delivers', (d: ProgramDomain) => { d.requirements[1].issue = 0; }, 'kite.FR-2 has no issue that delivers it.'],
    ['a domain that nobody accepts', (d: ProgramDomain) => { d.acceptance = undefined as never; }, 'kite has no epic or no issue that accepts it.'],
    ['a requirement without operations', (d: ProgramDomain) => { d.requirements[1].operations = {}; }, 'kite.FR-2 names no operation.'],
  ])('refuses a registry with %s', (_what, change, problem) => {
    const domains = program();
    change(domains[0]);
    expect(programProblems(domains)).toContain(problem);
    expect(() => bindOperations(domains, [])).toThrow(problem);
  });
});

it('operations.json has all that #9773 counts', () => {
  const domains = JSON.parse(readFileSync(new URL('../operations.json', import.meta.url), 'utf8')) as ProgramDomain[];
  const { operations } = bindOperations(domains, []);
  expect([domains.length, domains.flatMap(({ requirements }) => requirements).length, operations.length]).toEqual([31, 95, 394]);
});
