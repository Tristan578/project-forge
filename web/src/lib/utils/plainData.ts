/** How deeply a value may nest. Copying a deeper one could overflow the stack. */
const MAX_DEPTH = 32;

const PLAIN_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'boolean', 'undefined', 'object']);

/** Text counts as one value more for every so many characters. */
const TEXT_PER_VALUE = 100;
const textSize = (text: string) => Math.floor(text.length / TEXT_PER_VALUE);

/**
 * How large `value` is: the values it is made of, itself included, with long text counted
 * as several, or `null` when it is not plain data, or larger than `limit`.
 *
 * Plain data is text, numbers, true and false, nothing, and lists and objects of these. It
 * can always be copied to another thread and written to a file. A `MessagePort` or a stream
 * cannot, though a worker can send one.
 */
export function countPlainData(value: unknown, limit: number): number | null {
  let count = 0;
  let level: unknown[] = [value];
  for (let depth = 0; level.length > 0; depth += 1) {
    count += level.length;
    if (depth > MAX_DEPTH || count > limit) return null;
    const next: unknown[] = [];
    for (const item of level) {
      // By list, so that a kind that is not known here is refused. A `bigint` can be of any
      // size, and cannot be written as JSON.
      if (!PLAIN_TYPES.has(typeof item)) return null;
      if (typeof item === 'string') count += textSize(item);
      if (typeof item !== 'object' || item === null) continue;
      // Not `instanceof`: a copy from another thread can have another realm's prototypes.
      if (!Array.isArray(item) && Object.prototype.toString.call(item) !== '[object Object]') return null;
      const named = !Array.isArray(item);
      for (const [name, part] of Object.entries(item)) {
        if (named) count += textSize(name);
        if (count + next.length >= limit) return null;
        next.push(part);
      }
    }
    level = next;
  }
  return count > limit ? null : count;
}
