/** @vitest-environment node */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type LockedPackage = { version?: string };

const lock = JSON.parse(
  readFileSync(new URL('../../../../../package-lock.json', import.meta.url), 'utf8'),
) as { packages: Record<string, LockedPackage> };

// Compare stable npm releases numerically, not lexicographically. A non-stable
// or malformed version needs a new security review rather than a silent pass.
function versionParts(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`Unexpected locked version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function below(version: string, floor: string): boolean {
  const actual = versionParts(version);
  const minimum = versionParts(floor);
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== minimum[i]) return actual[i] < minimum[i];
  }
  return false;
}

describe('dependency advisory regressions (#10997)', () => {
  it.each([
    { name: 'ws', advisory: 'GHSA-rx28-c24h-x234', floors: { 5: '5.2.9', 6: '6.2.8', 7: '7.5.15', 8: '8.23.2' } },
    { name: 'js-yaml', advisory: 'GHSA-2xrw-5p2q-h55j', floors: { 3: '3.15.3', 4: '4.3.3' } },
  ])('contains no $name versions affected by $advisory', ({ name, advisory, floors }) => {
    // The shared npm lockfile covers every workspace. Check every nested copy,
    // not just the hoisted one (gray-matter has its own js-yaml 3.x).
    expect(Object.keys(lock.packages).length).toBeGreaterThan(1);
    const vulnerable = Object.entries(lock.packages).flatMap(([path, pkg]) => {
      if (!path.endsWith(`/node_modules/${name}`) && path !== `node_modules/${name}`) return [];
      if (!pkg.version) throw new Error(`Missing locked version: ${path}`);
      const [major] = versionParts(pkg.version);
      const floor = (floors as Record<number, string>)[major];
      // The ws advisory's first range is all releases below 5.2.9.
      const affected = (name === 'ws' && major < 5) || (floor !== undefined && below(pkg.version, floor));
      return affected ? [`${path}@${pkg.version}`] : [];
    });
    expect(vulnerable, advisory).toEqual([]);
  });
});
