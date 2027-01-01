// The update notices of @foliwake/cli (packages/cli/src/update/): the version comparison, when they are shown at
// all, their texts, how the install method is told, the daily checks and the server's core API version. The
// registry and the servers are fakes (`get`) and the background check runs in this process (`launch`); nothing
// here reaches a network. The transport, the worker process and the exit output: cli-update-notices-process.test.js.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import {
  CHECK_INTERVAL_MS,
  MAX_ANSWER_AGE_MS,
  attemptFile,
  claimCheck,
  latestAnswer,
  recordOutcome,
  slotOf,
} from '../packages/cli/dist/update/check-cache.js';
import { globalPlaces, installMethodOf, methodName, ownPlaces } from '../packages/cli/dist/update/install-method.js';
import { updatePlan } from '../packages/cli/dist/update/update-plan.js';
import { DIST_TAGS_URL, latestOf } from '../packages/cli/dist/update/npm-latest.js';
import { CHECK_TIMEOUT_MS, apiOf, checkArgs, checkOfArgs, runCheck } from '../packages/cli/dist/update/check-run.js';
import {
  CI_VARIABLES,
  UpdateNotices,
  isUpdateCommand,
  noticesAllowed,
  npmNotice,
  serverNotice,
} from '../packages/cli/dist/update/notices.js';
import { forOclif } from '../packages/cli/dist/main.js';
import { compareVersions, isUpdate, parseVersion } from '../packages/cli/dist/update/semver.js';

const GLOBAL_NPM = { kind: 'global', manager: 'npm', folder: '/usr/local/lib/node_modules' };
const NOW = Date.parse('2026-12-19T12:00:00Z');
const SERVER = 'https://foliwake.example';

