/**
 * Puts the files of the installed `monaco-editor` where `next build` and `next dev` serve them
 * from. `next.config.ts` calls it, so that every way to build gets them. See
 * `src/lib/scripting/codeEditorFiles.ts` for why.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { CODE_EDITOR_ROOT, CODE_EDITOR_VERSION } from '../src/lib/scripting/codeEditorFiles';

/**
 * Copy the editor's files into `<publicDir>/monaco/<version>/`, unless they are there.
 * Safe to run from several processes at once: Next.js loads its config in each build worker.
 * @param webDir The `web` directory; `monaco-editor` is looked up from there.
 * @param publicDir The directory that is served.
 * @returns The directory with the files of this version.
 */
export function copyCodeEditor(webDir: string, publicDir = path.join(webDir, 'public')): string {
  const root = path.join(publicDir, CODE_EDITOR_ROOT);
  const target = path.join(root, CODE_EDITOR_VERSION);
  if (existsSync(target)) return target;

  const packageDir = path.dirname(createRequire(path.join(webDir, 'package.json')).resolve('monaco-editor/package.json'));
  const { version } = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as { version: string };
  if (version !== CODE_EDITOR_VERSION) {
    throw new Error(`monaco-editor ${version} is installed, but CODE_EDITOR_VERSION in src/lib/scripting/codeEditorFiles.ts is ${CODE_EDITOR_VERSION}. Set it to ${version}.`);
  }

  mkdirSync(root, { recursive: true });
  for (const old of readdirSync(root)) {
    if (!old.startsWith('.')) rmSync(path.join(root, old), { recursive: true, force: true });
  }
  // Under a name of its own first, so that nobody ever sees half of the files.
  const partial = path.join(root, `.${CODE_EDITOR_VERSION}-${process.pid}`);
  cpSync(path.join(packageDir, 'min', 'vs'), path.join(partial, 'vs'), { recursive: true });
  for (const notice of ['LICENSE', 'ThirdPartyNotices.txt']) {
    cpSync(path.join(packageDir, notice), path.join(partial, notice));
  }
  try {
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    if (!existsSync(target)) throw error; // Otherwise another process was faster.
  }
  return target;
}
