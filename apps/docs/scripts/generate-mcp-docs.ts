/**
 * generate-mcp-docs.ts
 *
 * Generates MDX documentation pages for public MCP commands from commands.json.
 * Only commands with visibility: "public" are included.
 *
 * Usage:
 *   tsx scripts/generate-mcp-docs.ts
 *
 * Output:
 *   apps/docs/content/mcp/<command-name>.mdx
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { randomUUID } from 'node:crypto';
import { GENERATED_BY, sealGeneratedPage, classifyCommandPage, readExactUtf8, expectedCommandNames, legacyMatchesCurrentTemplate, scanCommandPages, verifyOwnedPaths } from './mcp-doc-ownership.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

// ---- Types ----

interface CommandParameter {
  type: string;
  description?: string;
  enum?: string[];
  items?: { type: string };
  minItems?: number;
  maxItems?: number;
}

interface CommandParametersSchema {
  type: string;
  properties: Record<string, CommandParameter>;
  required?: string[];
}

interface Command {
  name: string;
  description: string;
  category: string;
  visibility?: string;
  parameters: CommandParametersSchema;
  tokenCost?: number;
  requiredScope?: string;
  example?: Record<string, unknown>;
}

interface CommandManifest {
  version: string;
  commands: Command[];
}

export interface GenerateResult {
  generatedCount: number;
  errors: string[];
  /** Failure makes the build unusable; partial generation must not be published. */
  fatal?: boolean;
}

// ---- Exports (for tests) ----

/**
 * Sanitize a git author name for safe inclusion in MDX.
 * Returns null if the author should be omitted (bot, non-printable chars, etc.).
 */
export function sanitizeAuthor(raw: string): string | null {
  // Filter bot patterns
  if (/bot\b/i.test(raw) || /github-actions/i.test(raw)) {
    return null;
  }

  // HTML-escape special chars
  const escaped = raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  // Check for non-printable chars (ASCII control, zero-width, BiDi overrides, BOM)
  if (/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/.test(escaped)) {
    return null;
  }

  return escaped;
}

/** Escape a value for safe inclusion in YAML double-quoted strings and MDX body. */
function htmlEscape(value: unknown): string {
  const str = value == null ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\r\n]/g, ' ');
}

/** Validate visibility is an expected value. */
function isValidVisibility(v: unknown): v is 'public' | 'internal' {
  return v === 'public' || v === 'internal';
}

