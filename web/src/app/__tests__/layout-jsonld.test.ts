/**
 * Each JSON-LD <script> must hold a single object. Safari's injected page script
 * reads `parsed["@context"].toLowerCase()` and throws on a top-level array
 * (SPAWNFORGE-AI-A).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const layoutSource = readFileSync(resolve(__dirname, '..', 'layout.tsx'), 'utf8');

describe('root layout JSON-LD', () => {
  it('does not serialize a top-level array', () => {
    expect(layoutSource).not.toMatch(/JSON\.stringify\(\s*\[/);
  });

  it('gives every serialized JSON-LD object a top-level @context', () => {
    const blocks = [...layoutSource.matchAll(/JsonLdString = JSON\.stringify\(\{\n([\s\S]*?)\n\}\);/g)];
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const [, body] of blocks) {
      expect(body).toMatch(/^ {2}"@context": "https:\/\/schema\.org",/m);
    }
  });
});