describe('update notices: versions', () => {
  test('newer by semver, prereleases only for someone on a prerelease', () => {
    assert.equal(isUpdate('0.17.0', '0.16.0'), true);
    assert.equal(isUpdate('0.16.1', '0.16.0'), true);
    assert.equal(isUpdate('1.0.0', '0.99.99'), true);
    assert.equal(isUpdate('0.16.0', '0.16.0'), false);
    assert.equal(isUpdate('0.15.9', '0.16.0'), false);
    assert.equal(isUpdate('0.10.0', '0.9.0'), true, 'numbers, not text');
    assert.equal(isUpdate('0.17.0-beta.1', '0.16.0'), false, 'a prerelease is not offered to a release');
    assert.equal(isUpdate('0.17.0-beta.2', '0.17.0-beta.1'), true);
    assert.equal(isUpdate('0.17.0', '0.17.0-beta.1'), true, 'the release after its prerelease');
    assert.equal(isUpdate('not-a-version', '0.16.0'), false);
    assert.equal(isUpdate('0.17.0', 'unknown'), false);
  });

  test('semver order of prerelease identifiers; build metadata is ignored', () => {
    const order = (a, b) => Math.sign(compareVersions(parseVersion(a), parseVersion(b)));
    assert.equal(order('1.0.0-alpha', '1.0.0-alpha.1'), -1);
    assert.equal(order('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
    assert.equal(order('1.0.0-beta.2', '1.0.0-beta.11'), -1);
    assert.equal(order('1.0.0-rc.1', '1.0.0'), -1);
    assert.equal(order('1.0.0+build.5', '1.0.0'), 0);
  });

  test('the registry answer: its latest dist-tag when it is a version', () => {
    assert.equal(latestOf('{"latest":"0.17.0","next":"0.18.0-rc.1"}'), '0.17.0');
    assert.equal(latestOf('{"latest":"garbage"}'), null);
    assert.equal(latestOf('<html>'), null);
    assert.equal(latestOf(null), null);
  });
});

describe('update notices: when they are shown', () => {
  const terminal = { argv: ['site', 'status'], env: {}, stdoutIsTerminal: true, stderrIsTerminal: true };
  const allowed = (change) => noticesAllowed({ ...terminal, ...change });

  test('in a terminal, without opt-out: shown', () => {
    assert.equal(allowed({}), true);
    assert.equal(allowed({ argv: ['dev', '--', '--json'] }), true, 'after -- the arguments are passed on');
    assert.equal(allowed({ env: { FOLIWAKE_NO_UPDATE_CHECK: '0' } }), true);
  });

  test('--json, no terminal, CI, FOLIWAKE_NO_UPDATE_CHECK=1 or NO_UPDATE_NOTIFIER: not shown', () => {
    assert.equal(allowed({ argv: ['site', 'status', '--json'] }), false);
    assert.equal(allowed({ stdoutIsTerminal: false }), false);
    assert.equal(allowed({ stderrIsTerminal: false }), false);
    assert.equal(allowed({ env: { CI: 'true' } }), false);
    assert.equal(allowed({ env: { FOLIWAKE_NO_UPDATE_CHECK: '1' } }), false);
    assert.equal(allowed({ env: { NO_UPDATE_NOTIFIER: '' } }), false);
  });

  test('CI: set with any value, even empty, or a CI service variable without CI', () => {
    assert.equal(allowed({ env: { CI: '' } }), false);
    assert.equal(allowed({ env: { CI: 'false' } }), false, 'set is set');
    for (const name of ['GITHUB_ACTIONS', 'GITLAB_CI', 'BUILDKITE', 'TF_BUILD', 'JENKINS_URL']) {
      assert.ok(CI_VARIABLES.includes(name));
      assert.equal(allowed({ env: { [name]: 'true' } }), false, name);
    }
  });

  test("JSON output chosen as oclif does: FOLIWAKE_CONTENT_TYPE=json, in any case", () => {
    assert.equal(allowed({ env: { FOLIWAKE_CONTENT_TYPE: 'json' } }), false);
    assert.equal(allowed({ env: { FOLIWAKE_CONTENT_TYPE: 'JSON' } }), false);
    assert.equal(allowed({ env: { FOLIWAKE_CONTENT_TYPE: 'text' } }), true);
  });

  test('`foliwake update` checks for itself, also with its flags before the command word', async () => {
    assert.equal(isUpdateCommand(await forOclif(['update', '--check'])), true);
    assert.equal(isUpdateCommand(await forOclif(['--check', 'update'])), true);
    assert.equal(isUpdateCommand(await forOclif(['--yes', 'update'])), true);
    assert.equal(isUpdateCommand(await forOclif(['site', 'status'])), false);
  });
});

describe('update notices: texts', () => {
  test('npm: the versions and `foliwake update`; npx: the run with @latest', () => {
    assert.equal(
      npmNotice('0.17.0', '0.16.0', GLOBAL_NPM),
      'A new version of @foliwake/cli is available: 0.17.0 (you have 0.16.0). Update: foliwake update',
    );
    assert.equal(
      npmNotice('0.17.0', '0.16.0', { kind: 'one-off', runner: 'npx' }),
      'A new version of @foliwake/cli is available: 0.17.0 (you have 0.16.0). ' +
        'Run the latest: npx @foliwake/cli@latest',
    );
    assert.equal(npmNotice('0.16.0', '0.16.0', GLOBAL_NPM), null);
    assert.equal(npmNotice(null, '0.16.0', GLOBAL_NPM), null);
  });

  test('server: a newer core API asks to update the CLI, an older one the server', () => {
    assert.equal(
      serverNotice(SERVER, 2, 1, '0.16.0'),
      `${SERVER} speaks core API 2, this CLI (@foliwake/cli 0.16.0) API 1: update the CLI (\`foliwake update\`).`,
    );
    assert.equal(
      serverNotice(SERVER, 1, 2, '0.16.0'),
      `${SERVER} speaks core API 1, this CLI (@foliwake/cli 0.16.0) API 2: update the server ` +
        '(`foliwake docker update` for one in Docker on this computer).',
    );
    assert.equal(serverNotice(SERVER, 1, 1, '0.16.0'), null);
    assert.equal(serverNotice(SERVER, null, 1, '0.16.0'), null);
  });

  test('the api of GET /api/version', () => {
    assert.equal(apiOf('{"api":1,"engine":"0.0.0","build":null,"contract":"faa87505afda8a37"}'), 1);
    assert.equal(apiOf('{"engine":"0.0.0"}'), null);
    assert.equal(apiOf('{"api":"1"}'), null);
    assert.equal(apiOf(null), null);
  });
});

describe('update notices: install methods', () => {
  const HOME = '/home/user';
  const globals = [
    { manager: 'npm', root: '/usr/local/lib/node_modules' },
    { manager: 'npm', root: `${HOME}/.nvm/versions/node/v22.23.4/lib/node_modules` },
    { manager: 'pnpm', root: `${HOME}/.local/share/pnpm/global` },
    { manager: 'yarn', root: `${HOME}/.config/yarn/global/node_modules` },
    { manager: 'bun', root: `${HOME}/.bun/install/global/node_modules` },
  ];
  /** Places with these global roots, and these files (path → JSON, or true for a file that only exists). */
  const places = (files = {}, extra = {}) => ({
    globals,
    exists: (file) => Object.hasOwn(files, file),
    readJson: (file) => (typeof files[file] === 'object' ? files[file] : undefined),
    list: () => [],
    realpath: () => null,
    caseInsensitive: false,
    ...extra,
  });
  const method = (dir, files) => methodName(installMethodOf(dir, places(files)));
  const listed = (field) => ({ name: 'site', [field]: { '@foliwake/cli': '^0.16.0' } });

  test("global installs of npm, pnpm, Yarn and Bun: in the managers' own global folders", () => {
    assert.equal(method('/usr/local/lib/node_modules/@foliwake/cli'), 'npm-global');
    assert.equal(method(`${HOME}/.nvm/versions/node/v22.23.4/lib/node_modules/@foliwake/cli`), 'npm-global');
    const pnpmGlobal = `${HOME}/.local/share/pnpm/global/5/node_modules`;
    const pnpmCopy = `${pnpmGlobal}/.pnpm/@foliwake+cli@0.16.0/node_modules/@foliwake/cli`;
    assert.deepEqual(installMethodOf(pnpmCopy, places()), {
      kind: 'global',
      manager: 'pnpm',
      folder: pnpmGlobal,
    });
    const pnpm11 = `${HOME}/.local/share/pnpm/global/v11/0d3f9a/node_modules`;
    assert.deepEqual(installMethodOf(`${pnpm11}/@foliwake/cli`, places()), {
      kind: 'global',
      manager: 'pnpm',
      folder: pnpm11,
    });
    const pnpm11Copy = `${pnpm11}/.pnpm/@foliwake+cli@0.16.0/node_modules/@foliwake/cli`;
    assert.equal(method(pnpm11Copy), 'pnpm-global');
    const links = `${HOME}/.local/share/pnpm/store/v11/links`;
    const virtualStore = `${links}/@foliwake/cli/0.16.0/abc/node_modules/@foliwake/cli`;
    assert.equal(method(virtualStore), 'pnpm-store', "pnpm 11's shared store, no global link found: pnpm advice");
    assert.equal(method(`${HOME}/.config/yarn/global/node_modules/@foliwake/cli`), 'yarn-global');
    assert.equal(method(`${HOME}/.bun/install/global/node_modules/@foliwake/cli`), 'bun-global');
  });

  test('Windows: the npm folder of APPDATA, compared without case', () => {
    const win = { globals: [{ manager: 'npm', root: 'C:\\Users\\user\\AppData\\Roaming\\npm\\node_modules' }] };
    const dir = 'c:\\users\\user\\appdata\\roaming\\npm\\node_modules\\@foliwake\\cli';
    const found = installMethodOf(dir, places({}, { ...win, caseInsensitive: true }));
    const folder = 'C:/Users/user/AppData/Roaming/npm/node_modules';
    assert.deepEqual(found, { kind: 'global', manager: 'npm', folder });
  });

  test('a project folder named lib or npm is no global install (no positive evidence)', () => {
    const files = { '/project/package.json': listed('devDependencies'), '/project/package-lock.json': true };
    assert.equal(method('/project/lib/node_modules/@foliwake/cli', files), 'unknown');
    assert.equal(method('/work/npm/node_modules/@foliwake/cli'), 'unknown');
    const site = { '/work/lib/package.json': listed('dependencies') };
    assert.equal(method('/work/lib/node_modules/@foliwake/cli', site), 'npm-project');
    assert.equal(method('/work/pnpm/global/5/node_modules/@foliwake/cli'), 'unknown', 'not pnpm home');
    assert.equal(method('/usr/local/lib/node_modules/tool/node_modules/@foliwake/cli'), 'unknown', 'nested');
  });

  test("the global places come from the running Node.js and the managers' variables", () => {
    const surroundings = {
      env: { PNPM_HOME: '/opt/pnpm', BUN_INSTALL: '/opt/bun', XDG_CONFIG_HOME: '/cfg' },
      platform: 'linux',
      execPath: '/opt/node/bin/node',
      home: HOME,
    };
    const roots = globalPlaces(surroundings).map(({ manager, root }) => `${manager} ${root}`);
    assert.deepEqual(roots, [
      'npm /opt/node/lib/node_modules',
      'pnpm /opt/pnpm/global',
      `pnpm ${HOME}/.local/share/pnpm/global`,
      'yarn /cfg/yarn/global/node_modules',
      'bun /opt/bun/install/global/node_modules',
    ]);
  });

  test('the global places of Windows, with Windows paths on any system', () => {
    const surroundings = {
      env: { APPDATA: 'C:\\Users\\user\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\user\\AppData\\Local' },
      platform: 'win32',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      home: 'C:\\Users\\user',
    };
    const roots = globalPlaces(surroundings).map(({ manager, root }) => `${manager} ${root}`);
    assert.deepEqual(roots.slice(0, 3), [
      'npm C:\\Program Files\\nodejs\\node_modules',
      'npm C:\\Users\\user\\AppData\\Roaming\\npm\\node_modules',
      'pnpm C:\\Users\\user\\AppData\\Local\\pnpm\\global',
    ]);
  });

  test('one-off runs', () => {
    assert.equal(method('/home/user/.npm/_npx/1a2b3c/node_modules/@foliwake/cli'), 'npx');
    assert.equal(method('/home/user/.cache/pnpm/dlx/abc/node_modules/@foliwake/cli'), 'pnpm-dlx');
    assert.equal(method('/private/tmp/bunx-501-@foliwake/cli@latest/node_modules/@foliwake/cli'), 'bunx');
  });

  test('a project dependency: the manager of the nearest lockfile, the field that lists it', () => {
    const files = { '/work/site/package.json': listed('devDependencies') };
    const project = installMethodOf('/work/site/node_modules/@foliwake/cli', places(files));
    assert.deepEqual(project, { kind: 'project', manager: 'npm', project: '/work/site', field: 'devDependencies' });
    const pnpm = { ...files, '/work/site/pnpm-lock.yaml': true };
    assert.equal(method('/work/site/node_modules/.pnpm/x/node_modules/@foliwake/cli', pnpm), 'pnpm-project');
    const workspace = { '/work/mono/apps/site/package.json': listed('dependencies'), '/work/mono/yarn.lock': true };
    const member = installMethodOf('/work/mono/apps/site/node_modules/@foliwake/cli', places(workspace));
    assert.deepEqual([member.manager, member.field], ['yarn', 'dependencies'], 'the workspace root lockfile');
    const other = places({ '/work/other/package.json': {} });
    const unlisted = installMethodOf('/work/other/node_modules/@foliwake/cli', other);
    assert.equal(unlisted.field, null);
  });

  test("a project's own copy stays the project's, even when a global link of pnpm resolves to it", () => {
    const dir = '/project/node_modules/@foliwake/cli';
    const files = { '/project/package.json': listed('devDependencies'), '/project/pnpm-lock.yaml': true };
    const pnpmGlobal = `${HOME}/.local/share/pnpm/global`;
    const listings = { [pnpmGlobal]: ['v11'], [`${pnpmGlobal}/v11`]: ['0d3f9a'] };
    const linked = places(files, {
      list: (folder) => listings[folder] ?? [],
      realpath: (file) => (file === `${pnpmGlobal}/v11/0d3f9a/node_modules/@foliwake/cli` ? dir : null),
    });
    const found = installMethodOf(dir, linked);
    assert.deepEqual([found.kind, found.manager, found.field], ['project', 'pnpm', 'devDependencies']);
  });

  test('anything else: unknown', () => {
    assert.equal(method('/home/user/src/foliwake-js/packages/cli'), 'unknown');
    assert.equal(method('/work/node_modules/@foliwake/cli-other'), 'unknown');
    assert.equal(method('/work/site/node_modules/@foliwake/cli'), 'unknown', 'no package.json found');
  });
});

describe("update notices: pnpm 11's shared store, through real links", () => {
  let root;
  before(async () => {
    root = realpathSync(await mkdtemp(path.join(os.tmpdir(), 'foliwake-pnpm-store-')));
  });
  after(() => rm(root, { recursive: true, force: true }));

  /** A copy of the package in a store folder, with a package.json, as pnpm 11 writes it. */
  function storeCopy(...parts) {
    const links = path.join(root, 'store', 'v11', 'links');
    const copy = path.join(links, '@foliwake', 'cli', ...parts, 'node_modules', '@foliwake', 'cli');
    mkdirSync(copy, { recursive: true });
    writeFileSync(path.join(copy, 'package.json'), '{"name":"@foliwake/cli","version":"0.16.0"}\n');
    return copy;
  }

  /** A link to a folder; a junction on Windows, which needs no special rights. */
  function link(target, at) {
    mkdirSync(path.dirname(at), { recursive: true });
    symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
  }

  const realPlaces = (pnpmHome) => ({
    ...ownPlaces(),
    globals: [{ manager: 'pnpm', root: path.join(pnpmHome, 'global') }],
  });

  test('a copy that a global link of pnpm resolves to is a pnpm global install', () => {
    const copy = storeCopy('0.16.0', 'aaa');
    const pnpmHome = path.join(root, 'pnpm-home');
    const globalFolder = path.join(pnpmHome, 'global', 'v11', '0d3f9a', 'node_modules');
    link(copy, path.join(globalFolder, '@foliwake', 'cli'));
    // As production gets it: the real path of the package, through the link.
    const dir = realpathSync(path.join(globalFolder, '@foliwake', 'cli'));
    assert.deepEqual(installMethodOf(dir, realPlaces(pnpmHome)), {
      kind: 'global',
      manager: 'pnpm',
      folder: globalFolder.replaceAll('\\', '/'),
    });
  });

  test('a copy in the store that no global link resolves to: pnpm advice, not npm', () => {
    const copy = storeCopy('0.16.0', 'bbb');
    const dir = realpathSync(copy);
    const found = installMethodOf(dir, realPlaces(path.join(root, 'other-home')));
    assert.deepEqual(found, { kind: 'pnpm-store' });
    const plan = updatePlan(found, '0.17.0', 'linux');
    assert.equal(plan.command, null);
    assert.match(plan.advice, /pnpm add --global @foliwake\/cli@0\.17\.0/);
    assert.doesNotMatch(plan.advice, /npm install/);
  });
});

describe('update notices: the daily checks', () => {
  let root;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-update-notices-'));
  });
  after(() => rm(root, { recursive: true, force: true }));

  let round = 0;
  /** A settings folder of its own for each test. */
  const freshEnv = () => {
    round += 1;
    return { FOLIWAKE_CONFIG_DIR: path.join(root, `config-${round}`) };
  };

  /** A fake GET: answers by URL from `answers` (null: no answer) and records each request. */
  function fakeGet(answers) {
    const requests = [];
    const get = async (url, options) => {
      requests.push({ url, options });
      return answers[url] ?? null;
    };
    return { get, requests };
  }

  /**
   * The notices of one command at `now`; its background checks are recorded in `launched` and run, in this
   * process, by `finishChecks()`, as check-worker.js would.
   */
  function command(env, get, { now = NOW, current = '0.16.0', cliApi = 1 } = {}) {
    const launched = [];
    const launch = (check) => launched.push(check);
    const notices = new UpdateNotices({ env, now: () => now, launch, current, method: GLOBAL_NPM, cliApi });
    const finishChecks = () => Promise.all(launched.map((check) => runCheck(check, { get, now: () => now, env })));
    return { notices, launched, finishChecks };
  }

  test('one attempt per day slot: a second claim in it, at an earlier time or in an earlier slot, gets nothing', () => {
    const env = freshEnv();
    const npm = { kind: 'npm' };
    assert.equal(claimCheck(npm, () => NOW + 1, env), slotOf(NOW));
    assert.equal(claimCheck(npm, () => NOW, env), null, 'reversed timestamps in the same slot');
    assert.equal(claimCheck(npm, () => NOW - CHECK_INTERVAL_MS, env), null, 'a clock that went back a day');
    assert.equal(claimCheck(npm, () => NOW + CHECK_INTERVAL_MS, env), slotOf(NOW) + 1, 'the next slot');
  });

  test('a clock set far ahead and then corrected: its day is ignored and removed, earlier answers stay', () => {
    const env = freshEnv();
    const npm = { kind: 'npm' };
    const day = (n) => NOW + n * CHECK_INTERVAL_MS;
    recordOutcome(npm, claimCheck(npm, () => day(0), env), { value: '0.17.0' }, day(0), env);
    recordOutcome(npm, claimCheck(npm, () => day(1), env), { value: '0.17.1' }, day(1), env);
    const wrong = claimCheck(npm, () => day(390), env);
    assert.equal(wrong, slotOf(day(390)));
    recordOutcome(npm, wrong, { value: '9.9.9' }, day(390), env);
    assert.equal(latestAnswer(npm, day(2), env).value, '0.17.1', 'the far future answer is not taken');
    assert.equal(claimCheck(npm, () => day(2), env), slotOf(day(2)), 'checked again once the clock is right');
    assert.equal(existsSync(attemptFile(npm, wrong, env)), false, "the wrong clock's file is removed");
    assert.equal(latestAnswer(npm, day(2), env).value, '0.17.1');
    assert.equal(claimCheck(npm, () => day(1) + 1000, env), null, 'a day already checked stays checked');
  });

  test('a day just ahead of this clock still counts (clocks of one computer differ a little)', () => {
    const env = freshEnv();
    const npm = { kind: 'npm' };
    claimCheck(npm, () => NOW + CHECK_INTERVAL_MS, env);
    assert.equal(claimCheck(npm, () => NOW, env), null);
  });

  test('the time of a claim is read when the claim is made', () => {
    const env = freshEnv();
    let reads = 0;
    const clock = () => (reads += 1, NOW);
    claimCheck({ kind: 'npm' }, clock, env);
    assert.equal(reads, 1);
  });

  test('a late answer of an older attempt does not replace a newer one', () => {
    const env = freshEnv();
    const npm = { kind: 'npm' };
    const older = claimCheck(npm, () => NOW, env);
    const newer = claimCheck(npm, () => NOW + CHECK_INTERVAL_MS, env);
    recordOutcome(npm, newer, { value: '0.18.0' }, NOW + CHECK_INTERVAL_MS, env);
    recordOutcome(npm, older, { value: '0.17.0' }, NOW + CHECK_INTERVAL_MS + 5000, env);
    assert.equal(latestAnswer(npm, NOW + CHECK_INTERVAL_MS, env).value, '0.18.0');
  });

  test('the worker gets its attempt as arguments', () => {
    const server = { check: { kind: 'server', origin: SERVER }, slot: 20441 };
    assert.deepEqual(checkArgs({ check: { kind: 'npm' }, slot: 20441 }), ['npm', '20441']);
    assert.deepEqual(checkOfArgs(checkArgs(server)), server);
    assert.equal(checkOfArgs(['server', '20441']), null);
    assert.equal(checkOfArgs(['npm', 'x']), null);
    assert.equal(checkOfArgs([]), null);
  });

  test('the first command launches the npm check and shows nothing; a later one shows its answer', async () => {
    const env = freshEnv();
    const { get, requests } = fakeGet({ [DIST_TAGS_URL]: '{"latest":"0.17.0"}' });
    const first = command(env, get);
    first.notices.checkNpm();
    assert.deepEqual(first.launched, [{ check: { kind: 'npm' }, slot: slotOf(NOW) }]);
    assert.deepEqual(first.notices.lines(), [], 'the command does not wait for the answer');
    await first.finishChecks();
    assert.equal(requests[0].options.timeoutMs, CHECK_TIMEOUT_MS);
    assert.equal(CHECK_TIMEOUT_MS, 1500);
    assert.deepEqual(latestAnswer({ kind: 'npm' }, NOW, env), { slot: slotOf(NOW), answeredAt: NOW, value: '0.17.0' });
    const later = command(env, get, { now: NOW + 60 * 60 * 1000 });
    later.notices.checkNpm();
    assert.deepEqual(later.launched, [], 'within the day nothing is asked again');
    assert.deepEqual(later.notices.lines(), [
      'A new version of @foliwake/cli is available: 0.17.0 (you have 0.16.0). Update: foliwake update',
    ]);
  });

  test('a launched check is noted at once: the next command does not launch it again', () => {
    const env = freshEnv();
    const { get } = fakeGet({});
    command(env, get).notices.checkNpm();
    const next = command(env, get, { now: NOW + 1000 });
    next.notices.checkNpm();
    assert.deepEqual(next.launched, []);
  });

  test('a failed check is silent and keeps the last answer and its time; shown for a week, not longer', async () => {
    // The answer of the slot before stays the latest answered one.
    const env = freshEnv();
    const answered = command(env, fakeGet({ [DIST_TAGS_URL]: '{"latest":"0.17.0"}' }).get);
    answered.notices.checkNpm();
    await answered.finishChecks();
    const nextDay = NOW + CHECK_INTERVAL_MS + 1;
    const { get, requests } = fakeGet({});
    const failed = command(env, get, { now: nextDay });
    failed.notices.checkNpm();
    await failed.finishChecks();
    assert.equal(requests.length, 1);
    assert.deepEqual(latestAnswer({ kind: 'npm' }, NOW, env), { slot: slotOf(NOW), answeredAt: NOW, value: '0.17.0' });
    assert.equal(failed.notices.lines().length, 1, 'the kept answer is still shown');
    const weekLater = command(env, get, { now: NOW + MAX_ANSWER_AGE_MS });
    assert.deepEqual(weekLater.notices.lines(), [], 'an answer a week old is no longer shown');
  });

  test('a server that answered API 2 once and then stops answering: its warning ends after a week', async () => {
    const env = freshEnv();
    const version = `${SERVER}/api/version`;
    const first = command(env, fakeGet({ [version]: '{"api":2}' }).get);
    first.notices.noteServer(SERVER);
    await first.finishChecks();
    let at = NOW;
    while (at < NOW + MAX_ANSWER_AGE_MS) {
      at += CHECK_INTERVAL_MS;
      const silent = command(env, fakeGet({}).get, { now: at });
      silent.notices.noteServer(SERVER);
      await silent.finishChecks();
    }
    const after = command(env, fakeGet({}).get, { now: at });
    after.notices.noteServer(SERVER);
    assert.deepEqual(after.notices.lines(), []);
  });

  test('no line when the installed version is the latest', async () => {
    const env = freshEnv();
    const { get } = fakeGet({ [DIST_TAGS_URL]: '{"latest":"0.16.0"}' });
    const first = command(env, get);
    first.notices.checkNpm();
    await first.finishChecks();
    assert.deepEqual(command(env, get).notices.lines(), []);
  });

  test('a server is asked GET /api/version once a day; a newer API asks to update the CLI', async () => {
    const env = freshEnv();
    const version = `${SERVER}/api/version`;
    const { get, requests } = fakeGet({ [version]: '{"api":2,"engine":"0.0.0","build":null,"contract":"x"}' });
    const first = command(env, get);
    first.notices.noteServer(SERVER);
    first.notices.noteServer(SERVER);
    assert.deepEqual(first.launched, [{ check: { kind: 'server', origin: SERVER }, slot: slotOf(NOW) }]);
    await first.finishChecks();
    assert.deepEqual(
      requests.map((request) => request.url),
      [version],
    );
    const later = command(env, get, { now: NOW + 1000 });
    later.notices.noteServer(SERVER);
    assert.deepEqual(later.launched, [], 'kept for the day');
    assert.equal(later.notices.lines().length, 1);
    assert.match(later.notices.lines()[0], /speaks core API 2, .* API 1: update the CLI/);
  });

  test('a server with the same API, or none, gives no line; a server not called this time neither', async () => {
    const env = freshEnv();
    const same = 'https://same.example';
    const quiet = 'https://quiet.example';
    const old = 'https://old.example';
    const { get } = fakeGet({ [`${same}/api/version`]: '{"api":1}', [`${old}/api/version`]: '{"api":0}' });
    const first = command(env, get);
    for (const origin of [same, quiet, old]) first.notices.noteServer(origin);
    await first.finishChecks();
    const slot = slotOf(NOW);
    const kept = (origin) => JSON.parse(readFileSync(attemptFile({ kind: 'server', origin }, slot, env), 'utf8'));
    assert.deepEqual(kept(same), { origin: same, slot, answeredAt: NOW, value: 1 });
    assert.deepEqual(kept(quiet), { origin: quiet, slot, claimedAt: NOW }, 'claimed, never answered');
    const later = command(env, get);
    later.notices.noteServer(same);
    later.notices.noteServer(quiet);
    assert.deepEqual(later.notices.lines(), []);
    later.notices.noteServer(old);
    assert.match(later.notices.lines()[0], /old\.example speaks core API 0, .*: update the server/);
  });

  test('a server that answers without an api clears an earlier one', async () => {
    const env = freshEnv();
    const version = `${SERVER}/api/version`;
    const first = command(env, fakeGet({ [version]: '{"api":2}' }).get);
    first.notices.noteServer(SERVER);
    await first.finishChecks();
    const nextDay = NOW + CHECK_INTERVAL_MS;
    const second = command(env, fakeGet({ [version]: '{"engine":"0.0.0"}' }).get, { now: nextDay });
    second.notices.noteServer(SERVER);
    await second.finishChecks();
    assert.equal(latestAnswer({ kind: 'server', origin: SERVER }, NOW + CHECK_INTERVAL_MS, env).value, null);
  });
});
