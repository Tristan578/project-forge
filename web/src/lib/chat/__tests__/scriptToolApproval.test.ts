/**
 * Every AI tool that can turn a script on asks the person first (#10581).
 *
 * A turned-on script runs in the person's own session when they press Play, and what the
 * model writes can come from text in someone else's file. So the tools are found in the
 * source, not listed here: a new handler that sets a script fails until it is gated.
 *
 * @vitest-environment node
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';
import { isDestructiveCommand } from '@/lib/chat/destructiveCommands';
import { AGENT_TOOL_APPROVAL } from '@/lib/ai/spawnforgeAgent';
import { handlerRegistry } from '@/lib/chat/executor';

const SRC = path.resolve(process.cwd(), 'src');
const HANDLERS = 'lib/chat/handlers/';

/** Whatever puts a script on an entity, or opens a scene that can hold some. */
const SINKS = new Set([
  'setScript', 'applyScriptTemplate', 'setEntityScript', 'setPrimaryScript',
  'loadScene', 'loadTemplate', 'restoreCheckpoint', 'startSceneTransition',
]);
/** The engine commands behind them, for a handler that goes past the store. */
const SINK_COMMANDS = new Set(['set_script', 'load_scene', 'apply_script_template']);

/** They set a script that SpawnForge wrote, whatever the model sends. compoundHandlers.test.ts checks it. */
const OWN_SCRIPT_ONLY = ['setup_character'];

/** Files outside the handlers that use one of these, and why no tool needs a gate for it. */
const OUTSIDE_HANDLERS: Readonly<Record<string, string>> = {
  'stores/slices/scriptSlice.ts': 'defines the store actions',
  'stores/slices/sceneSlice.ts': 'defines the store actions',
  'stores/editorStore.ts': 'puts the slices together',
  'lib/game-creation/executors/behaviorScriptExecutor.ts': 'a step of the pipeline, which the person starts from its panel; no tool runs it (checked below)',
  'lib/game-creation/executors/customScriptExecutor.ts': 'a step of the pipeline, as above',
  'lib/scripting/scriptDrafts.ts': 'saves the code that the person typed in the script editor, on or off as it was; a tool can bring the moment forward, not choose the code',
  'lib/scripting/editorScriptHost.ts': 'runs `forge.scene.load`, with which a running game opens a scene of the same project',
  'lib/scripting/scriptRunner.ts': 'passes that on from the script to its host',
  'lib/engine/playSceneLoad.ts': 'loads a published game on its play page, where there is no AI',
  'lib/scenes/sceneManager.ts': 'defines restoreCheckpoint',
  'lib/ai/schemaValidator.ts': 'describes the arguments of set_script',
  'lib/chat/approvalPin.ts': 'reads which code an approval question has to show',
  'lib/chat/destructiveCommands.ts': 'the list of gated tools',
  'lib/mcp/bridgeAllowlist.ts': 'refuses load_scene over the MCP bridge',
  'lib/chat/approvalSummary.ts': 'describes them to the person',
  'lib/scenes/fileScripts.ts': 'turns the scripts of a picked file back on, from the button of its notice; load_scene shows that notice without the button',
};

const parse = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

function visit(node: ts.Node, see: (node: ts.Node) => void): void {
  see(node);
  ts.forEachChild(node, (child) => visit(child, see));
}

/** Read through the parser, so that a comment is not mistaken for code. */
function usesSink(root: ts.Node): boolean {
  let found = false;
  visit(root, (node) => {
    if (ts.isIdentifier(node) && SINKS.has(node.text)) {
      // `setScript(id, source, false)` leaves the script off.
      const callee = ts.isPropertyAccessExpression(node.parent) ? node.parent : node;
      const call = callee.parent;
      const turnsOff = node.text === 'setScript' && ts.isCallExpression(call) && call.expression === callee
        && call.arguments[2]?.kind === ts.SyntaxKind.FalseKeyword;
      if (!turnsOff) found = true;
    }
    if (ts.isStringLiteralLike(node) && SINK_COMMANDS.has(node.text)) found = true;
  });
  return found;
}

const identifiers = (root: ts.Node): Set<string> => {
  const names = new Set<string>();
  visit(root, (node) => { if (ts.isIdentifier(node)) names.add(node.text); });
  return names;
};

