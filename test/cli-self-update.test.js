// `foliwake update` (packages/cli/src/update/self-update.ts, update-plan.ts and package-manager.ts) with a fake
// registry, terminal and npm: it installs only a global install of npm on a POSIX system, with npm found as an
// absolute executable that names the same global folder, run in a folder of that install and never with sudo. It
// asks first (or needs --yes) and counts as updated only when the latest version is read back. pnpm, Yarn and Bun
// global installs, Windows, a project dependency, a one-off run and an unknown layout get advice. Nothing is
// installed: the npm that runs is a fake script.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  findNpm,
  isExecutableFile,
  npmFolderFor,
  npmGlobalRoot,
  runNpm,
} from '../packages/cli/dist/update/package-manager.js';
import { SelfUpdateRefused, noUpdateLine, selfUpdate } from '../packages/cli/dist/update/self-update.js';
import { updatePlan } from '../packages/cli/dist/update/update-plan.js';

const NPM_GLOBAL = { kind: 'global', manager: 'npm', folder: '/usr/local/lib/node_modules' };
const NPM = '/usr/local/bin/npm';
/** Where npm runs for NPM_GLOBAL: in its install, not in the folder of the command. */
const NPM_CWD = '/usr/local/lib';

/** Fake surroundings; `calls` records the questions and the commands run. */
function fakeDeps(overrides = {}) {
  const calls = [];
  const lines = [];
  const deps = {
    current: '0.16.0',
    method: NPM_GLOBAL,
    platform: 'linux',
    latest: async () => '0.17.0',
    writable: () => true,
    findNpm: () => (calls.push(['find']), NPM),
    ownsFolder: async (executable, folder, cwd) => (calls.push(['owns', executable, folder, cwd]), true),
    confirm: async (question) => (calls.push(['asked', question]), true),
    exec: async (executable, args, cwd) => (calls.push(['exec', executable, args, cwd]), 0),
    installedVersion: (folder) => (calls.push(['read', folder]), '0.17.0'),
    log: (line) => lines.push(line),
    ...overrides,
  };
  return { deps, calls, lines };
}

const request = (overrides = {}) => ({ check: false, yes: false, json: false, ...overrides });

