import fs from 'node:fs';
import path from 'node:path';

export const GENERATED_BY = 'spawnforge-mcp-docs';
const safeName = /^[a-z_][a-z0-9_]*$/;
const safeCategory = /^[a-z0-9_-]+$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const jsonTypes = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'null']);
const validType = value => Array.isArray(value)
  ? value.length > 0 && new Set(value).size === value.length && value.every(type => jsonTypes.has(type))
  : jsonTypes.has(value);
const validParam = param => record(param)
  && (param.type === undefined || validType(param.type))
  && (param.description === undefined || typeof param.description === 'string')
  && (param.enum === undefined || (Array.isArray(param.enum) && param.enum.length > 0))
  && (param.type !== undefined || param.enum !== undefined ||
      (typeof param.description === 'string' && param.description.trim().length > 0));

/** Derive command identity from the full manifest, not from generated files. */
export function expectedCommandNames(manifest, includeInternal = false) {
  if (!record(manifest) || !Array.isArray(manifest.commands)) {
    throw new Error('Manifest missing .commands array');
  }
  if (manifest.commands.length === 0) throw new Error('Manifest has no commands');
  const seen = new Set();
  const allowed = [];
  for (const cmd of manifest.commands) {
    if (!record(cmd) || typeof cmd.name !== 'string' || !safeName.test(cmd.name)) {
      throw new Error(`invalid name format: ${JSON.stringify(cmd?.name)}`);
    }
    if (typeof cmd.category !== 'string' || !safeCategory.test(cmd.category)) {
      throw new Error(`invalid category: ${JSON.stringify(cmd.category)}`);
    }
    if (!['internal', 'public'].includes(cmd.visibility) || typeof cmd.description !== 'string' || cmd.description.trim().length === 0
      || !record(cmd.parameters) || cmd.parameters.type !== 'object' || !record(cmd.parameters.properties)
      || Object.values(cmd.parameters.properties).some(param => !validParam(param))
      || (cmd.parameters.required !== undefined &&
        (!Array.isArray(cmd.parameters.required) || cmd.parameters.required.some(name =>
          typeof name !== 'string' || !Object.hasOwn(cmd.parameters.properties, name))))
      || (cmd.example !== undefined && !record(cmd.example))) {
      throw new Error(`Invalid command metadata: ${cmd.name}`);
    }
    if (seen.has(cmd.name)) throw new Error(`Duplicate command: ${cmd.name}`);
    seen.add(cmd.name);
    if (includeInternal || cmd.visibility === 'public') allowed.push(cmd.name);
  }
  if (allowed.length === 0) throw new Error('Manifest has no public commands');
  return allowed.sort();
}

/**
 * New pages have an explicit generated marker. Older pages are only recognized
 * by the complete historical generated shape, including the name, exact body
 * boundaries, example identity and category footer. Ambiguous command-shaped
 * pages must be preserved and cause generation to fail, never be overwritten.
 */
