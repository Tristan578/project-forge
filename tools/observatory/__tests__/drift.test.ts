import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const tsxLoader = import.meta.resolve('tsx');
const MODULES = ['scan.ts', 'edges.ts', 'operations.ts', 'drift.ts', 'capabilityRules.ts'];
const repos: string[] = [];
afterEach(() => { for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true }); });

const PROGRAM = [{
  id: 'kite', title: 'Kites', epic: 1, acceptance: 9,
  requirements: [{ id: 'kite.FR-1', issue: 2, title: 'Fly', operations: { 'kite.FR-1.OP-01': 'Start', 'kite.FR-1.OP-02': 'Land' } }],
}];
/** Every reviewed capability needs its files. They are not what is tested here. */
const RULES = readFileSync(join(packageDir, 'capabilityRules.ts'), 'utf8')
  .replace(/export const CAPABILITY_RULES: CapabilityRule\[\] = \[[\s\S]*?\n\];/, 'export const CAPABILITY_RULES: CapabilityRule[] = [];');
const file = {
  route: 'web/src/app/api/generate/route.ts',
  arms: 'engine/src/core/commands/scene.rs',
  bridge: 'engine/src/bridge/events.rs',
  events: 'web/src/hooks/events/scene.ts',
  editor: 'web/src/components/Editor.tsx',
  test: 'web/src/components/Editor.test.tsx',
  operations: 'tools/observatory/operations.json',
  rules: 'tools/observatory/capabilityRules.ts',
};

/**
 * The real rules, on a small repository that already has one gap on its main branch.
 * @param more Files that main has too.
 */
function repository(more: Record<string, string> = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'observatory-drift-'));
  repos.push(repo);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo });
  const write = (name: string, text: string | null) => {
    if (text === null) return git('rm', '-q', name);
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
    return git('add', name);
  };
  git('init', '-q', '-b', 'main');
  for (const module of MODULES) {
    mkdirSync(join(repo, 'tools/observatory'), { recursive: true });
    copyFileSync(join(packageDir, module), join(repo, 'tools/observatory', module));
  }
  write('tools/observatory/package.json', '{"type":"module"}');
  write('tools/observatory/aliases.json', '{"aliases":[]}');
  write(file.rules, RULES);
  write(file.operations, JSON.stringify(PROGRAM));
  write(file.route, 'export const POST = 1;');
  write(file.arms, '    "spawn" => {}\n    "despawn" => {}\n');
  write(file.bridge, 'emit_event("SPAWNED", &p);\nemit_event("OLD_AND_UNHEARD", &p);');
  write(file.events, "case 'SPAWNED':");
  write(file.editor, "dispatchCommand('spawn'); dispatchCommand('despawn'); // kite.FR-1.OP-01");
  write(file.test, "it('starts (kite.FR-1.OP-01)')");
  for (const [name, text] of Object.entries(more)) write(name, text);
  git('add', '.');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'change');
  const check = () => {
    git('commit', '-q', '--allow-empty', '-m', 'change');
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', tsxLoader, join(repo, 'tools/observatory/drift.ts'), 'main'], {
      cwd: repo, encoding: 'utf8', timeout: 15_000, env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    });
    return { status, stdout, stderr };
  };
  return { write, git, check };
}

