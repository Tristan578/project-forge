// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { emittedEventNames } from '@/test/utils/engineEmittedEvents';

// A handler for a name that the engine never sends does not run, and its tests pass all the
// same. Three of them were here until #10576.
describe('the event handlers route only names that the engine emits', () => {
  const emitted = emittedEventNames();
  const dir = path.resolve(__dirname, '..');
  const files = readdirSync(dir).filter((file) => file.endsWith('Events.ts'));
  const routed = files.map((file) => [
    file, [...readFileSync(path.join(dir, file), 'utf8').matchAll(/(?:case|type ===) '([A-Z0-9_]+)'/g)].map(([, name]) => name),
  ] as const).filter(([, names]) => names.length > 0);

  it('finds the handlers, so that the check below means something', () => {
    expect(routed.map(([file]) => file)).toEqual(expect.arrayContaining(['transformEvents.ts', 'materialEvents.ts', 'physicsEvents.ts']));
    expect(routed.flatMap(([, names]) => names).length).toBeGreaterThan(60);
  });

  it.each(routed)('%s', (_file, names) => {
    expect(names.filter((name) => !emitted.has(name))).toEqual([]);
  });
});
