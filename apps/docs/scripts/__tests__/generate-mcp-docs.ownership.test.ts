import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import matter from 'gray-matter';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateMcpDocs } from '../generate-mcp-docs.js';
import { expectedCommandNames, scanCommandPages, verifyOwnedPaths } from '../mcp-doc-ownership.mjs';

const cmd = (name: string, visibility: 'public' | 'internal') => ({
  name, visibility, category: 'scene', description: 'A command',
  parameters: { type: 'object', properties: {} },
});
let root: string;
let manifest: string;
let output: string;
const write = (commands: object[]) => fs.writeFileSync(manifest, JSON.stringify({ version: '1', commands }));
const files = () => fs.readdirSync(output).filter(name => name.endsWith('.mdx')).sort();
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-doc-ownership-'));
  manifest = path.join(root, 'commands.json');
  output = path.join(root, 'mcp');
  fs.mkdirSync(output);
  vi.stubEnv('INCLUDE_INTERNAL', 'false');
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('generated command ownership', () => {
  it('removes internal and retired generated pages on a successful public rebuild without removing hand-authored files', () => {
    write([cmd('current', 'public'), cmd('internal', 'internal'), cmd('retired', 'public')]);
    vi.stubEnv('INCLUDE_INTERNAL', 'true');
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    fs.writeFileSync(path.join(output, 'handbook.mdx'), '---\ntitle: "Hand authored"\n---\nKeep this.\n');
    write([cmd('current', 'public'), cmd('internal', 'internal')]);
    vi.stubEnv('INCLUDE_INTERNAL', 'false');
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    expect(files()).toEqual(['current.mdx', 'handbook.mdx']);
    expect(fs.readFileSync(path.join(output, 'handbook.mdx'), 'utf-8')).toContain('Keep this.');
  });

  it('fails closed and leaves prior pages unchanged on invalid manifest entries', () => {
    write([cmd('current', 'public'), cmd('retired', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const before = files().map(name => [name, fs.readFileSync(path.join(output,name),'utf-8')]);
    write([cmd('different', 'public'), { ...cmd('invalid-name!', 'internal') }]);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(files().map(name => [name, fs.readFileSync(path.join(output,name),'utf-8')])).toEqual(before);
  });

  it.each([
    { ...cmd('bad', 'public'), parameters: { type: 'object', properties: { arg: {} } } },
    { ...cmd('bad', 'public'), description: '' },
    { ...cmd('bad', 'public'), description: '   ' },
    { ...cmd('bad', 'public'), parameters: { type: 'object', properties: { arg: { type: 'nonsense' } } } },
    { ...cmd('bad', 'public'), parameters: { type: 'object', properties: { arg: { type: ['string', 'nonsense'] } } } },
    { ...cmd('bad', 'public'), parameters: { type: 'object', properties: { arg: { type: [] } } } },
    { ...cmd('bad', 'public'), parameters: { type: 'object', properties: { arg: { type: 'string', description: 3 } } } },
  ])('refuses invalid rendered metadata without writing or pruning', bad => {
    write([cmd('old', 'public'), cmd('retired', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const before = files().map(name => [name, fs.readFileSync(path.join(output, name), 'utf8')]);
    write([cmd('new', 'public'), bad]);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(files().map(name => [name, fs.readFileSync(path.join(output, name), 'utf8')])).toEqual(before);
  });

  it.each(['public', 'internal'] as const)('preserves handwritten edits to generated %s table cells before any write or prune', visibility => {
    const edited = { ...cmd('edited', visibility), parameters: { type: 'object', properties: { arg: { type: 'string', description: 'Original instructions' } } } };
    vi.stubEnv('INCLUDE_INTERNAL', 'true');
    write([edited, cmd('untouched', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const file = path.join(output, 'edited.mdx');
    const manual = fs.readFileSync(file, 'utf8').replace('Original instructions', 'Handwritten operator notes');
    fs.writeFileSync(file, manual);
    const before = files().map(name => [name, fs.readFileSync(path.join(output, name), 'utf8')]);
    vi.stubEnv('INCLUDE_INTERNAL', 'false');
    write([edited, cmd('new', 'public')]);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(files().map(name => [name, fs.readFileSync(path.join(output, name), 'utf8')])).toEqual(before);
  });

  it('migrates a matching unsigned historical marker, but preserves an altered one', () => {
    const command = { ...cmd('old', 'internal'), parameters: { type: 'object', properties: { arg: { type: 'string', description: 'Original' } } } };
    write([command, cmd('current', 'public')]);
    vi.stubEnv('INCLUDE_INTERNAL', 'true');
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const file = path.join(output, 'old.mdx');
    const unsigned = fs.readFileSync(file, 'utf8').replace(/^generatedDigest:.*\n/m, '');
    fs.writeFileSync(file, unsigned.replace('Original', 'Operator note'));
    vi.stubEnv('INCLUDE_INTERNAL', 'false');
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toContain('Operator note');
    fs.writeFileSync(file, unsigned);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    expect(files()).toEqual(['current.mdx']);
  });

  it('refuses a modified fingerprint rather than overwriting the page', () => {
    write([cmd('old', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const file = path.join(output, 'old.mdx');
    const changed = fs.readFileSync(file, 'utf8').replace(/^generatedDigest:.*$/m, 'generatedDigest: "not-a-digest"');
    fs.writeFileSync(file, changed);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toEqual(changed);
  });

  it.each([
    { ...cmd('new', 'public'), description: 'Bad \ud800' },
    { ...cmd('new', 'public'), description: 'Bad \udc00' },
    { ...cmd('new', 'public'), parameters: { type: 'object', properties: { arg: { type: 'string', description: 'Bad \ud800' } } } },
  ])('preserves prior exact bytes when generated text cannot encode losslessly as UTF-8', invalid => {
    write([cmd('old', 'public'), cmd('retired', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const before = files().map(name => [name, fs.readFileSync(path.join(output, name))]);
    write([invalid]);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(files().map(name => [name, fs.readFileSync(path.join(output, name))])).toEqual(before);
  });

  it('preserves invalid UTF-8 existing bytes even when decoding would yield an otherwise valid fingerprint', () => {
    write([{ ...cmd('old', 'public'), description: 'Literal replacement character: \ufffd' }, cmd('keep', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const file = path.join(output, 'old.mdx');
    const original = fs.readFileSync(file);
    const replacementBytes = Buffer.from('\ufffd', 'utf8');
    const index = original.indexOf(replacementBytes);
    expect(index).toBeGreaterThan(0);
    const corrupted = Buffer.concat([original.subarray(0, index), Buffer.from([0xff]), original.subarray(index + replacementBytes.length)]);
    expect(corrupted.toString('utf8')).toBe(original.toString('utf8'));
    fs.writeFileSync(file, corrupted);
    const before = files().map(name => [name, fs.readFileSync(path.join(output, name))]);
    write([cmd('keep', 'public')]);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(files().map(name => [name, fs.readFileSync(path.join(output, name))])).toEqual(before);
  });

  it('refuses malformed raw UTF-8 in a manifest before JSON decoding and preserves all prior pages', () => {
    write([cmd('old', 'public'), cmd('keep', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const before = files().map(name => [name, fs.readFileSync(path.join(output, name))]);
    const encoded = Buffer.from(JSON.stringify({ commands: [{ ...cmd('new', 'public'), description: 'Literal \ufffd' }] }), 'utf8');
    const replacementBytes = Buffer.from('\ufffd', 'utf8');
    const index = encoded.indexOf(replacementBytes);
    expect(index).toBeGreaterThan(0);
    const malformed = Buffer.concat([encoded.subarray(0, index), Buffer.from([0xff]), encoded.subarray(index + replacementBytes.length)]);
    expect(malformed.toString('utf8')).toBe(encoded.toString('utf8'));
    fs.writeFileSync(manifest, malformed);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(files().map(name => [name, fs.readFileSync(path.join(output, name))])).toEqual(before);
  });

  it('keeps and safely migrates genuine Unicode supplementary characters and U+FFFD', () => {
    const description = 'Valid rocket \ud83d\ude80 and literal replacement \ufffd';
    write([{ ...cmd('old', 'public'), description }]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const file = path.join(output, 'old.mdx');
    expect(matter(fs.readFileSync(file, 'utf8')).data.description).toBe(description);
    write([cmd('new', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    expect(files()).toEqual(['new.mdx']);
  });

  it('round-trips literal backslashes through the actual YAML parser before pruning', () => {
    vi.stubEnv('INCLUDE_INTERNAL', 'true');
    write([cmd('old_internal', 'internal'), cmd('old_public', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    vi.stubEnv('INCLUDE_INTERNAL', 'false');
    const description = 'Matches \\d digits and \\n literally.';
    write([{ ...cmd('new_public', 'public'), description }]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    expect(files()).toEqual(['new_public.mdx']);
    expect(matter(fs.readFileSync(path.join(output, 'new_public.mdx'), 'utf8')).data.description).toBe(description);
  });

  it('refuses a hand-authored collision without replacing the page or pruning old generated content', () => {
    write([cmd('retired', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    fs.writeFileSync(path.join(output,'current.mdx'),'---\ntitle: "Mine"\n---\nHand-authored manual.\n');
    const before = files().map(name => [name, fs.readFileSync(path.join(output,name),'utf-8')]);
    write([cmd('current','public')]);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(files().map(name => [name, fs.readFileSync(path.join(output,name),'utf-8')])).toEqual(before);
  });
  it('recognizes exact historical markerless output, not arbitrary hand-authored command-shaped pages', () => {
    write([cmd('public_one', 'public'), cmd('internal_one', 'internal')]);
    vi.stubEnv('INCLUDE_INTERNAL', 'true');
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const legacy = path.join(output, 'internal_one.mdx');
    fs.writeFileSync(legacy, fs.readFileSync(legacy, 'utf8').replace(/^generated(?:By|Digest):.*\n/gm, ''));
    vi.stubEnv('INCLUDE_INTERNAL', 'false');
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    expect(files()).toEqual(['public_one.mdx']);
    const ambiguous = path.join(output, 'manual.mdx');
    fs.writeFileSync(ambiguous, '---\ncommandName: "manual"\ncategory: "scene"\nvisibility: "internal"\ndescription: "Manual notes"\n---\nHand-authored content.\n');
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(fs.readFileSync(ambiguous, 'utf8')).toContain('Hand-authored content.');
  });

  it('verifies generator-owned paths independently of the current directory', () => {
    const commands = [cmd('public_one', 'public'), cmd('internal_one', 'internal')];
    write(commands);
    vi.stubEnv('INCLUDE_INTERNAL', 'true');
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const expected = expectedCommandNames({ commands }, false);
    const owned = () => [...scanCommandPages(output)].filter(([, page]) => page.ownership === 'owned' || page.ownership === 'legacy').map(([name]) => name);
    expect(() => verifyOwnedPaths(expected, owned())).toThrow(/unexpected internal_one/);
    vi.stubEnv('INCLUDE_INTERNAL', 'false');
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    expect(() => verifyOwnedPaths(expected, owned())).not.toThrow();
    fs.unlinkSync(path.join(output, 'public_one.mdx'));
    expect(() => verifyOwnedPaths(expected, owned())).toThrow(/missing public_one/);
  });

  it('does not prune when a write fails after another page was rendered', () => {
    write([cmd('retired', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const old = fs.readFileSync(path.join(output,'retired.mdx'), 'utf8');
    write([cmd('first', 'public'), cmd('second', 'public')]);
    const nativeRename = fs.renameSync.bind(fs);
    const rename = vi.spyOn(fs,'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('second.mdx')) throw new Error('injected write failure');
      nativeRename(from, to);
    });
    try {
      expect(generateMcpDocs(manifest, output).fatal).toBe(true);
      expect(fs.readFileSync(path.join(output,'retired.mdx'), 'utf8')).toBe(old);
      expect(fs.readdirSync(output).some(name => name.endsWith('.tmp'))).toBe(false);
    } finally { rename.mockRestore(); }
  });

  it('preserves symlinks and their targets instead of replacing or traversing them', () => {
    const manual = path.join(root,'manual.mdx');
    fs.writeFileSync(manual,'Do not touch me.');
    fs.symlinkSync(manual,path.join(output,'public_one.mdx'));
    write([cmd('public_one','public')]);
    expect(generateMcpDocs(manifest,output).fatal).toBe(true);
    expect(fs.lstatSync(path.join(output,'public_one.mdx')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(manual,'utf8')).toBe('Do not touch me.');
  });

  it.each([
    { commands: [cmd('duplicate', 'public'), cmd('duplicate','internal')] },
    { commands: [{ ...cmd('bad','public'), visibility: 'private' }] },
    { commands: [{ ...cmd('bad','public'), parameters: null }] },
  ])('rejects invalid or duplicate command identities before pruning', ({ commands }) => {
    write([cmd('old','public')]);
    expect(generateMcpDocs(manifest,output).errors).toEqual([]);
    const before = fs.readFileSync(path.join(output,'old.mdx'),'utf8');
    write(commands);
    expect(generateMcpDocs(manifest,output).fatal).toBe(true);
    expect(fs.readFileSync(path.join(output,'old.mdx'),'utf8')).toBe(before);
  });

  it('reconciles an actual full manifest dirty internal-to-public rebuild using legacy pages', () => {
    const actual = fileURLToPath(new URL('../../data/commands.json', import.meta.url));
    const parsed = JSON.parse(fs.readFileSync(actual, 'utf8'));
    const internal = expectedCommandNames(parsed, true), publicNames = expectedCommandNames(parsed, false);
    expect(publicNames.length).toBeGreaterThan(0);
    expect(internal.length).toBeGreaterThan(publicNames.length);
    const owned = () => [...scanCommandPages(output)].filter(([, page]) => page.ownership === 'owned' || page.ownership === 'legacy').map(([name]) => name);
    vi.stubEnv('INCLUDE_INTERNAL', 'true');
    expect(generateMcpDocs(actual, output)).toMatchObject({ generatedCount: internal.length, errors: [] });
    for (const name of internal) {
      const file = path.join(output, `${name}.mdx`);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^generated(?:By|Digest):.*\n/gm, ''));
    }
    expect(() => verifyOwnedPaths(internal, owned())).not.toThrow();
    expect(() => verifyOwnedPaths(publicNames, owned())).toThrow(/unexpected/);
    fs.writeFileSync(path.join(output, 'handbook.mdx'), '---\ntitle: Handbook\n---\nKeep it.\n');
    vi.stubEnv('INCLUDE_INTERNAL', 'false');
    expect(generateMcpDocs(actual, output)).toMatchObject({ generatedCount: publicNames.length, errors: [] });
    expect(() => verifyOwnedPaths(publicNames, owned())).not.toThrow();
    expect(fs.readFileSync(path.join(output, 'handbook.mdx'), 'utf8')).toContain('Keep it.');
  });

  it.each([
    { commands: [] },
    { commands: [cmd('internal_only', 'internal')] },
    { commands: [{ ...cmd('bad', 'public'), parameters: { type: 'string', properties: {} } }] },
    { commands: [{ ...cmd('bad', 'public'), parameters: { type: 'object', properties: {}, required: ['unknown'] } }] },
  ])('fails closed for an empty selected manifest or malformed parameter schema', ({ commands }) => {
    write([cmd('keep', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const old = fs.readFileSync(path.join(output,'keep.mdx'),'utf8');
    write(commands);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(fs.readFileSync(path.join(output,'keep.mdx'),'utf8')).toBe(old);
  });

  it.each([false, true])('preserves appended handwritten notes, even with repeated generated footer (legacy=%s)', legacy => {
    write([cmd('keep', 'public'), cmd('other', 'public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const file = path.join(output,'keep.mdx');
    const original = fs.readFileSync(file,'utf8');
    const notes = (legacy ? original.replace(/^generated(?:By|Digest):.*\n/gm, '') : original) +
      '\n## Handwritten operator notes\nNever remove this original guidance.\n\nPart of the [scene](/mcp/scene) command group.\n';
    fs.writeFileSync(file, notes);
    write([cmd('other','public')]);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(fs.readFileSync(file,'utf8')).toBe(notes);
  });

  it('preserves a complete historical template when no current manifest entry establishes its provenance', () => {
    write([cmd('keep', 'public'), cmd('other','public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const file = path.join(output,'keep.mdx');
    const legacy = fs.readFileSync(file,'utf8').replace(/^generated(?:By|Digest):.*\n/gm,'');
    fs.writeFileSync(file,legacy);
    write([cmd('other','public')]);
    expect(generateMcpDocs(manifest, output).fatal).toBe(true);
    expect(fs.readFileSync(file,'utf8')).toBe(legacy);
  });

  it('preserves a plausible historical command page whose complete content differs from the manifest', () => {
    write([cmd('keep', 'public'), cmd('other','public')]);
    expect(generateMcpDocs(manifest, output).errors).toEqual([]);
    const file = path.join(output,'keep.mdx');
    const legacy = fs.readFileSync(file,'utf8').replace(/^generated(?:By|Digest):.*\n/gm,'')
      .replaceAll('A command','Manual prose');
    fs.writeFileSync(file,legacy);
    expect(generateMcpDocs(manifest,output).fatal).toBe(true);
    expect(fs.readFileSync(file,'utf8')).toBe(legacy);
  });

});
