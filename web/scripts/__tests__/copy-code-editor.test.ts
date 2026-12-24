import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyCodeEditor } from '../copy-code-editor';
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
});