describe('drift', () => {
  it('lets a change through that keeps every name in its place, whatever main lacks', () => {
    const { write, git, check } = repository();
    write('web/src/app/api/generate/haiku/route.ts', '');
    write(file.arms, '    "spawn" => {}\n    "despawn" => {}\n    "wave" => {}\n');
    git('mv', file.editor, 'web/src/components/Studio.tsx');
    const { status, stdout, stderr } = check();
    expect(status, stdout + stderr).toBe(0);
    expect(stdout).toContain('Routes: +/api/generate/haiku');
    expect(stdout).toContain('Commands: +wave');
    expect(stdout).toContain('Everything has its place.');
    expect(stdout).not.toContain('OLD_AND_UNHEARD');
  });

  it('stops nobody for a folder or an alias that main lacks', () => {
    const main = { 'mobile/index.ts': '', 'tools/observatory/aliases.json': '{"aliases":[{"from":"a","to":"b"}]}' };
    const { write, check } = repository(main);
    write('web/src/app/api/generate/haiku/route.ts', '');
    const { status, stdout, stderr } = check();
    expect(status, stdout + stderr).toBe(0);
    expect(stdout).toContain('Everything has its place.');

    // The next one is still the change's own.
    write('desktop/index.ts', '');
    const more = check();
    expect(more.status).toBe(1);
    expect(more.stdout).toContain('1 to put right.');
    expect(more.stdout).toContain('No capability: desktop/index.ts.');
  });

  it('fails for a rule that is taken away from files that main has', () => {
    const { write, check } = repository();
    write(file.rules, RULES.replace("'capabilities', 'chat', 'game', 'generate', 'jobs'", "'capabilities', 'chat', 'game', 'jobs'"));
    const { status, stdout, stderr } = check();
    expect(stdout, stderr).toContain(`No capability: ${file.route}.`);
    expect(status).toBe(1);
  });

  it.each([
    ['a new group of routes', { 'web/src/app/api/teleport/route.ts': '' }, 'No capability: web/src/app/api/teleport/route.ts.'],
    ['a new part of the repository', { 'mobile/index.ts': '', 'mobile/__tests__/index.test.ts': '' }, 'No capability: mobile/ (2 files).'],
    ['a command that is still used', { [file.arms]: '    "spawn" => {}\n' }, 'Command without a handler: despawn (web/src/components/Editor.tsx).'],
    ['an event with another name', { [file.bridge]: 'emit_event("ENTITY_SPAWNED", &p);' }, 'Listener without an event: SPAWNED (web/src/hooks/events/scene.ts).'],
    ['a call of a route that is not there', { 'web/src/lib/utils/x.ts': "fetch('/api/score')" }, 'Call without a route: /api/score (web/src/lib/utils/x.ts).'],
    ['a route that is removed and still called', { 'web/src/lib/utils/x.ts': "fetch('/api/generate')", [file.route]: null }, 'Call without a route: /api/generate (web/src/lib/utils/x.ts).'],
    ['an operation that does not exist', { 'web/src/lib/utils/x.ts': '// kite.FR-7.OP-01' }, 'Unknown operation: kite.FR-7.OP-01 (web/src/lib/utils/x.ts).'],
    ['an operation without its last test', { [file.test]: "it('starts')" }, 'Operation without its last test: kite.FR-1.OP-01'],
    ['an operation that is taken away', { [file.operations]: JSON.stringify(PROGRAM).replace(',"kite.FR-1.OP-02":"Land"', '') }, 'Operation taken away: kite.FR-1.OP-02.'],
    ['an alias that leads nowhere', { 'tools/observatory/aliases.json': '{"aliases":[{"from":"a","to":"b"}]}' }, 'Broken alias: a.'],
  ])('fails for %s, and names it', (_what, changes, problem) => {
    const { write, check } = repository();
    for (const [name, text] of Object.entries(changes)) write(name, text);
    const { status, stdout, stderr } = check();
    expect(stdout, stderr).toContain(problem);
    expect(status).toBe(1);
  });

  it('takes an exception with a reason, a domain for a new group, and a new name for an operation', () => {
    const { write, check } = repository();
    write('web/src/lib/utils/x.ts', "fetch('/api/score')");
    write('web/src/app/api/teleport/route.ts', '');
    write(file.operations, JSON.stringify(PROGRAM).replace(',"kite.FR-1.OP-02":"Land"', ''));
    write('tools/observatory/aliases.json', '{"aliases":[{"from":"kite.FR-1.OP-02","to":"kite.FR-1"}]}');
    const rules = RULES.replace("'capabilities', 'chat', 'game',", "'capabilities', 'chat', 'game', 'teleport',");
    write(file.rules, rules.replace('LINK_EXCEPTIONS: Record<string, string> = {}', "LINK_EXCEPTIONS: Record<string, string> = { '/api/score': 'Another server answers it.' }"));
    const { status, stdout, stderr } = check();
    expect(status, stdout + stderr).toBe(0);
    write(file.rules, rules.replace('LINK_EXCEPTIONS: Record<string, string> = {}', "LINK_EXCEPTIONS: Record<string, string> = { '/api/score': ' ' }"));
    expect(check().stderr).toContain('/api/score needs a reason');
  });

  it('stops when it cannot read what it compares with', () => {
    const { write, git, check } = repository();
    git('branch', '-m', 'main', 'gone');
    expect(check().status).not.toBe(0);
    git('branch', '-m', 'gone', 'main');
    write('mcp-server/manifest/commands.json', '{');
    expect(check().status).not.toBe(0);
  });
});
