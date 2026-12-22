// The update notices of @foliwake/cli (packages/cli/src/update/): the version comparison, when they are shown at
// all, their texts, the daily cache and the server's core API version. The registry and the servers are fakes
// (`get`) and the background check runs in this process (`launch`); nothing here reaches a network.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { CHECK_INTERVAL_MS, isFresh, readCheckCache } from '../packages/cli/dist/update/check-cache.js';
import { installMethodOf, methodName } from '../packages/cli/dist/update/install-method.js';
import { DIST_TAGS_URL, latestOf } from '../packages/cli/dist/update/npm-latest.js';
import { CHECK_TIMEOUT_MS, apiOf, checkArgs, checkOfArgs, runCheck } from '../packages/cli/dist/update/check-run.js';
import { UpdateNotices, noticesAllowed, npmNotice, serverNotice } from '../packages/cli/dist/update/notices.js';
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
  const none = () => false;
  const method = (dir, exists = none) => methodName(installMethodOf(dir, exists));

  test('global installs of npm, pnpm, Yarn and Bun', () => {
    assert.equal(method('/usr/local/lib/node_modules/@foliwake/cli'), 'npm-global');
    assert.equal(method('/Users/a/.nvm/versions/node/v22.23.4/lib/node_modules/@foliwake/cli'), 'npm-global');
    assert.equal(method('C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@foliwake\\cli'), 'npm-global');
    const pnpm = '/Users/a/Library/pnpm/global/5/.pnpm/@foliwake+cli@0.16.0/node_modules/@foliwake/cli';
    assert.equal(method(pnpm), 'pnpm-global');
    assert.equal(method('/home/a/.config/yarn/global/node_modules/@foliwake/cli'), 'yarn-global');
    assert.equal(method('/home/a/.bun/install/global/node_modules/@foliwake/cli'), 'bun-global');
  });

  test('one-off runs', () => {
    assert.equal(method('/Users/a/.npm/_npx/1a2b3c/node_modules/@foliwake/cli'), 'npx');
    assert.equal(method('/Users/a/Library/Caches/pnpm/dlx/abc/node_modules/@foliwake/cli'), 'pnpm-dlx');
    assert.equal(method('/private/tmp/bunx-501-@foliwake/cli@latest/node_modules/@foliwake/cli'), 'bunx');
  });

  test('a project dependency, with the manager of its lockfile', () => {
    const project = installMethodOf('/work/site/node_modules/@foliwake/cli', none);
    assert.deepEqual(project, { kind: 'project', manager: 'npm', project: '/work/site' });
    const pnpmLock = (file) => file === path.join('/work/site', 'pnpm-lock.yaml');
    assert.equal(method('/work/site/node_modules/.pnpm/x/node_modules/@foliwake/cli', pnpmLock), 'pnpm-project');
    assert.equal(method('/work/lib/node_modules/a/node_modules/@foliwake/cli'), 'npm-project', 'nested: a project');
  });

  test('anything else: unknown', () => {
    assert.equal(method('/Users/a/sandbox/foliwake-js/packages/cli'), 'unknown');
    assert.equal(method('/work/node_modules/@foliwake/cli-other'), 'unknown');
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

  test('a cache older than a day is checked; a fresh one is not', () => {
    assert.equal(isFresh(undefined, NOW), false);
    assert.equal(isFresh(NOW - CHECK_INTERVAL_MS + 1, NOW), true);
    assert.equal(isFresh(NOW - CHECK_INTERVAL_MS, NOW), false);
    assert.equal(isFresh(NOW + 60_000, NOW), false, 'a check from the future is not trusted');
  });

  test('the worker gets its check as arguments', () => {
    assert.deepEqual(checkArgs({ kind: 'npm' }), ['npm']);
    assert.deepEqual(checkOfArgs(checkArgs({ kind: 'server', origin: SERVER })), { kind: 'server', origin: SERVER });
    assert.equal(checkOfArgs(['server']), null);
    assert.equal(checkOfArgs([]), null);
  });

  test('the first command launches the npm check and shows nothing; a later one shows its answer', async () => {
    const env = freshEnv();
    const { get, requests } = fakeGet({ [DIST_TAGS_URL]: '{"latest":"0.17.0"}' });
    const first = command(env, get);
    first.notices.checkNpm();
    assert.deepEqual(first.launched, [{ kind: 'npm' }]);
    assert.deepEqual(first.notices.lines(), [], 'the command does not wait for the answer');
    await first.finishChecks();
    assert.equal(requests[0].options.timeoutMs, CHECK_TIMEOUT_MS);
    assert.equal(CHECK_TIMEOUT_MS, 1500);
    assert.deepEqual(readCheckCache(env).npm, { checkedAt: NOW, latest: '0.17.0' });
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

  test('a failed check is silent, keeps the last answer and waits a day', async () => {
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
    assert.deepEqual(readCheckCache(env).npm, { checkedAt: nextDay, latest: '0.17.0' });
    assert.equal(failed.notices.lines().length, 1, 'the kept answer is still shown');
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
    assert.deepEqual(first.launched, [{ kind: 'server', origin: SERVER }]);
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
    const cache = JSON.parse(await readFile(path.join(env.FOLIWAKE_CONFIG_DIR, 'update-check.json'), 'utf8'));
    assert.deepEqual(cache.servers[same], { checkedAt: NOW, api: 1 });
    assert.deepEqual(cache.servers[quiet], { checkedAt: NOW, api: null });
    const later = command(env, get);
    later.notices.noteServer(same);
    later.notices.noteServer(quiet);
    assert.deepEqual(later.notices.lines(), []);
    later.notices.noteServer(old);
    assert.match(later.notices.lines()[0], /old\.example speaks core API 0, .*: update the server/);
  });
});
