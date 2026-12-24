/**
 * Every place that reads a scene from the database either goes through
 * `sceneForOthers.ts`, or is listed here as one that only serves the scene's owner
 * (#10569). A new route that hands a scene to someone else fails until it does.
 *
 * Limits: it checks that the file calls the module, not that every path in it does, and
 * it does not see a read written in raw SQL.
 *
 * @vitest-environment node
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';

const SRC = path.resolve(process.cwd(), 'src');
const MODULE = '@/lib/security/sceneForOthers';

/** Readers that never give a scene to anyone but its owner, and why. */
const OWNER_ONLY: Readonly<Record<string, string>> = {
  'app/api/publish/route.ts': 'publishes the caller\'s own project, found by project id AND user id',
  'lib/projects/service.ts': 'every query is limited to the user id it is given',
  'lib/projects/scenes.ts': 'finds scenes by user id, except in `getSceneToPublish`; its callers are checked here',
  'lib/storage/publishedGameStorage.ts': 'defines the bundle reader; its callers are checked here',
  'lib/db/schema.ts': 'declares the columns',
};

const parse = (file: string, text: string) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

function visit(node: ts.Node, see: (node: ts.Node) => void): void {
  see(node);
  ts.forEachChild(node, (child) => visit(child, see));
}

/** Read through the parser, so that a comment or a string is not mistaken for code. */
function inspect(source: ts.SourceFile) {
  let readsScene = false;
  let quarantinesAlone = false;
  const imported = new Set<string>();
  const called = new Set<string>();
  visit(source, (node) => {
    if (ts.isImportDeclaration(node) && (node.moduleSpecifier as ts.StringLiteral).text === MODULE) {
      const names = node.importClause?.namedBindings;
      if (names && ts.isNamedImports(names)) for (const name of names.elements) imported.add(name.name.text);
    }
    if (ts.isIdentifier(node) && ['publishedSceneData', 'readPublishedGameBundle', 'getSceneToPublish'].includes(node.text)) readsScene = true;
    if (ts.isIdentifier(node) && node.text === 'quarantineRemixedScripts') quarantinesAlone = true;
    if (ts.isPropertyAccessExpression(node) && ['projects.sceneData', 'projectScenes.data'].includes(node.getText(source))) readsScene = true;
    if (!ts.isCallExpression(node)) return;
    if (ts.isIdentifier(node.expression)) called.add(node.expression.text);
    // `select()` without columns reads all of them, the scene included. So does the query API.
    const text = node.getText(source).replace(/\s+/g, '');
    if (/\.select\(\)\.from\((projects|publishedGames)\)$/.test(text)) readsScene = true;
    if (/\.select\(\)\..*(projects|publishedGames)[,)]/.test(text)) readsScene = true;
    if (/\.select\(\{.*?:(projects|publishedGames)[,}]/.test(text)) readsScene = true;
    if (/\.query\.(projects|publishedGames)\.\w+\(/.test(text)) readsScene = true;
  });
  return { readsScene, quarantinesAlone, protects: [...imported].some((name) => called.has(name)) };
}

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /\.tsx?$/.test(file) && !/\.(test|spec|d)\.tsx?$|__tests__|^test\//.test(file));
const results = new Map(files.map((file) => [file, inspect(parse(file, readFileSync(path.join(SRC, file), 'utf8')))]));
const readers = files.filter((file) => results.get(file)!.readsScene);

describe('scenes given to other people', () => {
  it('go through sceneForOthers', () => {
    const unprotected = readers.filter((file) => !(file in OWNER_ONLY) && !results.get(file)!.protects);
    expect(unprotected, 'Use toRemixScene for a copy in someone else\'s project, toPlayerScene only for playing, or list the file as owner-only').toEqual([]);
  });

  it('finds the readers there are, and no exemption is left over', () => {
    expect(readers, 'A file that no longer reads a scene must be removed from OWNER_ONLY').toEqual(expect.arrayContaining([
      ...Object.keys(OWNER_ONLY),
      'app/api/play/[userId]/[slug]/route.ts',
      'app/api/play/[userId]/[slug]/remix/route.ts',
      'app/api/community/games/[id]/fork/route.ts',
    ]));
  });

  // It turns scripts off but keeps the creator's file names and prompts.
  it('are never only quarantined', () => {
    expect(files.filter((file) => results.get(file)!.quarantinesAlone).toSorted(), 'Use toRemixScene instead')
      // fileScripts.ts gives nobody a scene: it turns off the scripts of a file that the person opens.
      .toEqual(['lib/scenes/fileScripts.ts', 'lib/security/remixSanitizer.ts', 'lib/security/sceneForOthers.ts']);
  });

  it.each([
    ['a column', 'db.select({ sceneData: projects.sceneData }).from(projects)', true],
    ['every column', 'db\n  .select()\n  .from(publishedGames)\n  .where(x)', true],
    ['every column, through a join', 'db.select().from(likes).innerJoin(projects, eq(a, b))', true],
    ['a whole table', 'db.select({ project: projects }).from(projects)', true],
    ['the query API', 'db.query.projects.findFirst({})', true],
    ['the bundle', 'await readPublishedGameBundle(key)', true],
    ['a stored scene of a project', 'db.select({ data: projectScenes.data }).from(projectScenes)', true],
    ['the scene to publish', 'await getSceneToPublish(project)', true],
    ['other columns', 'db.select({ id: projects.id }).from(projects)', false],
    ['a comment', '// projects.sceneData', false],
  ])('recognises a read of %s', (_name, code, reads) => {
    expect(inspect(parse('x.ts', code)).readsScene).toBe(reads);
  });

  it('does not accept an import that is never called, or a call to something else', () => {
    const uses = (code: string) => inspect(parse('x.ts', code)).protects;
    expect(uses(`import { toRemixScene } from '${MODULE}'; toRemixScene(s);`)).toBe(true);
    expect(uses(`import { toRemixScene } from '${MODULE}'; // toRemixScene(s)`)).toBe(false);
    expect(uses('const toRemixScene = (s) => s; toRemixScene(s);')).toBe(false);
  });
});
