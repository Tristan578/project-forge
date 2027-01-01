/** Verify the actual generated Fumadocs loader, without adding a public route. */
import assert from 'node:assert/strict';
import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { register } from 'fumadocs-mdx/node';

const docsRoot = new URL('../', import.meta.url);
const source = new URL('.source/', docsRoot);
// The Node loader resolves the actual docs config relative to the workspace.
process.chdir(fileURLToPath(docsRoot));

if (process.argv.includes('--prepare')) {
  // .source is ignored, generated output only. A stale postinstall/dev index
  // must not allow a build with the Next MDX plugin removed to pass this gate.
  await rm(source, { recursive: true, force: true });
} else {
  const serverIndex = new URL('server.ts', source);
  const generatedConfig = new URL('source.config.mjs', source);
  assert((await stat(serverIndex)).isFile(), 'Next build did not generate the MDX server index');
  assert((await stat(generatedConfig)).isFile(), 'Next build did not generate its MDX configuration');
  // createMDX() alone has an index-generation side effect even when its
  // returned Next wrapper is discarded. Check the actual emitted build config
  // too, not just the files that side effect wrote.
  const { config: next } = JSON.parse(await readFile(new URL('.next/required-server-files.json', docsRoot), 'utf8'));
  assert(next?.pageExtensions?.includes('mdx'), 'Next build is missing the MDX page extension');
  assert(next?.turbopack?.rules?.['*.{md,mdx}']?.loaders?.some(entry =>
    entry.loader === 'fumadocs-mdx/webpack/mdx'), 'Next build is missing its Fumadocs MDX loader');

  // Check the actual build-generated configuration *before* the Node loader
  // gets a chance to compile the config again.
  const { docs: collection } = await import(generatedConfig.href);
  const schema = collection?.docs?.schema;
  assert.equal(typeof schema?.safeParse, 'function', 'Generated docs collection has no frontmatter schema');
  assert.equal(schema.safeParse({ commandName: 'loader-probe' }).data?.title, 'loader-probe');
  assert.equal(schema.safeParse({ title: 'Explicit title', commandName: 'loader-probe' }).data?.title, 'Explicit title');
  assert.equal(schema.safeParse({ title: '   ' }).success, false);

  // Fumadocs' Node loader really compiles every imported MDX body and applies
  // the collection schema. This is not a string-only index test or a route.
  register({ macro: false });
  const { docs } = await import(serverIndex.href);
  assert(Array.isArray(docs?.docs), 'Generated docs collection is missing');
  const paths = docs.docs.map(page => page.info.path);
  const generatedCommands = (await readdir(new URL('content/mcp/', docsRoot)))
    .filter(name => name.endsWith('.mdx')).map(name => `mcp/${name}`).sort();
  assert(generatedCommands.length > 0, 'No generated command documents');
  assert.deepEqual(paths.filter(path => path.startsWith('mcp/')).sort(), generatedCommands,
    'Generated server index does not contain exactly the generated command documents');
  for (const name of ['get_export_status', 'replay_input_trace', 'add_skeleton2d_mesh_attachment']) {
    const page = docs.docs.find(doc => doc.info.path === `mcp/${name}.mdx`);
    assert.equal(page?.title, name, `Compiled title for ${name}`);
    assert.equal(typeof page?.body, 'function', `Compiled MDX body for ${name}`);
  }
  for (const path of ['index.mdx', 'api/index.mdx']) {
    const page = docs.docs.find(doc => doc.info.path === path);
    assert(typeof page?.title === 'string' && page.title.trim().length > 0, `Missing compiled title for ${path}`);
  }
  console.log(`Verified actual Fumadocs server index and compiled ${docs.docs.length} documents (${generatedCommands.length} commands).`);
}
