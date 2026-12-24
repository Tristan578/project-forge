// @vitest-environment node
/**
 * A dialog that listens for keys on the document or window hears the keys meant for a dialog on
 * top of it, and can close with it (#10571). This checks that each one asks `useDialogLayer` first.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(process.cwd(), 'src');

/** They hear Escape, and are no dialogs. */
const NOT_A_DIALOG: Record<string, string> = {
  'components/chat/EntityPicker.tsx': 'a list under the chat field',
  'components/editor/ContextMenu.tsx': 'a menu, closed by any click',
  'components/editor/HierarchySearch.tsx': 'listens for Ctrl+F; Escape is the field\'s own',
  'components/editor/InputBindingsPanel.tsx': 'records the next key for a binding; Escape ends that',
  'components/editor/PixelArtEditor.tsx': 'listens for tool keys; Escape is a field\'s own',
  'components/editor/SceneToolbar.tsx': 'listens for Ctrl+S and Ctrl+Shift+N; Escape is a field\'s own',
  'components/editor/TutorialOverlay.tsx': 'leaves keys alone that something else has used',
  'components/game/DialogueOverlay.tsx': 'part of the running game',
  'components/ui/Celebration.tsx': 'covers nothing that can be used, and goes by itself',
};

const LISTENS = /(?:document|window)\.addEventListener\(\s*'keydown'/;
/** At the start of a line, so that a comment does not count. */
const ASKS = /^\s*if \(.*!(?:layerRef\.current\?\.)?takesKey\(\w+\)\) return;/m;

const listeners = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => file.endsWith('.tsx') && !file.includes('__tests__'))
  .map((file) => ({ file, source: readFileSync(path.join(SRC, file), 'utf8') }))
  .filter(({ source }) => LISTENS.test(source) && source.includes('\'Escape\''));

describe('dialogs with a key listener of their own', () => {
  it('ask whether they are on top', () => {
    const dialogs = listeners.filter(({ file }) => !Object.hasOwn(NOT_A_DIALOG, file));
    expect(dialogs.length).toBeGreaterThanOrEqual(8);
    expect(dialogs.filter(({ source }) => !ASKS.test(source)).map(({ file }) => file)).toEqual([]);
  });

  it('are the only ones left out for a reason that still applies', () => {
    const files = listeners.map(({ file }) => file);
    expect(Object.keys(NOT_A_DIALOG).filter((file) => !files.includes(file))).toEqual([]);
  });
});