describe('foliwake update: the plan of each install method', () => {
  test("global installs: each manager's command with the exact version; only npm's runs, not on Windows", () => {
    const plans = ['npm', 'pnpm', 'yarn', 'bun'].map((manager) =>
      updatePlan({ kind: 'global', manager, folder: '/g' }, '0.17.0', 'linux'),
    );
    assert.deepEqual(
      plans.map(({ command }) => command),
      [
        ['npm', 'install', '--global', '@foliwake/cli@0.17.0'],
        ['pnpm', 'add', '--global', '@foliwake/cli@0.17.0'],
        ['yarn', 'global', 'add', '@foliwake/cli@0.17.0'],
        ['bun', 'add', '--global', '@foliwake/cli@0.17.0'],
      ],
    );
    assert.deepEqual(
      plans.map(({ runs }) => runs),
      [true, false, false, false],
    );
    assert.ok(plans.every(({ command }) => !command.includes('sudo')));
    assert.match(plans[2].advice, /global install of yarn\. .* update it with: /);
    assert.ok(plans[2].advice.endsWith('`yarn global add @foliwake/cli@0.17.0`'));
    const npmOn = (platform) => updatePlan({ kind: 'global', manager: 'npm', folder: '/g' }, '0.17.0', platform);
    assert.deepEqual(
      ['darwin', 'linux', 'win32', 'freebsd', 'aix', 'android'].map((platform) => npmOn(platform).runs),
      [true, true, false, false, false, false],
      'an allow-list: macOS and Linux only',
    );
    assert.match(npmOn('win32').advice, /runs a package manager only on macOS and Linux, not on win32/);
    assert.match(npmOn('freebsd').advice, /only on macOS and Linux, not on freebsd; update it with: `npm install/);
  });

  test('a project dependency, a one-off run and an unknown layout are not run', () => {
    const project = updatePlan(
      { kind: 'project', manager: 'pnpm', project: '/work/site', field: 'devDependencies' },
      '0.17.0',
      'linux',
    );
    assert.deepEqual(project.command, ['pnpm', 'add', '--save-dev', '@foliwake/cli@0.17.0']);
    assert.equal(project.runs, false);
    assert.match(project.advice, /dependency of the project in \/work\/site/);
    const npx = updatePlan({ kind: 'one-off', runner: 'npx' }, '0.17.0', 'linux');
    assert.equal(npx.command, null);
    assert.match(npx.advice, /`npx @foliwake\/cli@latest …` runs the latest/);
    const unknown = updatePlan({ kind: 'unknown' }, '0.17.0', 'linux');
    assert.equal(unknown.runs, false);
    assert.match(unknown.advice, /npm install --global @foliwake\/cli@0\.17\.0/);
  });
});

describe('foliwake update: the decision', () => {
  test('a terminal yes: runs the command and reports the new version', async () => {
    const { deps, calls, lines } = fakeDeps();
    const result = await selfUpdate(request(), deps);
    const command = 'npm install --global @foliwake/cli@0.17.0';
    assert.deepEqual(result, {
      current: '0.16.0',
      latest: '0.17.0',
      method: 'npm-global',
      command,
      updated: true,
      installed: '0.17.0',
      exitCode: 0,
    });
    assert.deepEqual(calls, [
      ['find'],
      ['owns', NPM, '/usr/local/lib/node_modules', NPM_CWD],
      ['asked', `Run \`${command}\`?`],
      ['exec', NPM, ['install', '--global', '@foliwake/cli@0.17.0'], NPM_CWD],
      ['read', '/usr/local/lib/node_modules'],
    ]);
    assert.equal(lines.at(-1), 'Updated @foliwake/cli to 0.17.0 in /usr/local/lib/node_modules.');
  });

  test('already the latest: says so, runs nothing', async () => {
    const { deps, calls, lines } = fakeDeps({ latest: async () => '0.16.0' });
    const result = await selfUpdate(request(), deps);
    assert.equal(result.updated, false);
    assert.equal(result.command, null);
    assert.deepEqual(calls, []);
    assert.deepEqual(lines, ['@foliwake/cli 0.16.0 is the latest version.']);
  });

  test('a prerelease on npm is not offered to a release', async () => {
    const { deps, calls } = fakeDeps({ latest: async () => '0.17.0-beta.1' });
    const result = await selfUpdate(request(), deps);
    assert.equal(result.updated, false);
    assert.deepEqual(calls, []);
  });

  test('--check: reports the versions and the command, runs nothing', async () => {
    const { deps, calls, lines } = fakeDeps();
    const result = await selfUpdate(request({ check: true }), deps);
    assert.equal(result.command, 'npm install --global @foliwake/cli@0.17.0');
    assert.equal(result.updated, false);
    assert.deepEqual(calls, []);
    assert.match(lines.at(-1), /would run: npm install --global @foliwake\/cli@0\.17\.0/);
  });

  test('no terminal, or --json, without --yes: refused with exit 2 before anything runs', async () => {
    const { deps, calls } = fakeDeps({ confirm: null });
    const refused = await selfUpdate(request(), deps).catch((error) => error);
    assert.ok(refused instanceof SelfUpdateRefused);
    assert.equal(refused.exitCode, 2);
    assert.match(refused.message, /pass --yes/);
    const json = fakeDeps();
    await assert.rejects(() => selfUpdate(request({ json: true }), json.deps), SelfUpdateRefused);
    assert.deepEqual([...calls, ...json.calls], []);
  });

  test('--yes: runs without asking', async () => {
    const { deps, calls } = fakeDeps({ confirm: null });
    const result = await selfUpdate(request({ yes: true, json: true }), deps);
    assert.equal(result.updated, true);
    assert.deepEqual(
      calls.map(([kind]) => kind),
      ['find', 'owns', 'exec', 'read'],
    );
  });

  test('a no in the terminal: nothing runs, exit 1', async () => {
    const { deps, calls } = fakeDeps({ confirm: async () => false });
    const result = await selfUpdate(request(), deps);
    assert.equal(result.exitCode, 1);
    assert.equal(result.updated, false);
    assert.deepEqual(
      calls.map(([kind]) => kind),
      ['find', 'owns'],
    );
  });

  test("npm's global folder not writable: the command is printed, not run (no sudo)", async () => {
    const { deps, calls, lines } = fakeDeps({ writable: () => false });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(calls, []);
    assert.match(lines.at(-1), /\/usr\/local\/lib\/node_modules is not writable by you/);
    assert.match(lines.at(-1), /never uses sudo/);
  });

  test('a failed install keeps its exit code and says what the folder has now, without promising it', async () => {
    const { deps, lines } = fakeDeps({ exec: async () => 243, installedVersion: () => '0.16.0' });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.exitCode, 243);
    assert.equal(result.updated, false);
    assert.equal(result.installed, '0.16.0');
    assert.match(lines.at(-1), /failed \(exit 243\)\. \/usr\/local\/lib\/node_modules has @foliwake\/cli 0\.16\.0\./);
    assert.doesNotMatch(lines.at(-1), /stays installed/);
  });

  test('a project dependency: advice and its command, nothing runs, exit 0', async () => {
    const method = { kind: 'project', manager: 'npm', project: '/work/site', field: 'devDependencies' };
    const { deps, calls, lines } = fakeDeps({ method });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.method, 'npm-project');
    assert.equal(result.command, 'npm install --save-dev @foliwake/cli@0.17.0');
    assert.equal(result.exitCode, 0);
    assert.deepEqual(calls, []);
    assert.match(lines.at(-1), /Update it there: `npm install --save-dev @foliwake\/cli@0\.17\.0`/);
  });

  test('npx: nothing to install', async () => {
    const { deps, calls } = fakeDeps({ method: { kind: 'one-off', runner: 'npx' } });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.method, 'npx');
    assert.equal(result.command, null);
    assert.deepEqual(calls, []);
  });

  test('the registry does not answer: refused with exit 1, nothing runs', async () => {
    const { deps, calls } = fakeDeps({ latest: async () => null });
    const refused = await selfUpdate(request({ yes: true }), deps).catch((error) => error);
    assert.equal(refused.exitCode, 1);
    assert.deepEqual(calls, []);
  });
});

