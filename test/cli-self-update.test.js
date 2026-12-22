// `foliwake update` (packages/cli/src/update/self-update.ts and update-plan.ts) with a fake registry, terminal and
// package manager: it installs only a global install, with that install's manager (found as an absolute executable
// that names the same global folder) and never sudo, asks first (or needs --yes), counts as updated only when the
// latest version is read back, and advises a project dependency, a one-off run and an unknown layout.
// Nothing is installed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { cmdLine, findExecutable, launchOf } from '../packages/cli/dist/update/package-manager.js';
import { SelfUpdateRefused, noUpdateLine, selfUpdate } from '../packages/cli/dist/update/self-update.js';
import { updatePlan } from '../packages/cli/dist/update/update-plan.js';

const NPM_GLOBAL = { kind: 'global', manager: 'npm', folder: '/usr/local/lib/node_modules' };
const NPM = '/usr/local/bin/npm';

/** Fake surroundings; `calls` records the questions and the commands run. */
function fakeDeps(overrides = {}) {
  const calls = [];
  const lines = [];
  const deps = {
    current: '0.16.0',
    method: NPM_GLOBAL,
    latest: async () => '0.17.0',
    writable: () => true,
    findManager: (manager) => (manager === 'npm' ? NPM : `/usr/local/bin/${manager}`),
    ownsFolder: async (executable, manager, folder) => (calls.push(['owns', executable, folder]), true),
    confirm: async (question) => (calls.push(['asked', question]), true),
    exec: async (executable, args) => (calls.push(['exec', executable, args]), 0),
    installedVersion: (folder) => (calls.push(['read', folder]), '0.17.0'),
    log: (line) => lines.push(line),
    ...overrides,
  };
  return { deps, calls, lines };
}

const request = (overrides = {}) => ({ check: false, yes: false, json: false, ...overrides });

