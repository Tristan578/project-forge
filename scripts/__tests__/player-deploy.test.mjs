// How the published-game player reaches production: its upload, the check of its host, and
// the deployment of a site that uses it. No network: every outside program is a stand-in.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { SCRIPT_WORKER_POLICY, playerPolicy } from '../../infra/player-host/worker.js';
import { CHECK_LABEL, STOP, checkPlayerHost, committedSettings, pulledSiteEngine } from '../check-player-host.mjs';
import { PLAYER_PATHS, isPlayerPath } from '../player-changes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHA = '0123456789012345678901234567890123456789';
const BASE = 'https://player.test';
const work = mkdtempSync(path.join(tmpdir(), 'player-deploy-'));
after(() => rmSync(work, { recursive: true, force: true }));
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const posix = (file) => file.replaceAll('\\', '/');

/** A program that writes down its arguments, one on each line. */
function standIn(name, rest = '') {
  const file = path.join(work, name);
  writeFileSync(file, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> "${posix(work)}/${name}.log"\n${rest}\n`);
  chmodSync(file, 0o755);
  return { file: posix(file), calls: () => { try { return readFileSync(`${file}.log`, 'utf8').trim().split('\n'); } catch { return []; } } };
}

// ---- The upload

const aws = standIn('aws', '[ -f "$3" ] || exit 1');
const dist = path.join(work, 'dist');
mkdirSync(path.join(dist, SHA), { recursive: true });
const FILES = ['index.html', 'player.css', 'player.js', 'script-worker.js'];
for (const file of FILES) writeFileSync(path.join(dist, SHA, file), file);
const upload = (env = {}) => spawnSync('bash', [posix(path.join(ROOT, 'scripts/upload-player-to-r2.sh'))], {
  encoding: 'utf8',
  env: {
    ...process.env, AWS_CLI: aws.file, PLAYER_DIST: posix(dist), PLAYER_BUILD: SHA,
    R2_ACCOUNT_ID: 'a', AWS_ACCESS_KEY_ID: 'b', AWS_SECRET_ACCESS_KEY: 'c', ...env,
  },
});

let failures = 0;
const failingAws = () => standIn(`aws-failing-${failures += 1}`, 'exit 1');

test('uploads the four files under the commit', () => {
  const { status, stderr } = upload();
  assert.equal(status, 0, stderr);
  assert.deepEqual(aws.calls().filter((line) => line.startsWith('s3://')).sort(), FILES.map((file) => `s3://spawnforge-player/${SHA}/${file}`));
});

test('a failed upload stops, and says which key to look at', () => {
  const failing = failingAws();
  const { status, stderr } = upload({ AWS_CLI: failing.file });
  assert.equal(status, 1);
  assert.match(stderr, /script-worker\.js could not be uploaded to spawnforge-player\..*PLAYER_R2_ACCESS_KEY_ID/);
  assert.equal(failing.calls().filter((line) => line.startsWith('s3://')).length, 1);
});

test('a missing key says which secrets, and how to deploy meanwhile', () => {
  const { status, stderr } = upload({ AWS_ACCESS_KEY_ID: '' });
  assert.equal(status, 1);
  assert.match(stderr, /PLAYER_R2_ACCESS_KEY_ID and PLAYER_R2_SECRET_ACCESS_KEY are not both set/);
  assert.ok(stderr.includes(STOP));
  assert.ok(upload({ AWS_CLI: failingAws().file }).stderr.includes(STOP));
});

test('a build that is not a commit is not uploaded', () => {
  const { status, stderr } = upload({ PLAYER_BUILD: 'latest' });
  assert.equal(status, 1);
  assert.match(stderr, /full commit id/);
});

// ---- The check of the host

const settings = { PLAYER_DOMAIN: 'player.test', SITE_ORIGINS: 'https://www.spawnforge.ai https://spawnforge.ai', ENGINE_ORIGIN: 'https://engine.test' };
const GAME = `https://${CHECK_LABEL}.player.test`;

/** Check a host that is right but for `answers`: headers for an address, or a status. */
function check(answers = {}, given = settings, siteEngine = 'https://engine.test') {
  const asked = [];
  const served = {
    [`${GAME}/${SHA}/index.html`]: { 'content-security-policy': playerPolicy(settings) },
    [`${GAME}/${SHA}/script-worker.js`]: { 'content-security-policy': SCRIPT_WORKER_POLICY },
    [`https://engine.test/${SHA}/engine-pkg-webgl2/forge_engine.js`]: { 'access-control-allow-origin': '*' },
    ...answers,
  };
  const fetch = async (url, { headers }) => {
    asked.push([url, headers]);
    const answer = served[url] ?? 404;
    return typeof answer === 'number' ? new Response(null, { status: answer }) : new Response('', { headers: answer });
  };
  return { asked, done: checkPlayerHost({ origin: BASE, build: SHA, settings: given, siteEngine, fetch, attempts: 2, pauseMs: 0 }) };
}
const engineFile = `https://engine.test/${SHA}/engine-pkg-webgl2/forge_engine.js`;