describe('foliwake update: what counts as updated', () => {
  const unverified = async (installedVersion) => {
    const { deps, lines } = fakeDeps({ installedVersion });
    return { result: await selfUpdate(request({ yes: true }), deps), lines };
  };

  test('the installer succeeds but the folder still has the old version: not updated, exit 1', async () => {
    const { result, lines } = await unverified(() => '0.16.0');
    assert.equal(result.updated, false);
    assert.equal(result.installed, '0.16.0');
    assert.equal(result.exitCode, 1);
    assert.match(lines.at(-1), /not verified: \/usr\/local\/lib\/node_modules has @foliwake\/cli 0\.16\.0\./);
  });

  test('another version than the latest is read back: not updated', async () => {
    const { result } = await unverified(() => '0.16.5');
    assert.deepEqual([result.updated, result.installed, result.exitCode], [false, '0.16.5', 1]);
  });

  test('no version can be read back: not updated', async () => {
    const { result, lines } = await unverified(() => null);
    assert.deepEqual([result.updated, result.installed, result.exitCode], [false, null, 1]);
    assert.match(lines.at(-1), /No version of @foliwake\/cli could be read in \/usr\/local\/lib\/node_modules/);
  });
});

describe('foliwake update: npm is checked before it runs', () => {
  test('no executable npm found: the command is printed, nothing runs', async () => {
    const { deps, calls, lines } = fakeDeps({ findNpm: () => null });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(calls, []);
    assert.match(lines.at(-1), /^No executable npm was found /);
    assert.ok(lines.at(-1).endsWith('Run it yourself: `npm install --global @foliwake/cli@0.17.0`.'));
  });

  test('npm names another global folder: nothing runs', async () => {
    const { deps, calls, lines } = fakeDeps({ ownsFolder: async () => false });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.exitCode, 1);
    assert.equal(result.updated, false);
    assert.deepEqual(
      calls.map(([kind]) => kind),
      ['find'],
    );
    assert.match(lines.at(-1), /does not name \/usr\/local\/lib\/node_modules, where this CLI is installed/);
  });
});