describe('foliwake update: the plan of each install method', () => {
  test('global installs run their own manager with the exact version', () => {
    const plans = ['npm', 'pnpm', 'yarn', 'bun'].map(
      (manager) => updatePlan({ kind: 'global', manager, folder: '/g' }, '0.17.0').command,
    );
    assert.deepEqual(plans, [
      ['npm', 'install', '--global', '@foliwake/cli@0.17.0'],
      ['pnpm', 'add', '--global', '@foliwake/cli@0.17.0'],
      ['yarn', 'global', 'add', '@foliwake/cli@0.17.0'],
      ['bun', 'add', '--global', '@foliwake/cli@0.17.0'],
    ]);
    assert.ok(plans.every((command) => !command.includes('sudo')));
  });

  test('a project dependency, a one-off run and an unknown layout are not run', () => {
    const project = updatePlan(
      { kind: 'project', manager: 'pnpm', project: '/work/site', field: 'devDependencies' },
      '0.17.0',
    );
    assert.deepEqual(project.command, ['pnpm', 'add', '--save-dev', '@foliwake/cli@0.17.0']);
    assert.equal(project.runs, false);
    assert.match(project.advice, /dependency of the project in \/work\/site/);
    const npx = updatePlan({ kind: 'one-off', runner: 'npx' }, '0.17.0');
    assert.equal(npx.command, null);
    assert.match(npx.advice, /`npx @foliwake\/cli@latest …` runs the latest/);
    const unknown = updatePlan({ kind: 'unknown' }, '0.17.0');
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
      ['owns', NPM, '/usr/local/lib/node_modules'],
      ['asked', `Run \`${command}\`?`],
      ['exec', NPM, ['install', '--global', '@foliwake/cli@0.17.0']],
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
      ['owns', 'exec', 'read'],
    );
  });

  test('a no in the terminal: nothing runs, exit 1', async () => {
    const { deps, calls } = fakeDeps({ confirm: async () => false });
    const result = await selfUpdate(request(), deps);
    assert.equal(result.exitCode, 1);
    assert.equal(result.updated, false);
    assert.deepEqual(
      calls.map(([kind]) => kind),
      ['owns'],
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

describe('foliwake update: the package manager is checked before it runs', () => {
  test('no executable found: the command is printed, nothing runs', async () => {
    const { deps, calls, lines } = fakeDeps({ findManager: () => null });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(calls, []);
    assert.match(lines.at(-1), /npm was not found .* Run it yourself: `npm install --global @foliwake\/cli@0\.17\.0`/);
  });

  test('the manager names another global folder: nothing runs', async () => {
    const { deps, calls, lines } = fakeDeps({ ownsFolder: async () => false });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.exitCode, 1);
    assert.equal(result.updated, false);
    assert.deepEqual(calls, []);
    assert.match(lines.at(-1), /does not name \/usr\/local\/lib\/node_modules, where this CLI is installed/);
  });

  test("any manager's global folder that is not writable: printed, not run", async () => {
    const method = { kind: 'global', manager: 'pnpm', folder: '/opt/pnpm/global/5/node_modules' };
    const { deps, calls, lines } = fakeDeps({ method, writable: () => false });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(calls, []);
    assert.match(lines.at(-1), /^pnpm's global folder \/opt\/pnpm\/global\/5\/node_modules is not writable/);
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
    updatePlan({ kind: 'project', manager, project: '/work/site', field }, '0.17.0');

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

describe('foliwake update: the executable of the package manager', () => {
  const files = (...paths) => (file) => paths.includes(file);

  test("npm beside the running Node.js first, then PATH's absolute folders only", () => {
    const search = (isFile, PATH) => ({ env: { PATH }, platform: 'linux', execPath: '/opt/node/bin/node', isFile });
    const both = files('/opt/node/bin/npm', '/usr/bin/npm');
    assert.equal(findExecutable('npm', search(both, '/usr/bin')), '/opt/node/bin/npm');
    assert.equal(findExecutable('pnpm', search(files('/usr/bin/pnpm'), '.:bin:/usr/bin')), '/usr/bin/pnpm');
    assert.equal(findExecutable('pnpm', search(files('pnpm', 'bin/pnpm'), '.:bin:')), null, 'relative: skipped');
  });

  test('Windows: a launcher in the current folder is never chosen; .exe before .cmd', () => {
    const search = (isFile, Path) => ({
      env: { Path },
      platform: 'win32',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      isFile,
    });
    const project = files('npm.cmd', '.\\npm.cmd', 'C:\\Users\\user\\AppData\\Roaming\\npm\\npm.cmd');
    const found = findExecutable('npm', search(project, '.;;C:\\Users\\user\\AppData\\Roaming\\npm'));
    assert.equal(found, 'C:\\Users\\user\\AppData\\Roaming\\npm\\npm.cmd');
    const bun = files('C:\\bun\\bin\\bun.exe', 'C:\\bun\\bin\\bun.cmd');
    assert.equal(findExecutable('bun', search(bun, 'C:\\bun\\bin')), 'C:\\bun\\bin\\bun.exe');
    assert.equal(findExecutable('yarn', search(files('yarn.cmd'), '.')), null);
  });

  test('Windows: a .cmd runs through cmd.exe with its quoted absolute path and checked arguments only', () => {
    const npm = 'C:\\Program Files\\nodejs\\npm.cmd';
    const args = ['install', '--global', '@foliwake/cli@0.17.0'];
    assert.deepEqual(launchOf(npm, args, 'win32'), {
      program: '"C:\\Program Files\\nodejs\\npm.cmd" install --global @foliwake/cli@0.17.0',
      args: [],
      shell: true,
    });
    assert.deepEqual(launchOf('C:\\bun\\bun.exe', args, 'win32'), { program: 'C:\\bun\\bun.exe', args, shell: false });
    assert.deepEqual(launchOf('/usr/bin/npm', args, 'linux'), { program: '/usr/bin/npm', args, shell: false });
    assert.equal(cmdLine('C:\\%TEMP%\\npm.cmd', args), null);
    assert.equal(cmdLine(npm, ['install', '@foliwake/cli@1.0.0&calc']), null);
    assert.equal(launchOf('C:\\a"b\\npm.cmd', args, 'win32'), null);
  });
});

const CLI_DIR = fileURLToPath(new URL('../packages/cli/', import.meta.url));
const UPDATE_COMMAND = path.join(CLI_DIR, 'dist', 'commands', 'update.js');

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
          latest: async () => '0.17.0',
          writable: () => true,
          findManager: () => '/fake/bin/npm',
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
