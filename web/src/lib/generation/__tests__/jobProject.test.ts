import { describe, expect, it } from 'vitest';
import { isJobOfProject } from '../jobProject';

describe('generation project identity', () => {
  it.each([
    [undefined, 'named', true],
    [undefined, null, true],
    [null, 'named', false],
    [null, null, true],
    [null, undefined, true],
    ['named', 'named', true],
    ['named', 'other', false],
    ['named', null, false],
  ] as const)('owner %s and open project %s: %s', (owner, open, expected) => {
    expect(isJobOfProject({ projectId: owner }, open)).toBe(expected);
  });
});
