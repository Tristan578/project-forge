/**
 * @vitest-environment node
 *
 * `spawnforge/no-fresh-store-selector` (#10778): a store selector that returns
 * a new object or list on every call can render a panel without end (#10751).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, RuleTester, type Rule } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';

import rule from '../../../eslint-rules/no-fresh-store-selector.mjs';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: 'module' },
});

const errors = [{ messageId: 'fresh' }];

ruleTester.run('no-fresh-store-selector', rule as unknown as Rule.RuleModule, {
  valid: [
    'useEditorStore((s) => s.tilesets);',
    'useEditorStore((s) => s.tilesets ?? NO_TILESETS);',
    'useEditorStore((s) => s.byId[id]?.items ?? null);',
    // The contents are compared.
    'useEditorStore(useShallow((s) => s.items.filter(Boolean)));',
    'useEditorStore(useShallow((s) => ({ a: s.a, b: s.b })));',
    // A new list on the way, but a number or a flag comes out.
    'useEditorStore((s) => s.items.filter(Boolean).length);',
    'useEditorStore((s) => Object.keys(s.byId).length > 0);',
    'useEditorStore((s) => s.items.some((i) => i.on));',
    'useEditorStore((s) => { const on = s.items.filter((i) => { return i.on; }); return on.length; });',
    // Text has these methods too, and equal text is equal.
    'useEditorStore((s) => s.name.slice(0, 3));',
    // No selector, or no store.
    'const s = useEditorStore();',
    'useMemo(() => items.filter(Boolean), [items]);',
    'useSyncExternalStore(() => () => {}, () => true, () => false);',
  ],
  invalid: [
    { code: 'useEditorStore((s) => ({ a: s.a }));', errors },
    { code: 'useEditorStore((s) => [s.a, s.b]);', errors },
    { code: 'useEditorStore((s) => s.tilesets ?? {});', errors },
    { code: 'useEditorStore((s) => s.items || []);', errors },
    { code: 'useEditorStore((s) => (id ? s.items[id] : []));', errors },
    { code: 'useEditorStore((s) => s.items.filter(Boolean));', errors },
    { code: 'useEditorStore((s) => s.items?.map((i) => i.id));', errors },
    { code: 'useChatStore((s) => Object.keys(s.byId));', errors },
    { code: 'useChatStore((s) => Array.from(s.ids));', errors },
    { code: 'useChatStore((s) => new Set(s.ids));', errors },
    { code: 'useChatStore((s) => () => s.send());', errors },
    { code: 'useEditorStore((s) => (s.items ?? []) as Item[]);', errors },
    { code: 'useEditorStore((s) => { if (!id) return []; return s.items[id]; });', errors },
    { code: 'useEditorStore(function (s) { return s.items.map(toId); });', errors },
  ],
});

describe('the shipped lint config', () => {
  it.each(['src/components/editor/TilesetPanel.tsx', 'src/stores/chatStore.ts'])('stops it in %s', async (file) => {
    const config = await new ESLint({ cwd: WEB_ROOT }).calculateConfigForFile(path.join(WEB_ROOT, file));
    expect(config.rules['spawnforge/no-fresh-store-selector'][0]).toBe(2);
  });
});
