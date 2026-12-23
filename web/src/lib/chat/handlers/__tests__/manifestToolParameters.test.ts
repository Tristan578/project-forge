// @vitest-environment node
/**
 * Compares the parameter names of EVERY tool in the manifest with the arguments its
 * handler reads (#10647).
 *
 * The manifest is all the assistant knows about a tool. A name that only the manifest
 * has is a request that is dropped while the tool reports success: `reparent_entity`
 * published `index` and read `insertIndex`, so objects landed at the end of the list,
 * `update_material` published `roughness` and read `perceptualRoughness`, and
 * `set_game_camera` shared no camera parameter with its handler at all. A name that
 * only the handler has is something the assistant cannot use.
 *
 * `toolParameterReads.ts` works the answer out from the handler sources. The lists
 * below are the exceptions, each with its reason; an exception that is no longer
 * needed fails the last test.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import manifest from '@/data/commands.json';
import { EXCLUDED_TOOL_PROPERTIES } from '@/lib/ai/modelToolSchema';
import { LIGHT_UPDATE_FIELDS, MATERIAL_UPDATE_FIELDS } from '../materialHandlers';
import { readHandlerDirectory, readToolParameters, type ToolReads } from './toolParameterReads';

interface ManifestCommand {
  name: string;
  parameters?: { properties?: Record<string, unknown>; required?: string[] };
}

const commands = (manifest as { commands: ManifestCommand[] }).commands;

const tools = readHandlerDirectory(path.join(process.cwd(), 'src/lib/chat/handlers'), [
  path.join(process.cwd(), 'src/lib/perf/editorCapture.ts'),
]);

/** Handlers that filter their arguments through a table instead of a schema. */
const FIELD_TABLES: Record<string, Record<string, true>> = {
  update_material: MATERIAL_UPDATE_FIELDS,
  update_light: LIGHT_UPDATE_FIELDS,
};

/** In the manifest, not read by the chat handler. */
const NOT_READ: Record<string, readonly string[]> = {
  // Withheld from the model by `modelToolSchema`; the store makes the id itself.
  ...EXCLUDED_TOOL_PROPERTIES,
  // Answered by the MCP server and never offered in the chat; the handler says so.
  search_docs: ['query', 'maxResults'],
  get_doc: ['path'],
};

/** Read by the handler, left out of the manifest on purpose. */
const NOT_PUBLISHED: Record<string, readonly string[]> = {
  // Textures are set with `load_texture`; the store strips them from an update.
  update_material: [
    'baseColorTexture', 'normalMapTexture', 'metallicRoughnessTexture', 'emissiveTexture', 'occlusionTexture',
    'depthMapTexture', 'clearcoatTexture', 'clearcoatRoughnessTexture', 'clearcoatNormalTexture',
  ],
  // A light keeps its kind: the entity is spawned as one.
  update_light: ['lightType'],
  // The first spelling of `jsonData`, still accepted.
  import_skeleton_json: ['json'],
  // Accepted with a warning that the engine has no such option yet (PF-1186).
  auto_weight_skeleton2d: ['method', 'iterations'],
};

/** Accepted by a schema and then not used. */
const NOT_USED: Record<string, readonly string[]> = {
  // These answer that the feature is not available.
  create_prefab_instance: ['entityId', 'overrides', 'prefabId'],
  nest_prefab: ['childPrefabId', 'overrides', 'parentPrefabId'],
  apply_prefab_to_instances: ['prefabId'],
  remove_background: ['assetId'],
  raycast2d: ['directionX', 'directionY', 'maxDistance', 'originX', 'originY'],
  // Visual script graphs are not stored per entity yet; both answer with an empty one.
  get_visual_script: ['entityId'],
  compile_visual_script: ['entityId'],
};

function readNames(name: string, reads: ToolReads): Set<string> {
  return new Set([...reads.fields.keys(), ...Object.keys(FIELD_TABLES[name] ?? {})]);
}

function differences(cmd: ManifestCommand, reads: ToolReads) {
  const published = Object.keys(cmd.parameters?.properties ?? {});
  const read = readNames(cmd.name, reads);
  return {
    notRead: published.filter((key) => !read.has(key)).sort(),
    notPublished: [...read].filter((key) => !published.includes(key)).sort(),
    notUsed: reads.ignored,
  };
}

const sorted = (names: readonly string[] | undefined) => [...(names ?? [])].sort();

