/** What the game modifier teaches its model, against the published tools (#10694). */
import { describe, expect, it } from 'vitest';
import manifest from '@/data/commands.json';
import { COMMANDS_NEEDING_APPROVAL } from '@/lib/chat/approvalCommands';
import { MODIFIER_COMMANDS, MODIFIER_SYSTEM_PROMPT } from '../modifierCommands';

interface Schema { type?: string | string[]; enum?: string[]; properties?: Record<string, Schema>; required?: string[] }
const tools = new Map((manifest as { commands: Array<{ name: string; parameters?: Schema }> }).commands.map((tool) => [tool.name, tool]));

/** `{ enabled, global: { exposure } }`, and `global.exposure` for the inner ones. */
function namesIn(hint: string): string[] {
  const path: string[] = [];
  let last = '';
  const names: string[] = [];
  for (const [token] of hint.matchAll(/[a-zA-Z]+|[{}]/g)) {
    if (token === '{') path.push(last);
    else if (token === '}') path.pop();
    else names.push([...path.slice(1), token].join('.'));
    if (/[a-zA-Z]/.test(token)) last = token;
  }
  return names;
}

const at = (schema: Schema | undefined, path: string) =>
  path.split('.').reduce<Schema | undefined>((inner, name) => inner?.properties?.[name], schema);

describe('the commands of the game modifier', () => {
  it.each(Object.entries(MODIFIER_COMMANDS))('%s exists, with these parameters', (name, params) => {
    const schema = tools.get(name)?.parameters;
    expect(schema, `${name} is not in the manifest`).toBeDefined();
    const required = Object.keys(params).filter((param) => param.endsWith('*')).map((param) => param.slice(0, -1));
    expect(required.sort()).toEqual([...schema?.required ?? []].sort());
    for (const [param, hint] of Object.entries(params)) {
      const published = schema?.properties?.[param.replace(/\*$/, '')];
      expect(published, `${name}.${param}`).toBeDefined();
      if (published?.enum) expect(hint.split(' | ')).toEqual(published.enum);
      if (hint.startsWith('{')) for (const inner of namesIn(hint)) expect(at(published, inner), `${name}.${param}.${inner}`).toBeDefined();
    }
  });

  it('are in the prompt, and nothing else that looks like a command is', () => {
    const taught = [...MODIFIER_SYSTEM_PROMPT.matchAll(/^- (\w+): \{/gm)].map(([, name]) => name);
    expect(taught).toEqual(Object.keys(MODIFIER_COMMANDS));
    expect(MODIFIER_SYSTEM_PROMPT).toMatch(/^- follower: .*speed/m);
  });

  it('need no approval of their own, except the one that the panel names before Apply', () => {
    expect(Object.keys(MODIFIER_COMMANDS).filter((name) => COMMANDS_NEEDING_APPROVAL.has(name))).toEqual(['delete_entities']);
  });
});