describe('foliwake update: only advice where the global folder cannot be checked', () => {
  const advised = async (method, platform = 'linux') => {
    const { deps, calls, lines } = fakeDeps({ method, platform });
    return { result: await selfUpdate(request({ yes: true }), deps), calls, lines };
  };

  test('Yarn and Bun global installs: their exact command as advice, never run, nothing asked of them', async () => {
    const yarnFolder = '/home/user/.config/yarn/global/node_modules';
    const yarn = await advised({ kind: 'global', manager: 'yarn', folder: yarnFolder });
    assert.equal(yarn.result.command, 'yarn global add @foliwake/cli@0.17.0');
    assert.deepEqual([yarn.result.exitCode, yarn.result.updated], [0, false]);
    assert.deepEqual(yarn.calls, []);
    assert.match(yarn.lines.at(-1), /update it with: `yarn global add @foliwake\/cli@0\.17\.0`/);
    const bunFolder = '/home/user/.bun/install/global/node_modules';
    const bun = await advised({ kind: 'global', manager: 'bun', folder: bunFolder });
    assert.equal(bun.result.command, 'bun add --global @foliwake/cli@0.17.0');
    assert.deepEqual(bun.calls, []);
  });

  test('pnpm global installs, pnpm 11 ones too: advice', async () => {
    const folder = '/home/user/.local/share/pnpm/global/v11/abc123/node_modules';
    const pnpm = await advised({ kind: 'global', manager: 'pnpm', folder });
    assert.equal(pnpm.result.command, 'pnpm add --global @foliwake/cli@0.17.0');
    assert.deepEqual(pnpm.calls, []);
  });

  test('Windows: npm too gets advice, nothing runs', async () => {
    const folder = 'C:/Users/user/AppData/Roaming/npm/node_modules';
    const windows = await advised({ kind: 'global', manager: 'npm', folder }, 'win32');
    assert.equal(windows.result.command, 'npm install --global @foliwake/cli@0.17.0');
    assert.deepEqual(windows.calls, []);
    assert.match(windows.lines.at(-1), /only on macOS and Linux, not on win32/);
  });

  test('another system than macOS and Linux: npm is not looked for, asked or run, even with --yes', async () => {
    for (const platform of ['freebsd', 'openbsd', 'sunos', 'aix']) {
      const other = await advised(NPM_GLOBAL, platform);
      assert.deepEqual(other.calls, [], platform);
      assert.deepEqual([other.result.updated, other.result.exitCode], [false, 0]);
      assert.equal(other.result.command, 'npm install --global @foliwake/cli@0.17.0');
    }
    const darwin = await advised(NPM_GLOBAL, 'darwin');
    assert.deepEqual(
      darwin.calls.map(([kind]) => kind),
      ['find', 'owns', 'exec', 'read'],
    );
  });
});

