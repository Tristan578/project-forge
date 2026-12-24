/**
 * Whether `value` nests deeper than `limit`. Text nested thousands of levels deep can
 * be parsed, but writing it again overflows the stack, so data from a file has to be
 * checked before it is kept. A loop, so that it cannot overflow itself.
 */
export function nestsDeeperThan(value: unknown, limit: number): boolean {
  let level = [value];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > limit) return true;
    level = level.flatMap((item) => (typeof item === 'object' && item !== null ? Object.values(item) : []));
  }
  return false;
}
