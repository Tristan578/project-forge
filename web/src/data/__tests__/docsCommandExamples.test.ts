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
const FOLDERS = ['features', 'guides', 'getting-started'];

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

/** The objects in the text that start with a command, also over several lines. */
function examplesIn(text: string): string[] {
  return [...text.matchAll(/\{\s*"command":\s*"\w+",\s*"params"/g)].map(({ index }) => {
    let depth = 0;
    let inString = false;
    for (let i = index; i < text.length; i++) {
      if (text[i] === '"' && text[i - 1] !== '\\') inString = !inString;
      if (inString) continue;
      if (text[i] === '{') depth++;
      if (text[i] === '}' && --depth === 0) return text.slice(index, i + 1);
    }
    return text.slice(index);
  });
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

const examples = FOLDERS.flatMap((folder) => readdirSync(path.join(DOCS, folder))
  .filter((file) => file.endsWith('.md'))
  .flatMap((file) => examplesIn(readFileSync(path.join(DOCS, folder, file), 'utf8')).map((text) => [`${folder}/${file}`, text] as const)));

describe('command examples in the docs', () => {
  it('are of tools that the index of the pages names correctly', () => {
    const { topics } = JSON.parse(readFileSync(path.join(DOCS, '_meta.json'), 'utf8')) as { topics: Record<string, { commands?: string[] }> };
    const named = Object.values(topics).flatMap(({ commands = [] }) => commands);
    expect(named.length).toBeGreaterThan(80);
    expect(named.filter((name) => !tools.has(name))).toEqual([]);
  });

  it('are found', () => {
    expect(examples.length).toBeGreaterThan(70);
  });

  it.each(examples)('%s: %s', (_file, text) => {
    const { command, params } = JSON.parse(text) as { command: string; params: unknown };
    const schema = tools.get(command);
    expect(schema, `there is no tool ${command}`).toBeDefined();
    expect(problems(params, { properties: {}, ...schema, type: 'object' }, command)).toEqual([]);
  });
});