test('passes a host that serves the build with the policies of this commit', async () => {
  const { asked, done } = check();
  await done;
  assert.deepEqual(asked.at(-1), [engineFile, { Origin: GAME }]);
  await check({ [engineFile]: { 'access-control-allow-origin': GAME } }).done;
});

for (const [name, answers, message] of [
  ['a host that does not serve the build', { [`${GAME}/${SHA}/index.html`]: 404 }, /index\.html is not served: it answered 404\./],
  ['a page without a policy', { [`${GAME}/${SHA}/index.html`]: {} }, /The player has another policy/],
  ['a page that others may frame', {
    [`${GAME}/${SHA}/index.html`]: { 'content-security-policy': playerPolicy({ ...settings, SITE_ORIGINS: `${settings.SITE_ORIGINS} https://other.test` }) },
  }, /The player has another policy/],
  ['a script worker with one directive more', {
    [`${GAME}/${SHA}/script-worker.js`]: { 'content-security-policy': `${SCRIPT_WORKER_POLICY}; img-src *` },
  }, /The script worker has another policy/],
  ['an engine that allows only our own pages', { [engineFile]: { 'access-control-allow-origin': 'https://spawnforge.ai' } }, /no game would start\. Do step 1/],
  ['an engine that is not there', { [engineFile]: 404 }, /forge_engine\.js is not served/],
]) {
  test(`refuses ${name}, and says how to deploy meanwhile`, async () => {
    await assert.rejects(check(answers).done, (error) => {
      assert.match(error.message, message);
      assert.match(error.message, /delete that variable/);
      return true;
    });
  });
}

test('refuses a domain that the site refuses, before it asks anyone', async () => {
  for (const origin of ['https://play.spawnforge.ai', 'https://spawnforge.ai', 'https://player.test/', 'http://player.test', 'https://*.test']) {
    const asked = [];
    const fetch = async (url) => { asked.push(url); return new Response(''); };
    await assert.rejects(checkPlayerHost({ origin, build: SHA, settings, siteEngine: 'https://engine.test', fetch }), /PLAYER_ORIGIN cannot be used: /, origin);
    assert.deepEqual(asked, []);
  }
  await assert.rejects(check({}, { ...settings, PLAYER_DOMAIN: '' }).done, /PLAYER_DOMAIN in infra\/player-host\/wrangler\.toml is ""/);
});

test('refuses settings that leave out the site or the engine', async () => {
  await assert.rejects(check({}, { ...settings, SITE_ORIGINS: 'https://spawnforge.ai' }).done, /does not have https:\/\/www\.spawnforge\.ai/);
  await assert.rejects(check({}, { ...settings, ENGINE_ORIGIN: '' }).done, /ENGINE_ORIGIN .* is empty/);
});

test('refuses a site that would send the player to no engine, or to another one', async () => {
  // The page gives the player this address, and the player's policy allows only ENGINE_ORIGIN.
  for (const siteEngine of ['', 'https://other.test', 'http://engine.test', 'https://engine.test.evil.test', 'engine.test']) {
    const { asked, done } = check({}, settings, siteEngine);
    await assert.rejects(done, (error) => {
      assert.match(error.message, /NEXT_PUBLIC_ENGINE_CDN_URL of the Vercel project/);
      assert.ok(error.message.includes(siteEngine ? `"${siteEngine}"` : 'empty, missing or marked Sensitive'));
      assert.match(error.message, /may load the engine only from https:\/\/engine\.test \(ENGINE_ORIGIN in .*delete that variable/);
      return true;
    });
    assert.deepEqual(asked, []);
  }
});

test('asks for the engine where the site will', async () => {
  await check({}, settings, 'https://engine.test/').done;
  const inFolder = check({ [`https://engine.test/v/${SHA}/engine-pkg-webgl2/forge_engine.js`]: { 'access-control-allow-origin': '*' }, [engineFile]: 404 }, settings, 'https://engine.test/v/');
  await inFolder.done;
  assert.equal(inFolder.asked.at(-1)[0], `https://engine.test/v/${SHA}/engine-pkg-webgl2/forge_engine.js`);
  // The same address as in the page.
  assert.match(read('web/src/lib/engine/loadPlayEngine.ts'), /NEXT_PUBLIC_ENGINE_CDN_URL \?\? ''\)\.replace\(\/\\\/\+\$\/, ''\)/);
});