describe('foliwake update: no update, said as it is', () => {
  test('the same, newer, a prerelease on npm, or not comparable', async () => {
    assert.equal(noUpdateLine('0.16.0', '0.16.0'), '@foliwake/cli 0.16.0 is the latest version.');
    assert.equal(
      noUpdateLine('0.16.0', '0.17.0'),
      "@foliwake/cli 0.17.0 is not older than npm's latest (0.16.0); no update.",
    );
    assert.equal(
      noUpdateLine('0.17.0-beta.1', '0.16.0'),
      "npm's latest is the prerelease 0.17.0-beta.1, which is offered only to a prerelease; 0.16.0 stays.",
    );
    assert.match(noUpdateLine('0.17.0', 'local'), /cannot be compared with npm's latest \(0\.17\.0\); no update/);
    const { deps, lines } = fakeDeps({ current: '0.17.0', latest: async () => '0.16.0' });
    await selfUpdate(request(), deps);
    assert.doesNotMatch(lines.join('\n'), /is the latest version/);
  });
});

describe('foliwake update: project advice keeps the dependency where it is', () => {
  const plan = (manager, field) =>
    updatePlan({ kind: 'project', manager, project: '/work/site', field }, '0.17.0', 'linux');

  test('listed in dependencies: the command keeps it there', () => {
    assert.deepEqual(plan('npm', 'dependencies').command, ['npm', 'install', '--save-prod', '@foliwake/cli@0.17.0']);
    assert.deepEqual(plan('pnpm', 'dependencies').command, ['pnpm', 'add', '--save-prod', '@foliwake/cli@0.17.0']);
    assert.deepEqual(plan('yarn', 'dependencies').command, ['yarn', 'add', '@foliwake/cli@0.17.0']);
    assert.deepEqual(plan('bun', 'devDependencies').command, ['bun', 'add', '--dev', '@foliwake/cli@0.17.0']);
  });

  test('not listed by the package.json found: no command, advice to update it where it is listed', () => {
    const unlisted = plan('npm', null);
    assert.equal(unlisted.command, null);
    assert.equal(unlisted.runs, false);
    assert.match(unlisted.advice, /its package\.json does not list it/);
  });
});

describe('foliwake update: the npm that runs', () => {
  const files = (...paths) => (file) => paths.includes(file);
  const search = (isExecutable, PATH) => ({ env: { PATH }, execPath: '/opt/node/bin/node', isExecutable });

  test("npm beside the running Node.js first, then PATH's absolute folders only", () => {
    assert.equal(findNpm(search(files('/opt/node/bin/npm', '/usr/bin/npm'), '/usr/bin')), '/opt/node/bin/npm');
    assert.equal(findNpm(search(files('/usr/bin/npm'), '.:bin:/usr/bin')), '/usr/bin/npm');
    assert.equal(findNpm(search(files('npm', 'bin/npm'), '.:bin:')), null, 'relative folders are skipped');
  });

  test('npm runs in the folder above the global node_modules', () => {
    assert.equal(npmFolderFor('/usr/local/lib/node_modules'), '/usr/local/lib');
  });
});

/** POSIX only: the fake npm is a shell script. */
const posix = { skip: process.platform === 'win32' ? 'a shell-script npm' : false };

describe('foliwake update: npm as a process, a fake one', posix, () => {
  let root;
  before(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'foliwake-self-update-'));
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  /** A fake npm: logs its folder and arguments, names `GLOBAL_ROOT` for `root --global`. */
  function fakeNpm(folder, { executable = true } = {}) {
    mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'npm');
    const script = [
      '#!/bin/sh',
      'printf "%s %s\\n" "$(pwd -P)" "$*" >> "$NPM_LOG"',
      'if [ "$1" = root ]; then printf "%s\\n" "$GLOBAL_ROOT"; fi',
      '',
    ].join('\n');
    writeFileSync(file, script);
    chmodSync(file, executable ? 0o755 : 0o644);
    return file;
  }

  test('a file that is not executable is passed over for the next one in PATH', () => {
    const first = path.join(root, 'first');
    const second = path.join(root, 'second');
    fakeNpm(first, { executable: false });
    const valid = fakeNpm(second);
    assert.equal(isExecutableFile(path.join(first, 'npm')), false);
    const found = findNpm({
      env: { PATH: `${first}:${second}` },
      execPath: path.join(root, 'no-node', 'node'),
      isExecutable: isExecutableFile,
    });
    assert.equal(found, valid);
  });

  test('the question and the install run in the global install, not in the folder the command started in', async () => {
    const prefix = path.join(root, 'prefix');
    const globalFolder = path.join(prefix, 'lib', 'node_modules');
    mkdirSync(globalFolder, { recursive: true });
    const npm = fakeNpm(path.join(prefix, 'bin'));
    // A project that would delegate a manager started in it: its own npm, settings and package.json.
    const project = path.join(root, 'project');
    fakeNpm(project);
    writeFileSync(path.join(project, '.npmrc'), 'prefix=/somewhere/else\n');
    writeFileSync(path.join(project, 'package.json'), '{"packageManager":"npm@1.0.0"}\n');
    const log = path.join(root, 'npm.log');
    const previous = { cwd: process.cwd(), log: process.env.NPM_LOG, root: process.env.GLOBAL_ROOT };
    process.chdir(project);
    Object.assign(process.env, { NPM_LOG: log, GLOBAL_ROOT: globalFolder });
    try {
      const cwd = npmFolderFor(globalFolder);
      assert.equal(await npmGlobalRoot(npm, cwd), globalFolder);
      assert.equal(await runNpm(npm, ['install', '--global', '@foliwake/cli@0.17.0'], cwd, true), 0);
    } finally {
      process.chdir(previous.cwd);
      for (const [name, value] of [['NPM_LOG', previous.log], ['GLOBAL_ROOT', previous.root]]) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    const trusted = realpathSync(path.join(prefix, 'lib'));
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
      `${trusted} root --global`,
      `${trusted} install --global @foliwake/cli@0.17.0`,
    ]);
  });
});

