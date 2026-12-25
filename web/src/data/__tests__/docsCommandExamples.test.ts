// @vitest-environment node
/**
 * Every command example in the guides, against the manifest (#10681). The assistant reads
 * these pages too, so a wrong example teaches it a call that is refused.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import manifest from '../commands.json';

const DOCS = path.resolve(process.cwd(), '../docs');
const FOLDERS = ['features', 'guides', 'getting-started', 'reference'];

interface Schema {
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}
const tools = new Map((manifest as { commands: Array<{ name: string; parameters?: Schema }> }).commands.map((tool) => [tool.name, tool.parameters ?? {}]));

interface Example { command: string; params?: unknown }

/**
 * Every command in the JSON blocks of a page. A block holds one or several objects, one after
 * the other. An object with `command` and `args` starts a program, in the setup guide.
 */
function examplesIn(text: string): Example[] {
  return [...text.matchAll(/^```json\s*\n([\s\S]*?)^```/gm)].flatMap(([, block]) => {
    if (!block.includes('"command"')) return [];
    const objects = objectsIn(block);
    // What does not parse must not pass unseen.
    expect(objects.join('').match(/"command"/g)).toEqual(block.match(/"command"/g));
    return objects.map((object) => JSON.parse(object) as Example & { args?: unknown }).filter((object) => typeof object.command === 'string' && !object.args);
  });
}

/** The outermost `{...}` of a block. */
function objectsIn(block: string): string[] {
  const objects: string[] = [];
  let depth = 0;
  let start = 0;
  let inString = false;
  for (let i = 0; i < block.length; i++) {
    if (block[i] === '"' && block[i - 1] !== '\\') inString = !inString;
    if (inString) continue;
    if (block[i] === '{' && depth++ === 0) start = i;
    if (block[i] === '}' && --depth === 0) objects.push(block.slice(start, i + 1));
  }
  return objects;
}

const typeOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);

/** What is wrong with a value, by the parts of JSON Schema that the manifest uses. */
function problems(value: unknown, schema: Schema, at: string): string[] {
  const type = typeOf(value);
  const allowed = [schema.type ?? []].flat();
  if (allowed.length > 0 && !allowed.includes(type) && !(type === 'number' && Number.isInteger(value) && allowed.includes('integer'))) {
    return [`${at} is ${type}, not ${allowed.join(' or ')}`];
  }
  const found: string[] = [];
  if (schema.enum && !schema.enum.includes(value)) found.push(`${at} cannot be ${JSON.stringify(value)}`);
  if (typeof value === 'number' && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) found.push(`${at} is out of range`);
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) found.push(`${at} has ${value.length} entries`);
    found.push(...value.flatMap((entry, i) => problems(entry, schema.items ?? {}, `${at}[${i}]`)));
  } else if (type === 'object') {
    const given = value as Record<string, unknown>;
    for (const name of schema.required ?? []) if (!(name in given)) found.push(`${at}.${name} is missing`);
    // Without published names the object is free, such as the properties of a component.
    if (schema.properties) {
      for (const [name, inner] of Object.entries(given)) {
        found.push(...(Object.hasOwn(schema.properties, name) ? problems(inner, schema.properties[name], `${at}.${name}`) : [`${at}.${name} does not exist`]));
      }
    }
  }
  return found;
}

const pages = FOLDERS.flatMap((folder) => readdirSync(path.join(DOCS, folder))
  .filter((file) => file.endsWith('.md'))
  .map((file) => ({ page: `${folder}/${file}`, text: readFileSync(path.join(DOCS, folder, file), 'utf8') })));

describe('command examples in the docs', () => {
  it('are of tools that the index of the pages names correctly', () => {
    const { topics } = JSON.parse(readFileSync(path.join(DOCS, '_meta.json'), 'utf8')) as { topics: Record<string, { commands?: string[] }> };
    const named = Object.values(topics).flatMap(({ commands = [] }) => commands);
    expect(named.length).toBeGreaterThan(80);
    expect(named.filter((name) => !tools.has(name))).toEqual([]);
  });

  it('are of tools that the pages name in their first lines, too', () => {
    const related = pages.flatMap(({ text }) => /^relatedCommands: \[(.*)\]/m.exec(text)?.[1].split(',') ?? []).map((name) => name.trim());
    expect(related.length).toBeGreaterThan(15);
    expect(related.filter((name) => !tools.has(name))).toEqual([]);
  });

  it('are found', () => {
    expect(pages.flatMap(({ text }) => examplesIn(text)).length).toBeGreaterThan(85);
  });

  // The reference is generated from the manifest, with examples that the generator makes up.
  it.each(pages.filter(({ text }) => text.includes('"command"')))('$page', ({ text }) => {
    for (const { command, params = {} } of examplesIn(text)) {
      const schema = tools.get(command);
      expect(schema, `there is no tool ${command}`).toBeDefined();
      expect(problems(params, { properties: {}, ...schema, type: 'object' }, command)).toEqual([]);
    }
  });
});