test('reads only the address of the engine from what Vercel gave the deployment', () => {
  assert.ok(at('Pull Vercel environment (production)') < CHECK);
  assert.equal(pulledSiteEngine('# Vercel\nSECRET="a"\nNEXT_PUBLIC_ENGINE_CDN_URL="https://engine.test"\n'), 'https://engine.test');
  assert.equal(pulledSiteEngine('SECRET="a"\n'), '');
  assert.equal(pulledSiteEngine('NEXT_PUBLIC_ENGINE_CDN_URL=""\n'), '');
});

test('reads the settings that are committed', () => {
  assert.deepEqual(Object.keys(committedSettings('PLAYER_DOMAIN = "a.test"\nSITE_ORIGINS = ""\n')), ['PLAYER_DOMAIN', 'SITE_ORIGINS']);
  const { PLAYER_DOMAIN, ...others } = committedSettings();
  assert.equal(typeof PLAYER_DOMAIN, 'string');
  assert.deepEqual(others, { SITE_ORIGINS: 'https://www.spawnforge.ai https://spawnforge.ai', ENGINE_ORIGIN: 'https://engine.spawnforge.ai' });
});

// ---- cd.yml

const { steps } = YAML.parse(read('.github/workflows/cd.yml')).jobs['deploy-production'];
const at = (wanted) => {
  const index = steps.findIndex(({ name }) => name === wanted);
  assert.ok(index >= 0, `cd.yml has no step "${wanted}"`);
  return index;
};
const BUILD = at('Build the published-game player');
const UPLOAD = at('Upload the published-game player');
const CHECK = at('Check the host of the published-game player');
const DEPLOY = at('Deploy to production (remote build)');

test('builds, uploads and checks the player before anything in production changes', () => {
  const firstChange = at('Create pre-migration Neon snapshot branch');
  assert.ok(at('Install dependencies for migrations') < BUILD && BUILD < UPLOAD && UPLOAD < CHECK && CHECK < firstChange && firstChange < DEPLOY);
  for (const index of [BUILD, UPLOAD, CHECK]) {
    assert.equal(steps[index].if, "vars.PLAYER_ORIGIN != ''");
    assert.equal(steps[index]['continue-on-error'], undefined);
  }
});

test('gives secrets only to the upload, and only the key of the player\'s bucket', () => {
  for (const index of [BUILD, CHECK]) assert.doesNotMatch(JSON.stringify(steps[index]), /secrets\./);
  const { env } = steps[UPLOAD];
  assert.equal(env.AWS_ACCESS_KEY_ID, '${{ secrets.PLAYER_R2_ACCESS_KEY_ID }}');
  assert.equal(env.AWS_SECRET_ACCESS_KEY, '${{ secrets.PLAYER_R2_SECRET_ACCESS_KEY }}');
});

/** Run the deploy step as the workflow has it, and return what `vercel` got. */
function deploy(env) {
  const vercel = standIn(`vercel-${env.PLAYER_BUILD ? 'on' : 'off'}`, 'echo https://deployment.test');
  const script = steps[DEPLOY].run.replaceAll('vercel deploy', `"${vercel.file}" deploy`);
  const output = path.join(work, 'output');
  writeFileSync(output, '');
  execFileSync('bash', ['-eo', 'pipefail', '-c', script], {
    env: { ...process.env, VERCEL_TOKEN: 'token', ENGINE_VERSION: SHA, GITHUB_OUTPUT: posix(output), PLAYER_ORIGIN: '', PLAYER_BUILD: '', ...env },
  });
  assert.equal(readFileSync(output, 'utf8'), 'url=https://deployment.test\n');
  return vercel.calls();
}
const ALWAYS = ['deploy', '--prod', '--token=token', '--build-env', `NEXT_PUBLIC_ENGINE_VERSION=${SHA}`];

test('deploys as before without a player', () => {
  assert.equal(steps[DEPLOY].env.PLAYER_BUILD, '${{ steps.player.outputs.build }}');
  assert.equal(steps[CHECK].id, 'player');
  assert.deepEqual(deploy({ PLAYER_ORIGIN: BASE }), ALWAYS);
});

test('gives the deployment the player, for the build and for each request', () => {
  assert.deepEqual(deploy({ PLAYER_ORIGIN: BASE, PLAYER_BUILD: SHA }), [
    ...ALWAYS, '--build-env', `NEXT_PUBLIC_PLAYER_BUILD=${SHA}`, '--build-env', `PLAYER_ORIGIN=${BASE}`, '--env', `PLAYER_ORIGIN=${BASE}`,
  ]);
});

