#!/usr/bin/env npx tsx
/**
 * Generates docs/reference/commands.md from the MCP command manifest.
 *
 * Usage:
 *   npx tsx docs/scripts/generate-reference.ts
 */

import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..', '..');
const manifestPath = join(rootDir, 'mcp-server', 'manifest', 'commands.json');
const outputPath = join(rootDir, 'docs', 'reference', 'commands.md');

interface Parameter {
  type?: string | string[];
  description?: string;
  enum?: string[];
  anyOf?: Parameter[];
  properties?: Record<string, Parameter>;
  required?: string[];
  items?: Parameter;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

interface Command {
  name: string;
  description: string;
  category: string;
  parameters: {
    type: string;
    properties: Record<string, Parameter>;
    required?: string[];
  };
  tokenCost: number;
  requiredScope: string;
}

interface Manifest {
  version: string;
  commands: Command[];
  resources?: Array<{ uri: string; name: string; description: string }>;
}

function formatParamType(param: Parameter): string {
  if (param.anyOf) return param.anyOf.map(formatParamType).join(' \\| ');
  if (param.enum) {
    return param.enum.map(v => `\`"${v}"\``).join(' \\| ');
  }
  if (param.type === 'array' && param.items) {
    const item = formatParamType(param.items);
    if (param.minItems && param.maxItems && param.minItems === param.maxItems) {
      return `${item}[${param.minItems}]`;
    }
    return `${item}[]`;
  }
  return param.type === undefined ? 'any' : [param.type].flat().join(' or ');
}

/** A value that the schema allows. `docsCommandExamples.test.ts` checks every one. */
function exampleValue(param: Parameter, key: string): unknown {
  if (param.anyOf) return exampleValue(param.anyOf[0], key);
  if (param.enum) return param.enum[0];
  switch ([param.type].flat()[0]) {
    case 'string':
      // Not the same object twice: nothing can be put into itself.
      if (/parentId$/i.test(key)) return 'entity_2';
      return /entityId$/i.test(key) ? 'entity_1' : `my_${key}`;
    case 'number':
    case 'integer': return Math.min(Math.max(1, param.minimum ?? 1), param.maximum ?? Infinity);
    case 'boolean': return true;
    case 'array': {
      if (/entityIds$/i.test(key)) return Array.from({ length: param.minItems ?? 1 }, (_, i) => `entity_${i + 1}`);
      return Array.from({ length: param.minItems ?? 1 }, () => exampleValue(param.items ?? { type: 'string' }, key));
    }
    case 'object': return requiredValues(param);
    default: return true;
  }
}

function requiredValues({ properties = {}, required = [] }: Pick<Parameter, 'properties' | 'required'>): Record<string, unknown> {
  return Object.fromEntries(required.map((key) => [key, exampleValue(properties[key] ?? {}, key)]));
}

function categoryDisplayName(cat: string): string {
  const names: Record<string, string> = {
    scene: 'Scene',
    materials: 'Materials',
    lighting: 'Lighting',
    environment: 'Environment',
    rendering: 'Rendering',
    editor: 'Editor',
    camera: 'Camera',
    history: 'History',
    query: 'Query',
    runtime: 'Runtime',
    physics: 'Physics',
    asset: 'Asset',
    scripting: 'Scripting',
    audio: 'Audio',
    particles: 'Particles',
    export: 'Export',
    animation: 'Animation',
    mesh: 'Mesh',
    terrain: 'Terrain',
    docs: 'Documentation',
  };
  return names[cat] ?? cat.charAt(0).toUpperCase() + cat.slice(1);
}

function generate(): void {
  const raw = readFileSync(manifestPath, 'utf-8');
  const manifest: Manifest = JSON.parse(raw);

  // Group commands by category
  const grouped = new Map<string, Command[]>();
  for (const cmd of manifest.commands) {
    const list = grouped.get(cmd.category) ?? [];
    list.push(cmd);
    grouped.set(cmd.category, list);
  }

  // Stable category order
  const categoryOrder = [
    'scene', 'materials', 'lighting', 'environment', 'rendering',
    'editor', 'camera', 'history', 'query', 'runtime',
    'physics', 'asset', 'scripting', 'audio', 'particles',
    'animation', 'mesh', 'terrain', 'export', 'docs',
  ];

  const sortedCategories = [...grouped.keys()].sort((a, b) => {
    const ai = categoryOrder.indexOf(a);
    const bi = categoryOrder.indexOf(b);
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
  });

  const lines: string[] = [];
  lines.push('# Command Reference');
  lines.push('');
  lines.push(`Reference for all ${manifest.commands.length} registered MCP commands. Registration does not imply that a command is available through every entry point; compatibility commands may return an unavailable error.`);
  lines.push('');
  lines.push('> This file is auto-generated from `mcp-server/manifest/commands.json`.');
  lines.push('> Run `npx tsx docs/scripts/generate-reference.ts` to regenerate.');
  lines.push('');

  // Table of Contents
  lines.push('## Categories');
  lines.push('');
  for (const cat of sortedCategories) {
    const cmds = grouped.get(cat)!;
    const anchor = categoryDisplayName(cat).toLowerCase().replace(/\s+/g, '-');
    lines.push(`- [${categoryDisplayName(cat)}](#${anchor}) (${cmds.length} commands)`);
  }
  lines.push('');
  lines.push('---');
  lines.push('');

  // Command sections
  for (const cat of sortedCategories) {
    const cmds = grouped.get(cat)!;
    lines.push(`## ${categoryDisplayName(cat)}`);
    lines.push('');

    for (const cmd of cmds) {
      lines.push(`### \`${cmd.name}\``);
      lines.push('');
      lines.push(cmd.description);
      lines.push('');

      // Parameters table
      const props = Object.entries(cmd.parameters.properties);
      if (props.length > 0) {
        const required = new Set(cmd.parameters.required ?? []);
        lines.push('| Parameter | Type | Required | Description |');
        lines.push('|-----------|------|----------|-------------|');
        for (const [key, param] of props) {
          const req = required.has(key) ? 'Yes' : 'No';
          const desc = param.description ?? '';
          lines.push(`| \`${key}\` | ${formatParamType(param)} | ${req} | ${desc} |`);
        }
        lines.push('');
      }

      // Example
      const example = requiredValues(cmd.parameters);
      lines.push('**Example:**');
      lines.push('```json');
      lines.push(JSON.stringify({ command: cmd.name, params: example }, null, 2));
      lines.push('```');
      lines.push('');

      // Metadata
      lines.push(`Scope: \`${cmd.requiredScope}\` | Token cost: ${cmd.tokenCost}`);
      lines.push('');
      lines.push('---');
      lines.push('');
    }
  }

  // Resources section
  if (manifest.resources && manifest.resources.length > 0) {
    lines.push('## MCP Resources');
    lines.push('');
    lines.push('Resources provide live state without tool calls:');
    lines.push('');
    lines.push('| URI | Name | Description |');
    lines.push('|-----|------|-------------|');
    for (const res of manifest.resources) {
      lines.push(`| \`${res.uri}\` | ${res.name} | ${res.description} |`);
    }
    lines.push('');
  }

  // Write output
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, lines.join('\n'), 'utf-8');

  console.log(`Generated ${outputPath}`);
  console.log(`  ${manifest.commands.length} commands across ${sortedCategories.length} categories`);
}

generate();
