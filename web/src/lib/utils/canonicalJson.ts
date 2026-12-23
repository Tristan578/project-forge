/** Text that is the same for the same content, whatever the order of the keys. */
export const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (
  typeof item === 'object' && item !== null && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
    : item));
