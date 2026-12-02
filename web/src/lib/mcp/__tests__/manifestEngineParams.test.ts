import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import manifestJson from '@/data/commands.json';
import { STORE_TRANSLATED_2D_COMMANDS } from '@/lib/chat/handlers/__tests__/storeTranslated2dCommands';

interface ManifestCommand {
  name: string;
  parameters?: { properties?: Record<string, unknown> };
}

const commands = (manifestJson as { commands: ManifestCommand[] }).commands;

/**
 * An MCP call reaches the editor through `executeToolCall`, and most sprites/2D chat
 * handlers then forward the tool's arguments to the same-named engine command. For
 * those, a manifest parameter the engine handler never reads is a parameter that
 * cannot work. This pins the manifest's spelling to the keys each sprites/2D engine
 * handler reads, so a typo like `project_type` (engine: `projectType`) fails here,
 * not in a user's client.
 *
 * Commands whose chat handler translates the arguments into a store action instead
 * are listed in `STORE_TRANSLATED_2D_COMMANDS`. Their contract is the handler's
 * schema, which `manifestSchemaParity.test.ts` pins; here they are only checked for
 * still being translated.
 */
const spritesSource = readFileSync(
  resolve(__dirname, '../../../../../engine/src/core/commands/sprites.rs'),
  'utf-8',
);

const HANDLERS_2D_SOURCE = readFileSync(
  resolve(__dirname, '../../chat/handlers/handlers2d.ts'),
  'utf-8',
);

/** Source of the chat handler registered as `<command>: async (` in handlers2d.ts. */
function chatHandlerSource(command: string): string | null {
  const start = HANDLERS_2D_SOURCE.search(new RegExp(`^ {2}${command}: async \\(`, 'm'));
  if (start === -1) return null;
  const rest = HANDLERS_2D_SOURCE.slice(start + 1);
  const next = rest.search(/^ {2}[a-z_0-9]+: async \(/m);
  return next === -1 ? rest : rest.slice(0, next);
}

const TRANSLATED = new Set<string>(Object.keys(STORE_TRANSLATED_2D_COMMANDS));

/** Keys a handler reads from its payload, by handler name (`handle_<command>`). */
function payloadKeys(command: string): Set<string> | null {
  const start = spritesSource.indexOf(`fn handle_${command}(`);
  if (start === -1) return null;
  const rest = spritesSource.slice(start + 1);
  const next = rest.search(/\nfn /);
  const body = next === -1 ? rest : rest.slice(0, next);
  return new Set([...body.matchAll(/payload(?:\.get\(|\[)"([A-Za-z0-9_]+)"/g)].map((m) => m[1]));
}

describe('manifest parameter names match the engine handler (sprites domain)', () => {
  it('finds the set_project_type handler', () => {
    expect(payloadKeys('set_project_type')).not.toBeNull();
  });

  it('spells set_project_type\'s parameter projectType', () => {
    const command = commands.find((c) => c.name === 'set_project_type');
    expect(Object.keys(command?.parameters?.properties ?? {})).toEqual(['projectType']);
  });

  for (const command of commands) {
    const keys = payloadKeys(command.name);
    if (!keys || TRANSLATED.has(command.name)) continue;
    it(`${command.name}: every manifest parameter is read by the engine`, () => {
      const unread = Object.keys(command.parameters?.properties ?? {}).filter((p) => !keys.has(p));
      expect(unread).toEqual([]);
    });
  }
});

describe('2D commands the chat handler translates instead of forwarding (#10498)', () => {
  it.each(Object.keys(STORE_TRANSLATED_2D_COMMANDS))('%s is still in the manifest', (name) => {
    expect(commands.some((c) => c.name === name)).toBe(true);
  });

  it.each(Object.keys(STORE_TRANSLATED_2D_COMMANDS))(
    '%s has a chat handler that does not forward its arguments to the same engine command',
    (name) => {
      const source = chatHandlerSource(name);
      expect(source, `no chat handler for ${name} in handlers2d.ts`).not.toBeNull();
      // A handler that dispatches its own name sends the engine a payload, so the
      // engine comparison above must apply to it again: take it off the list.
      expect(source).not.toMatch(new RegExp(`dispatchCommand\\(\\s*['"]${name}['"]`));
    },
  );
});
