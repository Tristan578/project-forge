import { describe, expect, it } from 'vitest';
import { extractEdges, isEdgeSource } from '../edges.ts';

const MANIFEST = 'mcp-server/manifest/commands.json';

/** One part that uses everything it offers. Each test changes one file of it. */
const REPOSITORY: Record<string, string> = {
  [MANIFEST]: '{"commands":[{"name":"spawn_entity"},{"name":"write_poem"}]}',
  'engine/src/core/commands/scene.rs': '    match name {\n        "spawn_entity" | "add_entity" => {\n            spawn(payload)\n        }\n    }\n',
  'engine/src/bridge/events.rs': 'emit_event_opt(\n    "ENTITY_SPAWNED", &payload);\n',
  'engine/src/core/terrain.rs': 'pub const TERRAIN_CHANGED_EVENT: &str = "TERRAIN_CHANGED";\n',
  'web/src/hooks/events/sceneEvents.ts': "    case 'ENTITY_SPAWNED': {\n    case 'TERRAIN_CHANGED': {\n",
  'web/src/lib/chat/handlers/poems.ts': '  write_poem: async (args) => {',
  'web/src/lib/db/schema.ts': "export const games = pgTable('published_games', {});",
  'web/src/app/api/games/[id]/route.ts': "const x = { route: '/api/games/[id]' }; await db.update(games).set({});",
  'web/src/components/Game.tsx': "await fetch(`/api/games/${encodeURIComponent(id)}?full=1`); dispatchCommand('add_entity', {}); set.delete(id);",
};
const extract = (change: Record<string, string> = {}) =>
  extractEdges(new Map(Object.entries({ ...REPOSITORY, ...change })));

describe('extractEdges', () => {
  it('finds who offers and who uses each name, with the files that say so', () => {
    const { edges, gaps, dynamic } = extract();
    expect(gaps).toEqual([]);
    expect(dynamic).toEqual([]);
    expect(edges.map(({ contract, name, kind, files, status }) => [contract, name, kind, ...files, status])).toEqual([
      ['command', 'add_entity', 'calls', 'web/src/components/Game.tsx', 'verified'],
      ['command', 'add_entity', 'serves', 'engine/src/core/commands/scene.rs', 'verified'],
      ['command', 'spawn_entity', 'calls', MANIFEST, 'verified'],
      ['command', 'spawn_entity', 'serves', 'engine/src/core/commands/scene.rs', 'verified'],
      ['command', 'write_poem', 'calls', MANIFEST, 'verified'],
      ['command', 'write_poem', 'serves', 'web/src/lib/chat/handlers/poems.ts', 'verified'],
      ['event', 'ENTITY_SPAWNED', 'consumes', 'web/src/hooks/events/sceneEvents.ts', 'verified'],
      ['event', 'ENTITY_SPAWNED', 'emits', 'engine/src/bridge/events.rs', 'verified'],
      ['event', 'TERRAIN_CHANGED', 'consumes', 'web/src/hooks/events/sceneEvents.ts', 'verified'],
      ['event', 'TERRAIN_CHANGED', 'emits', 'engine/src/core/terrain.rs', 'verified'],
      ['route', '/api/games/[]', 'calls', 'web/src/components/Game.tsx', 'verified'],
      ['route', '/api/games/[]', 'serves', 'web/src/app/api/games/[id]/route.ts', 'verified'],
      ['table', 'published_games', 'persists', 'web/src/app/api/games/[id]/route.ts', 'verified'],
    ]);
  });

  it.each([
    ['a removed command', { 'engine/src/core/commands/scene.rs': '"spawn_entity" => {}' }, 'command-without-handler', 'add_entity'],
    ['a tool that nothing answers', { 'web/src/lib/chat/handlers/poems.ts': '' }, 'command-without-handler', 'write_poem'],
    ['a new script command that nothing answers', { 'web/src/lib/scripting/scriptAllowlist.ts': "  'spawn_entity', 'vibrate'," }, 'command-without-handler', 'vibrate'],
    ['a renamed event', { 'engine/src/bridge/events.rs': 'emit_event("ENTITY_ADDED", &payload);', 'web/src/hooks/events/sceneEvents.ts': "case 'TERRAIN_CHANGED': case 'ENTITY_ADDED':" , 'web/src/hooks/events/old.ts': "case 'ENTITY_SPAWNED':" }, 'listener-without-event', 'ENTITY_SPAWNED'],
    ['an event that nobody hears', { 'web/src/hooks/events/sceneEvents.ts': "case 'TERRAIN_CHANGED':" }, 'event-without-listener', 'ENTITY_SPAWNED'],
    ['a call of a route that is not there', { 'web/src/lib/x.ts': "fetch('/api/score')" }, 'call-without-route', '/api/score'],
  ])('reports %s', (_what, change, type, name) => {
    const { gaps, edges } = extract(change as Record<string, string>);
    expect(gaps).toEqual([expect.objectContaining({ type, name })]);
    expect(edges.filter(({ status }) => status === 'inferred').map((edge) => edge.name)).toEqual([name]);
  });

  it('takes no name from a comment, a list of starts, or a constant that is no event', () => {
    expect(extract({
      'web/src/lib/x.ts': "/**\n * fetch('/api/none')\n */\n  // dispatchCommand('none')\nconst START = ['/api/games', '/api/games/*'];\nif (x === 'NOT_FOUND') {}",
    }).gaps).toEqual([]);
  });

  it('answers a script command in the browser too', () => {
    expect(extract({
      'web/src/lib/scripting/scriptAllowlist.ts': "'vibrate'",
      'web/src/lib/scripting/localScriptCommands.ts': "case 'vibrate':",
    }).gaps).toEqual([]);
  });

  it('names the files whose commands it cannot read', () => {
    expect(extract({ 'web/src/lib/run.ts': 'dispatchCommand(step.command, step.payload)' }).dynamic).toEqual(['web/src/lib/run.ts']);
  });

  it('fails on a list of commands that it cannot read', () => {
    expect(() => extract({ [MANIFEST]: '{' })).toThrow();
  });

  it('reads the source, and not its tests', () => {
    expect(Object.keys(REPOSITORY).every(isEdgeSource)).toBe(true);
    for (const file of ['web/src/lib/__tests__/x.ts', 'web/src/lib/x.test.ts', 'web/src/test/x.ts', 'engine/src/core/a_tests.rs', 'docs/x.md', 'web/e2e/x.ts']) {
      expect(isEdgeSource(file)).toBe(false);
    }
  });
});