export function classifyCommandPage(filename, text) {
  if (!filename.endsWith('.mdx')) return 'handwritten';
  const basename = filename.slice(0, -4);
  const normalized = text.replace(/\r\n/g, '\n');
  const fm = normalized.match(/^---\n([\s\S]*?)\n---\n/);
  if (!fm) {
    return normalized.startsWith('---\n') && /^(?:commandName|generatedBy):/m.test(normalized)
      ? 'ambiguous' : 'handwritten';
  }
  const front = fm[1];
  if (!/^(?:commandName|generatedBy):/m.test(front)) return 'handwritten';
  const shape = front.match(/^commandName: "([a-z_][a-z0-9_]*)"\ncategory: "([a-z0-9_-]+)"\nvisibility: "(public|internal)"\ndescription: "([^\n]*)"(?:\ngeneratedBy: "spawnforge-mcp-docs")?(?:\nlastUpdated: "[^\n]*")?(?:\nlastUpdatedBy: "[^\n]*")?$/);
  if (!shape || shape[1] !== basename) return 'ambiguous';
  const marked = front.includes(`\ngeneratedBy: "${GENERATED_BY}"`);

  // The docs foundation's legacy generator also escapes literal MDX braces in
  // prose while preserving the raw escaped YAML description.
  const desc = shape[4];
  const prose = desc.replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');
  const body = normalized.slice(fm[0].length);
  const prefix = [desc, prose].map(value => `\n${value}\n\n## Parameters\n\n`).find(start => body.startsWith(start));
  if (!prefix || !body.endsWith(`Part of the [${shape[2]}](/mcp/${shape[2]}) command group.\n`)) return 'ambiguous';
  const rest = body.slice(prefix.length);
  const exampleStart = rest.indexOf('\n## Example\n\n');
  if (exampleStart < 0) return 'ambiguous';
  const parameters = rest.slice(0, exampleStart);
  if (parameters !== 'This command takes no parameters.\n') {
    const tableHeader = '| Name | Type | Required | Description |\n|------|------|----------|-------------|\n';
    if (!parameters.startsWith(tableHeader)) return 'ambiguous';
    const rows = parameters.slice(tableHeader.length).trimEnd().split('\n');
    if (!rows.length || rows.some(row => !row.startsWith('| `') || !row.endsWith(' |'))) return 'ambiguous';
  }
  const tail = rest.slice(exampleStart);
  const examplePrefix = '\n## Example\n\n```json\n';
  const exampleSuffix = '\n```\n\n' + `Part of the [${shape[2]}](/mcp/${shape[2]}) command group.\n`;
  if (!tail.startsWith(examplePrefix) || !tail.endsWith(exampleSuffix)) return 'ambiguous';
  try {
    // Parse the entire payload between the exact opening fence and final
    // footer. A repeated footer or appended handwritten note cannot be
    // hidden after a partially matched example.
    const parsed = JSON.parse(tail.slice(examplePrefix.length, -exampleSuffix.length));
    if (parsed.command !== basename || !record(parsed.args) ||
        Object.keys(parsed).sort().join(',') !== 'args,command') return 'ambiguous';
    return marked ? 'owned' : 'legacy';
  } catch { return 'ambiguous'; }
}

/**
 * A complete markerless shape is not yet proof of generated ownership.
 * Compare with the currently known command's exact reconstructed template,
 * ignoring optional historical git metadata and the compatible MDX-only
 * brace escaping in prose/table cells. Unknown or differing legacy content
 * stays untouched and makes the build fail rather than guessing ownership.
 */
export function legacyMatchesCurrentTemplate(legacy, generated) {
  const normalize = text => {
    const normalized = text.replace(/\r\n/g, '\n');
    const fm = normalized.match(/^---\n([\s\S]*?)\n---\n/);
    if (!fm) return normalized;
    const front = fm[1].split('\n').filter(line => !/^(?:generatedBy|lastUpdated|lastUpdatedBy):/.test(line)).join('\n');
    const body = normalized.slice(fm[0].length);
    const example = body.indexOf('\n## Example\n');
    if (example < 0) return normalized;
    const prose = body.slice(0, example).replace(/&#123;/g, '{').replace(/&#125;/g, '}');
    return `---\n${front}\n---\n${prose}${body.slice(example)}`;
  };
  return normalize(legacy) === normalize(generated);
}

/** Inspect only direct, regular MDX files; do not traverse symlinks. */
export function scanCommandPages(outputDir) {
  if (!fs.lstatSync(outputDir).isDirectory()) throw new Error('Generated output path is not a regular directory');
  const pages = new Map();
  for (const entry of fs.readdirSync(outputDir, { withFileTypes: true })) {
    if (!entry.name.endsWith('.mdx')) continue;
    if (!entry.isFile()) throw new Error(`Non-regular MDX path: ${entry.name}`);
    const file = path.join(outputDir, entry.name);
    const text = fs.readFileSync(file, 'utf8');
    const ownership = classifyCommandPage(entry.name, text);
    if (ownership === 'ambiguous') throw new Error(`Ambiguous command MDX file preserved: ${entry.name}`);
    pages.set(entry.name.slice(0, -4), { ownership, text });
  }
  return pages;
}

/** Can also be used by the downstream compiled-loader verifier. */
export function verifyOwnedPaths(expectedNames, ownedNames) {
  const expected = [...expectedNames].sort();
  const actual = [...ownedNames].sort();
  if (JSON.stringify(expected) !== JSON.stringify(actual)) {
    throw new Error(`Generated command paths mismatch: missing ${expected.filter(x => !actual.includes(x)).join(', ')}; unexpected ${actual.filter(x => !expected.includes(x)).join(', ')}`);
  }
}
