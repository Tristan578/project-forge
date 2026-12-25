import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeEditorAddresses, copyCodeEditor } from '../copy-code-editor';
import { CODE_EDITOR_PATH, CODE_EDITOR_ROOT, CODE_EDITOR_VERSION } from '../../src/lib/scripting/codeEditorFiles';

const webDir = path.resolve(__dirname, '../..');

describe('copyCodeEditor (#10687)', () => {
  let publicDir: string;
  beforeEach(() => { publicDir = mkdtempSync(path.join(os.tmpdir(), 'code-editor-')); });
  afterEach(() => { rmSync(publicDir, { recursive: true, force: true }); });

  it('knows the installed version', () => {
    const installed = createRequire(path.join(webDir, 'package.json'))('monaco-editor/package.json') as { version: string };
    expect(CODE_EDITOR_VERSION).toBe(installed.version);
  });

  it('puts the loader and the editor where the page asks for them, with the licence', () => {
    const target = copyCodeEditor(webDir, publicDir);
    for (const file of ['loader.js', 'editor/editor.main.js', 'editor/editor.main.css']) {
      expect(statSync(path.join(publicDir, CODE_EDITOR_PATH, file)).size, file).toBeGreaterThan(1000);
    }
    expect(existsSync(path.join(target, 'LICENSE'))).toBe(true);
    expect(readdirSync(path.join(publicDir, CODE_EDITOR_ROOT))).toEqual([CODE_EDITOR_VERSION]);
  });

  it('removes another version, and leaves files alone that are there', () => {
    const old = path.join(publicDir, CODE_EDITOR_ROOT, '0.0.1');
    mkdirSync(old, { recursive: true });
    const loader = path.join(copyCodeEditor(webDir, publicDir), 'vs/loader.js');
    expect(existsSync(old)).toBe(false);
    writeFileSync(loader, 'kept');
    copyCodeEditor(webDir, publicDir);
    expect(readFileSync(loader, 'utf8')).toBe('kept');
  });

  it('removes a copy that was abandoned, and leaves one that another process is busy with', () => {
    const root = path.join(publicDir, CODE_EDITOR_ROOT);
    const [abandoned, busy] = ['.0.55.1-1', '.0.55.1-2'].map((name) => path.join(root, name));
    for (const directory of [abandoned, busy]) mkdirSync(directory, { recursive: true });
    const yesterday = Date.now() / 1000 - 86_400;
    utimesSync(abandoned, yesterday, yesterday);
    copyCodeEditor(webDir, publicDir);
    expect([existsSync(abandoned), existsSync(busy)]).toEqual([false, true]);
  });

  it('names every address of the editor, and none that does not exist', () => {
    const source = codeEditorAddresses(webDir);
    // Longer patterns are refused by Next.js.
    expect(source.length).toBeLessThan(4096);
    const [, start, files] = /^(.*):file\((.*)\)$/.exec(source)!;
    const known = new RegExp(`^${start}(?:${files})$`);
    const target = path.join(copyCodeEditor(webDir, publicDir), 'vs');
    const served = readdirSync(target, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => `${start}${path.relative(target, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, '/')}`);
    expect(served.length).toBeGreaterThan(50);
    expect(served.filter((address) => !known.test(address))).toEqual([]);
    for (const missing of ['gone.js', 'loader-js', 'editor/', 'loader.js.map']) expect(known.test(start + missing), missing).toBe(false);
  });
});