/** Get git last-updated metadata for a file. Returns { date, author } or null. */
function getGitMetadata(filePath: string): { date: string; author: string | null } | null {
  try {
    // Use execFileSync with argument array to avoid shell injection
    const date = execFileSync(
      'git',
      ['log', '-1', '--format=%aI', '--', filePath],
      { cwd: repoRoot, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
    ).trim();

    if (!date) return null;

    const rawAuthor = execFileSync(
      'git',
      ['log', '-1', '--format=%an', '--', filePath],
      { cwd: repoRoot, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
    ).trim();

    const author = rawAuthor ? sanitizeAuthor(rawAuthor) : null;

    return { date, author };
  } catch {
    return null;
  }
}

/** Build the parameters table for a command. */
function buildParametersTable(cmd: Command): string {
  const props = cmd.parameters?.properties ?? {};
  const required = new Set(cmd.parameters?.required ?? []);
  const entries = Object.entries(props);

  if (entries.length === 0) {
    return 'This command takes no parameters.\n';
  }

  const rows = entries.map(([name, param]) => {
    const isRequired = required.has(name) ? 'Yes' : 'No';
    const typeStr = param.enum
      ? param.enum.map(v => `\`${htmlEscape(v)}\``).join(', ')
      : htmlEscape(param.type);
    const desc = param.description ? htmlEscape(param.description) : '';
    return `| \`${htmlEscape(name)}\` | ${typeStr} | ${isRequired} | ${desc} |`;
  });

  return [
    '| Name | Type | Required | Description |',
    '|------|------|----------|-------------|',
    ...rows,
    '',
  ].join('\n');
}

/** Build an example JSON invocation for a command. */
function buildExampleJson(cmd: Command): string {
  let args: Record<string, unknown>;

  if (cmd.example) {
    args = cmd.example as Record<string, unknown>;
  } else {
    // Synthesize from required parameters
    args = {};
    const props = cmd.parameters?.properties ?? {};
    const required = cmd.parameters?.required ?? [];
    for (const paramName of required.slice(0, 3)) {
      const param = props[paramName];
      if (!param) continue;
      if (param.enum && param.enum.length > 0) {
        args[paramName] = param.enum[0];
      } else if (param.type === 'string') {
        args[paramName] = `example_${paramName}`;
      } else if (param.type === 'number') {
        args[paramName] = 1;
      } else if (param.type === 'boolean') {
        args[paramName] = true;
      } else if (param.type === 'array') {
        args[paramName] = [0, 0, 0];
      } else {
        args[paramName] = null;
      }
    }
  }

  const payload = { command: cmd.name, args };
  return '```json\n' + JSON.stringify(payload, null, 2) + '\n```\n';
}

/** Generate a single MDX page for a public command. */
function generateCommandMdx(cmd: Command, metadata: { date: string; author: string | null } | null): string {
  const escapedDesc = htmlEscape(cmd.description);
  const escapedName = htmlEscape(cmd.name);
  const escapedCategory = htmlEscape(cmd.category);

  const frontmatter = [
    '---',
    `commandName: "${escapedName}"`,
    `category: "${escapedCategory}"`,
    `visibility: "${isValidVisibility(cmd.visibility) ? cmd.visibility : 'internal'}"`,
    `description: ${JSON.stringify(escapedDesc)}`,
    `generatedBy: "${GENERATED_BY}"`,
    ...(metadata ? [`lastUpdated: ${JSON.stringify(metadata.date)}`] : []),
    ...(metadata?.author ? [`lastUpdatedBy: ${JSON.stringify(metadata.author)}`] : []),
    '---',
  ].join('\n');

  const body = [
    '',
    `${escapedDesc}`,
    '',
    '## Parameters',
    '',
    buildParametersTable(cmd),
    '## Example',
    '',
    buildExampleJson(cmd),
    `Part of the [${cmd.category}](/mcp/${cmd.category}) command group.`,
    '',
  ].join('\n');

  return sealGeneratedPage(frontmatter + '\n' + body);
}

/**
 * Core generation function — testable, no side effects on process.
 *
 * @param manifestPath - Path to commands.json
 * @param outputDir - Directory to write generated MDX files
 * @returns { generatedCount, errors }
 */
export function generateMcpDocs(manifestPath: string, outputDir: string): GenerateResult {
  const errors: string[] = [];

  // Read manifest
  let manifest: CommandManifest;
  try {
    manifest = JSON.parse(readExactUtf8(manifestPath)) as CommandManifest;
  } catch (err) {
    return {
      generatedCount: 0,
      errors: [`Failed to read manifest: ${manifestPath} — ${err}`],
      fatal: true,
    };
  }

  let generatedCount = 0;
  try {
    // Validate all entries and render every expected page before changing the
    // output at all, including internal entries that are filtered today.
    const expected = expectedCommandNames(manifest, process.env.INCLUDE_INTERNAL === 'true');
    const allowed = new Set(expected);
    const metadata = getGitMetadata(manifestPath);
    const rendered = new Map(manifest.commands.filter(cmd => allowed.has(cmd.name))
      .map(cmd => [cmd.name, generateCommandMdx(cmd, metadata)]));
    for (const [name, mdx] of rendered) {
      // Validate the exact text that will reach disk. JSON may contain an
      // escaped unpaired UTF-16 surrogate; UTF-8 encoding replaces it.
      const serialized = Buffer.from(mdx, 'utf8').toString('utf8');
      if (serialized !== mdx || classifyCommandPage(`${name}.mdx`, serialized) !== 'owned') {
        throw new Error(`Generated command frontmatter or ownership is invalid: ${name}.mdx`);
      }
    }
    fs.mkdirSync(outputDir, { recursive: true });
    const previous = scanCommandPages(outputDir);
    for (const [name, page] of previous) {
      if (page.ownership !== 'legacy') continue;
      const command = manifest.commands.find(cmd => cmd.name === name);
      if (!command || !legacyMatchesCurrentTemplate(page.text, generateCommandMdx(command, null))) {
        throw new Error(`Unverified legacy command page preserved: ${name}.mdx`);
      }
      // The current manifest and complete template establish ownership.
      previous.set(name, { ...page, ownership: 'owned' });
    }
    for (const name of expected) {
      if (previous.get(name)?.ownership === 'handwritten') {
        throw new Error(`Hand-authored command path collision preserved: ${name}.mdx`);
      }
    }

    // Only replace explicitly owned paths (or new paths); individual writes
    // are atomic, and a partial write failure never enters pruning.
    for (const [name, mdx] of rendered) {
      const target = path.join(outputDir, `${name}.mdx`);
      const staged = path.join(outputDir, `.${name}.${randomUUID()}.tmp`);
      try {
        fs.writeFileSync(staged, mdx, { encoding: 'utf8', flag: 'wx' });
        const old = previous.get(name);
        if (old) {
          if (!fs.lstatSync(target).isFile() || readExactUtf8(target) !== old.text) {
            throw new Error(`Command page changed during generation: ${name}.mdx`);
          }
        } else {
          // lstat also detects a dangling symlink, unlike existsSync.
          try {
            fs.lstatSync(target);
            throw new Error(`Command path appeared during generation: ${name}.mdx`);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
          }
        }
        fs.renameSync(staged, target);
        generatedCount++;
      } finally {
        if (fs.existsSync(staged)) fs.unlinkSync(staged);
      }
    }

    const obsolete = [...previous].filter(([name, page]) => page.ownership === 'owned' && !allowed.has(name));
    // Recheck ownership and bytes before pruning any previously owned file.
    for (const [name, page] of obsolete) {
      const file = path.join(outputDir, `${name}.mdx`);
      if (!fs.lstatSync(file).isFile() || readExactUtf8(file) !== page.text) {
        throw new Error(`Obsolete command page changed during generation: ${name}.mdx`);
      }
    }
    for (const [name] of obsolete) fs.unlinkSync(path.join(outputDir, `${name}.mdx`));
    const generated = [...scanCommandPages(outputDir)]
      .filter(([, page]) => page.ownership === 'owned').map(([name]) => name);
    verifyOwnedPaths(expected, generated);
    return { generatedCount, errors };
  } catch (err) {
    return { generatedCount, errors: [`MCP docs generation failed: ${err}`], fatal: true };
  }
}

// ---- CLI wrapper ----

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const manifestPath = process.env.MANIFEST_PATH
    ? path.resolve(process.env.MANIFEST_PATH)
    : path.join(repoRoot, 'mcp-server/manifest/commands.json');
  const outputDir = path.join(__dirname, '../content/mcp');

  const result = generateMcpDocs(manifestPath, outputDir);

  for (const err of result.errors) {
    console.error(`Error: ${err}`);
  }

  console.log(`Generated ${result.generatedCount} MCP command pages.`);

  // A dirty/partial generation cannot be safely indexed as a public build.
  if (result.fatal || result.errors.length > 0) {
    console.error(`Fatal: MCP docs generation incomplete for ${manifestPath}. ` +
      'Run scripts/check-manifest-sync.ts and resolve any reported ownership collision before rebuilding.');
    process.exit(1);
  }
}