const CLI_DIR = fileURLToPath(new URL('../packages/cli/', import.meta.url));
const UPDATE_COMMAND = pathToFileURL(path.join(CLI_DIR, 'dist', 'commands', 'update.js')).href;

/**
 * `foliwake update --json` through oclif in a process of its own, with fake surroundings (a subclass's deps):
 * its exit code and stdout. Nothing is installed or asked of a network.
 */
function runUpdateCommand(depsSource, argv, timeoutMs = 20_000) {
  const script = `
    import Update from ${JSON.stringify(UPDATE_COMMAND)};
    class Fake extends Update {
      deps() {
        const base = {
          current: '0.16.0',
          method: { kind: 'global', manager: 'npm', folder: '/fake/lib/node_modules' },
          platform: 'linux',
          latest: async () => '0.17.0',
          writable: () => true,
          findNpm: () => '/fake/bin/npm',
          ownsFolder: async () => true,
          confirm: null,
          exec: async () => 0,
          installedVersion: () => '0.17.0',
          log: (line) => process.stderr.write(line + '\\n'),
        };
        return { ...base, ...(${depsSource}) };
      }
    }
    await Fake.run(${JSON.stringify(argv)}, ${JSON.stringify(CLI_DIR)});
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, FOLIWAKE_NO_UPDATE_CHECK: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe('foliwake update: exit codes through oclif', () => {
  test('--json without --yes: exit 2 with the refusal as JSON, nothing runs', async () => {
    const { code, stdout } = await runUpdateCommand('{ exec: async () => { throw new Error("ran") } }', ['--json']);
    assert.equal(code, 2);
    assert.match(JSON.parse(stdout).error.message, /pass --yes/);
  });

  test('--yes --json with an installer that changed nothing: exit 1, updated false', async () => {
    const { code, stdout } = await runUpdateCommand("{ installedVersion: () => '0.16.0' }", ['--yes', '--json']);
    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(stdout), {
      current: '0.16.0',
      latest: '0.17.0',
      method: 'npm-global',
      command: 'npm install --global @foliwake/cli@0.17.0',
      updated: false,
      installed: '0.16.0',
    });
  });

  test('--yes --json with the latest read back: exit 0, updated true', async () => {
    const { code, stdout } = await runUpdateCommand('{}', ['--yes', '--json']);
    assert.equal(code, 0);
    assert.equal(JSON.parse(stdout).updated, true);
  });
});