test('checks the policy of /play after the deployment', () => {
  const smoke = steps[at('Run production smoke tests')];
  assert.equal(smoke.env.SMOKE_PLAYER_ORIGIN, "${{ steps.player.outputs.build != '' && vars.PLAYER_ORIGIN || '' }}");
  assert.match(read('web/e2e/tests/production-smoke.spec.ts'), /SMOKE_PLAYER_ORIGIN/);
});

// ---- player-host-test.yml

test('the list of changes knows every file of the player', async () => {
  const { buildPlayer } = createRequire(import.meta.url)(path.join(ROOT, 'web/scripts/build-player.cjs'));
  const { inputs, workerInputs } = await buildPlayer('test', path.join(work, 'built'));
  assert.ok(inputs.length > 5 && workerInputs.length > 5);
  // Packages change with package-lock.json, which is in the list.
  const ours = [...inputs, ...workerInputs].filter((input) => !input.includes('node_modules/'));
  assert.deepEqual(ours.map((input) => `web/${input}`).filter((input) => !isPlayerPath(input)), []);
  for (const file of ['web/src/components/play/GamePlayer.tsx', 'web/src/app/play/[userId]/[slug]/page.tsx', 'web/src/proxy.ts']) {
    assert.ok(isPlayerPath(file), file);
  }
  assert.equal(isPlayerPath('docs/README.md'), false);
  assert.equal(isPlayerPath('web/src/proxy.ts.bak'), false);
  // A path that is gone covers nothing.
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
  for (const known of PLAYER_PATHS) assert.ok(tracked.some((file) => file === known || (known.endsWith('/') && file.startsWith(known))), known);
});

test('the list of changes knows every file that the browser tests are made of', async () => {
  const require = createRequire(path.join(ROOT, 'web/package.json'));
  const { metafile } = await require('esbuild').build({
    absWorkingDir: path.join(ROOT, 'web'), outdir: 'unused', bundle: true, write: false, metafile: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent',
    // The spec bundles the second one itself, so it does not import it.
    entryPoints: ['e2e/player/player-origin.spec.ts', 'e2e/player/exported-game.spec.ts', 'src/components/play/PlayerFrame.tsx', 'playwright.player.config.ts'],
  });
  const files = Object.keys(metafile.inputs).map((input) => `web/${input}`);
  assert.ok(files.includes('web/src/lib/security/csp.ts'));
  assert.deepEqual(files.filter((file) => !isPlayerPath(file)), []);
});

// Here, and not beside the other pins of the workflow (check-ci-success.test.sh): that suite
// does not run for a pull request that changes only the config.
test('the browser tests run in three engines, all of them, once', async () => {
  const { default: config } = await import('../../web/playwright.player.config.ts');
  const { devices } = createRequire(path.join(ROOT, 'web/package.json'))('@playwright/test');
  // An option that is not named here could leave tests out, as testIgnore and grep do.
  const allowed = ['testDir', 'forbidOnly', 'retries', 'workers', 'timeout', 'reporter', 'use', 'projects'];
  const own = (value) => Object.keys(value).filter((key) => !key.startsWith('@') && value[key] !== undefined);
  assert.deepEqual(own(config).filter((key) => !allowed.includes(key)), []);
  assert.equal(config.testDir, './e2e/player');
  assert.equal(config.retries, 0, 'an isolation check that passes only on a second attempt is a failure');
  assert.deepEqual(Object.keys(config.use), ['trace']);
  assert.deepEqual(config.projects, [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ]);
  assert.deepEqual(config.projects.map(({ use }) => use.defaultBrowserType), ['chromium', 'firefox', 'webkit']);
  // The tests cannot leave themselves out, or ask for a second attempt, either.
  assert.doesNotMatch(read('web/e2e/player/player-origin.spec.ts'), /\.(only|skip|fixme|fail|configure)\(/);
});

test('a list of changes that is empty is not "nothing changed"', () => {
  const run = (input) => execFileSync(process.execPath, [path.join(ROOT, 'scripts/player-changes.mjs')], { input, encoding: 'utf8' }).trim();
  assert.equal(run('docs/a.md\nweb/src/player/main.ts\n'), 'true');
  assert.equal(run('docs/a.md\n'), 'false');
  assert.equal(run(''), 'true');
});

test('the check of the host prints nothing but its own answer', () => {
  const [command, ...args] = steps[CHECK].run.trim().split(' ');
  assert.equal(command, 'node');
  const { stderr } = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PLAYER_ORIGIN: '', PLAYER_BUILD: '' } });
  assert.match(stderr, /^::error::check-player-host: [^\n]*\n$/);
});
