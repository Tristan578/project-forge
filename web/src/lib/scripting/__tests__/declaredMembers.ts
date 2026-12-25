/** The functions and values that `forgeTypes.ts` declares, for the tests that compare something with them. */

export type MemberKind = 'function' | 'value';

/**
 * Parse `FORGE_TYPE_DEFINITIONS` into `forge.a.b -> kind`.
 *
 * Brace-depth tracking rather than a flat regex, because the file nests
 * (`namespace forge { namespace physics { … } }`) and because several
 * declarations open a brace of their own (`Promise<{ … }>` spread over lines).
 * A namespace is popped when depth returns to the level it was opened at, so a
 * member can never be filed under a namespace that already closed.
 */
export function parseDeclaredMembers(dts: string): Map<string, MemberKind> {
  const members = new Map<string, MemberKind>();
  const stack: { name: string; depth: number }[] = [];
  let depth = 0;

  for (const line of dts.split('\n')) {
    const opens = (line.match(/\{/g) ?? []).length;
    const closes = (line.match(/\}/g) ?? []).length;

    const namespaceMatch = line.match(/\bnamespace\s+([A-Za-z_$][\w$]*)\s*\{/);
    if (namespaceMatch) {
      stack.push({ name: namespaceMatch[1], depth });
      depth += opens - closes;
      continue;
    }

    const fnMatch = line.match(/^\s*function\s+([A-Za-z_$][\w$]*)\s*[(<]/);
    const valueMatch = line.match(/^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*:/);
    if (fnMatch || valueMatch) {
      const name = (fnMatch ?? valueMatch)![1];
      const path = [...stack.map(s => s.name), name].join('.');
      members.set(path, fnMatch ? 'function' : 'value');
    }

    depth += opens - closes;
    while (stack.length > 0 && depth <= stack[stack.length - 1].depth) {
      stack.pop();
    }
  }

  return members;
}
