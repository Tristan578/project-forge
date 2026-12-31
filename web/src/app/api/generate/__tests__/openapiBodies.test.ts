/**
 * docs/api/openapi.json against the generate routes: a body written from the
 * document is accepted, and the document names each field that the route reads.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

type Validate = (body: Record<string, unknown>) => { ok: boolean; error?: string };
const { validators } = vi.hoisted(() => ({ validators: new Map<string, Validate>() }));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/createGenerationHandler', () => ({
  createGenerationHandler: (config: { route: string; validate: Validate }) => {
    validators.set(config.route, config.validate);
    return async () => new Response();
  },
}));

interface Schema {
  type: string;
  required?: string[];
  properties?: Record<string, Schema>;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
}

const { paths } = JSON.parse(readFileSync(join(process.cwd(), '../docs/api/openapi.json'), 'utf8')) as {
  paths: Record<string, { post: { requestBody: { content: { 'application/json': { schema: Schema } } } } }>;
};

function example(schema: Schema): unknown {
  if (schema.type === 'object') {
    return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, value]) => [key, example(value)]));
  }
  const text = schema.type === 'string' ? 'example' : undefined;
  return schema.enum?.[0] ?? schema.default ?? schema.minimum ?? text ?? true;
}

describe('the request bodies in docs/api/openapi.json', () => {
  it.each(['model', 'music', 'sfx', 'skybox', 'sprite', 'sprite-sheet', 'texture', 'tileset-gen', 'voice'])('fit /api/generate/%s', async (name) => {
    await import(`../${name}/route.ts`);
    const route = `/api/generate/${name}`;
    const validate = validators.get(route)!;
    const schema = paths[route].post.requestBody.content['application/json'].schema;
    const full = example(schema) as Record<string, unknown>;
    const read = new Set<string>();
    const watched = new Proxy(full, { get: (target, key) => { read.add(String(key)); return target[String(key)]; } });

    expect(validate(watched)).toMatchObject({ ok: true });
    expect([...read].sort()).toEqual(Object.keys(full).sort());
    expect(validate(Object.fromEntries((schema.required ?? []).map((key) => [key, full[key]])))).toMatchObject({ ok: true });
  });
});
