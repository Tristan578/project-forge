/**
 * The names inside the objects that four compound tools take, against the manifest (#10694).
 *
 * `manifestToolParameters.test.ts` reads names out of schemas. These four read them one by one
 * from the object they get, so this runs them and notes what they read.
 */
import { describe, expect, it, vi } from 'vitest';
import manifest from '@/data/commands.json';
import { compoundHandlers } from '../compoundHandlers';
import { createMockStore, fakeEngine } from './handlerTestUtils';

interface Schema { type?: string | string[]; enum?: unknown[]; properties?: Record<string, Schema>; items?: Schema; minItems?: number }
const commands = (manifest as { commands: Array<{ name: string; parameters: Schema }> }).commands;

/** Read by a function that also takes values which these tools do not publish. */
const TAKE_MORE = /(^|\.)(material|light|physics)\.\w+$/;

function innerNames(schema: Schema, prefix: string): string[] {
  return Object.entries(schema.properties ?? {}).flatMap(([name, inner]) => {
    const path = prefix ? `${prefix}.${name}` : name;
    return [path, ...innerNames(inner.items ?? inner, path)];
  });
}

function example(schema: Schema, key: string): unknown {
  if (schema.enum) return schema.enum[0];
  if (schema.properties) return Object.fromEntries(Object.entries(schema.properties).map(([name, inner]) => [name, example(inner, name)]));
  if (schema.type === 'array') return Array.from({ length: schema.items?.properties ? 1 : schema.minItems ?? 3 }, () => example(schema.items ?? { type: 'number' }, ''));
  if (schema.type === 'boolean') return true;
  if (schema.type === 'number') return 1;
  if (schema.type === 'object') return {};
  if (/component$|^type$/i.test(key)) return 'health';
  if (key === 'presetId') return 'gold';
  return key === 'entityName' ? 'Box' : `text-${key}`;
}

/** Notes every name that is read from an object, at any depth. */
function watch(value: unknown, path: string, read: Set<string>): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const isList = Array.isArray(value);
  return new Proxy(value, {
    get(target, key, receiver) {
      const inner = Reflect.get(target, key, receiver) as unknown;
      if (typeof key === 'symbol' || (isList && !/^\d+$/.test(key))) return inner;
      const name = isList ? path : [path, key].filter(Boolean).join('.');
      if (!isList) read.add(name);
      return watch(inner, name, read);
    },
  });
}

describe('the names inside the arguments', () => {
  it.each(['create_scene_from_description', 'create_level_layout', 'configure_game_mechanics', 'setup_character'])('%s', async (tool) => {
    const { parameters } = commands.find(({ name }) => name === tool)!;
    const args = example(parameters, '') as Record<string, Record<string, unknown>>;
    const read = new Set<string>();
    const node = { entityId: 'box', name: 'Box', parentId: null, children: [], components: [], visible: true };
    const run = async (input: unknown) => {
      const store = createMockStore({ spawnEntity: vi.fn(() => 'new'), newScene: vi.fn(() => true), sceneGraph: { nodes: { box: node }, rootIds: ['box'] } });
      await compoundHandlers[tool](watch(input, '', read) as Record<string, unknown>, { store, dispatchCommand: fakeEngine(store) });
    };
    await run(args);
    // The second way through: a flat ground, and a material without a preset.
    const [first] = (args.entities ?? []) as unknown as Array<{ material: object }>;
    await run({
      ...args,
      ...(args.ground && { ground: { ...args.ground, useTerrain: false } }),
      ...(first && { entities: [{ ...first, material: { ...first.material, presetId: undefined } }] }),
    });

    const published = innerNames(parameters, '');
    expect(published.length).toBeGreaterThan(5);
    expect(published.filter((name) => !read.has(name)), 'published, and never read').toEqual([]);
    expect([...read].filter((name) => !published.includes(name) && !TAKE_MORE.test(name)), 'read, and not published').toEqual([]);
  });
});