/** The tools in `sources` that reach a sink, directly or through a function of these files. */
function toolsThatSetScripts(sources: readonly ts.SourceFile[]): string[] {
  const functions = new Map<string, ts.Node>();
  const tools = new Map<string, ts.Node>();
  for (const source of sources) {
    visit(source, (node) => {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) functions.set(node.name.text, node.body);
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
        && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
        functions.set(node.name.text, node.initializer);
      }
      if (!ts.isObjectLiteralExpression(node) || !ts.isVariableDeclaration(node.parent)) return;
      if (!/ToolHandler/.test(node.parent.type?.getText() ?? '')) return;
      for (const property of node.properties) {
        const name = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) ? property.name.text : null;
        if (name === null) continue;
        if (ts.isPropertyAssignment(property)) tools.set(name, property.initializer);
        else if (ts.isMethodDeclaration(property) && property.body) tools.set(name, property.body);
        else if (ts.isShorthandPropertyAssignment(property)) tools.set(name, property.name);
      }
    });
  }
  const reaching = new Set([...functions].filter(([, body]) => usesSink(body)).map(([name]) => name));
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, body] of functions) {
      if (reaching.has(name) || ![...identifiers(body)].some((used) => reaching.has(used))) continue;
      reaching.add(name);
      grew = true;
    }
  }
  return [...tools]
    .filter(([, body]) => usesSink(body) || [...identifiers(body)].some((used) => reaching.has(used)))
    .map(([name]) => name).toSorted();
}

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /^(lib|stores)\/.*\.ts$/.test(file) && !/\.(test|spec|d)\.ts$|__tests__/.test(file));
const sourceOf = (file: string) => parse(file, readFileSync(path.join(SRC, file), 'utf8'));
const handlerFiles = files.filter((file) => file.startsWith(HANDLERS)).map(sourceOf);
const found = toolsThatSetScripts(handlerFiles);

describe('AI tools that can turn a script on', () => {
  it('are found, and are real tools', () => {
    expect(found).toEqual(expect.arrayContaining([
      'set_script', 'create_script', 'apply_script_template', 'attach_script_to_entity',
      'set_visual_script', 'configure_game_mechanics', 'setup_character', 'load_scene', 'load_template',
    ]));
    for (const name of found) expect(Object.hasOwn(handlerRegistry, name), name).toBe(true);
  });

  it('all need approval, in the browser and on the server', () => {
    const hint = 'Set `destructive: true` in mcp-server/manifest/commands.json (and its two copies), and add it to destructiveCommands.ts';
    expect(found.filter((name) => !isDestructiveCommand(name)), hint).toEqual(OWN_SCRIPT_ONLY);
    // With a script in it, for the one tool whose input decides. A tool that the agent is not offered has no entry.
    const input = { entityConfigs: [{ entityName: 'Door', script: { source: 'x' } }] };
    expect(found.filter((name) => {
      const status = AGENT_TOOL_APPROVAL[name] ?? 'user-approval';
      return (typeof status === 'function' ? status(input) : status) !== 'user-approval';
    }), hint).toEqual(OWN_SCRIPT_ONLY);
  });

  it('are the only way from a tool to a script', () => {
    const others = files.filter((file) => !file.startsWith(HANDLERS) && usesSink(sourceOf(file)));
    expect(others.filter((file) => !Object.hasOwn(OUTSIDE_HANDLERS, file)),
      'A helper that sets a script hides it from this test. Set it in the handler, or say here why no tool reaches it').toEqual([]);
    expect(Object.keys(OUTSIDE_HANDLERS).filter((file) => !others.includes(file)), 'no longer needed here').toEqual([]);
    const pipeline = handlerFiles.filter((source) => /game-creation\/(executors|pipeline)/.test(source.text));
    expect(pipeline.map((source) => source.fileName)).toEqual([]);
  });

  it.each([
    ['directly', 'const h: Record<string, ToolHandler> = { a: async (x, ctx) => { ctx.store.setScript(id, s, true); } };', ['a']],
    ['with a value it is given', 'const h: Record<string, ToolHandler> = { a: async (x, ctx) => { ctx.store.setScript(id, s, x.enabled); } };', ['a']],
    ['turned off', 'const h: Record<string, ToolHandler> = { a: async (x, ctx) => { ctx.store.setScript(id, s, false); } };', []],
    ['taken out of the store first', 'const h: Record<string, ToolHandler> = { a: async (x, ctx) => { const { setScript } = ctx.store; setScript(id, s, true); } };', ['a']],
    ['through two functions', 'function one() { store.setScript(id, s, true); } const two = () => one(); const h: Record<string, ToolHandler> = { a: async () => two(), b: async () => 1 };', ['a']],
    ['through the engine', "const h: Record<string, ToolHandler> = { a: async (x, ctx) => { ctx.dispatchCommand('set_script', x); } };", ['a']],
    ['only in a comment', 'const h: Record<string, ToolHandler> = { a: async () => { /* setScript(id, s, true) */ } };', []],
  ])('recognises a script that is set %s', (_name, code, tools) => {
    expect(toolsThatSetScripts([parse('x.ts', code)])).toEqual(tools);
  });
});
