// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const docsRoot = new URL('../../', import.meta.url);
const config = JSON.parse(readFileSync(new URL('vercel.json', docsRoot), 'utf8')) as { buildCommand: string };
const pkg = JSON.parse(readFileSync(new URL('package.json', docsRoot), 'utf8')) as { scripts: { build: string } };

describe('docs deployment build contract', () => {
  it('runs the same verified build on Vercel with the deployment-local manifest', () => {
    expect(config.buildCommand).toBe('MANIFEST_PATH=./data/commands.json npm run build');
  });

  it('keeps generation, fresh MDX output, Next build and actual loader verification in sequence', () => {
    expect(pkg.scripts.build.split(' && ')).toEqual([
      'node --import tsx scripts/generate-mcp-docs.ts',
      'node scripts/verify-mdx-source.mjs --prepare',
      'next build',
      'node scripts/verify-mdx-source.mjs',
    ]);
  });
});