describe('every manifest parameter is one its handler reads', () => {
  it('finds a handler for every tool in the manifest', () => {
    expect(commands.length).toBeGreaterThan(300);
    expect(commands.map((c) => c.name).filter((name) => !tools.has(name))).toEqual([]);
  });

  it.each(commands.map((c) => [c.name, c] as const))('%s', (name, cmd) => {
    const reads = tools.get(name) as ToolReads;
    expect(differences(cmd, reads)).toEqual({
      notRead: sorted(NOT_READ[name]),
      notPublished: sorted(NOT_PUBLISHED[name]),
      notUsed: sorted(NOT_USED[name]),
    });

    // A call that follows the manifest must not be refused for a missing argument.
    const required = [...reads.fields].filter(([, isRequired]) => isRequired).map(([key]) => key);
    const published = cmd.parameters?.required ?? [];
    expect(required.filter((key) => !published.includes(key))).toEqual([]);
  });

  it('knows what a handler does with arguments it hands over whole', () => {
    // Nothing here can see what such a receiver reads, so a new one needs a schema in
    // the handler or a table above.
    const forwarding = [...tools].filter(([, reads]) => reads.forwardedTo.length > 0).map(([name]) => name);
    expect(forwarding.sort()).toEqual(Object.keys(FIELD_TABLES).sort());
  });

  it('lists no exception for a tool that does not exist', () => {
    const listed = [NOT_READ, NOT_PUBLISHED, NOT_USED, FIELD_TABLES].flatMap((list) => Object.keys(list));
    expect(listed.filter((name) => !tools.has(name))).toEqual([]);
  });
});

describe('the reader itself', () => {
  const read = (body: string, before = '') =>
    readToolParameters({ 'x.ts': `${before}\nexport const xHandlers = { tool: async (args, ctx) => { ${body} } };` }).get('tool')!;
  const names = (reads: ToolReads) => Object.fromEntries(reads.fields);

  it('reads a schema, and which of its fields are required', () => {
    const reads = read(`const p = parseArgs(z.object({ a: z.string(), b: z.number().optional(), c: z.object({ d: z.string().optional() }) }), args);
      use(p.data.a, p.data.b, p.data.c);`);
    expect(names(reads)).toEqual({ a: true, b: false, c: true });
    expect(reads.ignored).toEqual([]);
  });

  it('follows constants, merge, extend and spread', () => {
    const reads = read(
      `const p = parseArgs(zBase.merge(zMore).extend({ c: zMaybe, ...shape }), args); use(p.data);`,
      `const zBase = z.object({ a: z.string() }); const zMore = z.object({ b: z.string() });
       const zMaybe = z.string().optional(); const shape = { d: z.string() };`,
    );
    expect(names(reads)).toEqual({ a: true, b: true, c: false, d: true });
  });

  it('reads parseHandlerArgs rules', () => {
    const reads = read(`const p = parseHandlerArgs(args, { a: { validate: x() }, b: { validate: y(), optional: true } }); use(p.data);`);
    expect(names(reads)).toEqual({ a: true, b: false });
  });

  it('reads direct access, destructuring, aliases and helpers in the same file', () => {
    const reads = read(
      `const a = args.a as string; const b = args['b']; const { c, d: renamed } = args; const all = args as T; use(all.e); helper(args);`,
      'function helper(input) { return input.f; }',
    );
    expect(Object.keys(names(reads)).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(reads.forwardedTo).toEqual([]);
  });

  it('reports a field that is accepted and then not used', () => {
    expect(read('const p = parseArgs(z.object({ a: z.string(), b: z.string() }), args); use(p.data.a);').ignored).toEqual(['b']);
    expect(read('const p = parseArgs(z.object({ a: z.string(), b: z.string() }), args); const { a, ...rest } = p.data; use(rest);').ignored).toEqual([]);
  });

  it('does not count a value that goes into an unused variable', () => {
    expect(names(read("const _focus = (args.focus as string) ?? 'overview';"))).toEqual({});
  });

  it('reports arguments that are handed over whole', () => {
    expect(read('ctx.store.update(args);').forwardedTo).toEqual(['ctx.store.update(args)']);
    expect(read('const copy = { ...args };').forwardedTo).toEqual(['...args']);
  });

  it('stops at a schema it cannot read instead of passing it', () => {
    expect(() => read('const p = parseArgs(makeSchema(), args);')).toThrow(/cannot read the schema/);
  });
});
