// `foliwake update` (packages/cli/src/update/self-update.ts and update-plan.ts) with a fake registry, terminal and
// package manager: it installs only a global install, with that install's manager and never sudo, asks first
// (or needs --yes), and advises a project dependency, a one-off run and an unknown layout. Nothing is installed.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { SelfUpdateRefused, selfUpdate } from '../packages/cli/dist/update/self-update.js';
import { updatePlan } from '../packages/cli/dist/update/update-plan.js';

const NPM_GLOBAL = { kind: 'global', manager: 'npm', folder: '/usr/local/lib/node_modules' };

/** Fake surroundings; `calls` records the questions and the commands run. */
function fakeDeps(overrides = {}) {
  const calls = [];
  const lines = [];
  const deps = {
    current: '0.16.0',
    method: NPM_GLOBAL,
    latest: async () => '0.17.0',
    writable: () => true,
    confirm: async (question) => (calls.push(['asked', question]), true),
    exec: async (command) => (calls.push(['exec', command]), 0),
    installedVersion: () => '0.17.0',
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
    const project = updatePlan({ kind: 'project', manager: 'pnpm', project: '/work/site' }, '0.17.0');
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
      exitCode: 0,
    });
    assert.deepEqual(calls, [
      ['asked', `Run \`${command}\`?`],
      ['exec', ['npm', 'install', '--global', '@foliwake/cli@0.17.0']],
    ]);
    assert.equal(lines.at(-1), 'Updated @foliwake/cli to 0.17.0.');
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
      ['exec'],
    );
  });

  test('a no in the terminal: nothing runs, exit 1', async () => {
    const { deps, calls } = fakeDeps({ confirm: async () => false });
    const result = await selfUpdate(request(), deps);
    assert.equal(result.exitCode, 1);
    assert.equal(result.updated, false);
    assert.deepEqual(calls, []);
  });

  test("npm's global folder not writable: the command is printed, not run (no sudo)", async () => {
    const { deps, calls, lines } = fakeDeps({ writable: () => false });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(calls, []);
    assert.match(lines.at(-1), /\/usr\/local\/lib\/node_modules is not writable by you/);
    assert.match(lines.at(-1), /never uses sudo/);
  });

  test('a failed install keeps its exit code and says the old version stays', async () => {
    const { deps, lines } = fakeDeps({ exec: async () => 243 });
    const result = await selfUpdate(request({ yes: true }), deps);
    assert.equal(result.exitCode, 243);
    assert.equal(result.updated, false);
    assert.match(lines.at(-1), /failed \(exit 243\); @foliwake\/cli 0\.16\.0 stays installed/);
  });

  test('a project dependency: advice and its command, nothing runs, exit 0', async () => {
    const method = { kind: 'project', manager: 'npm', project: '/work/site' };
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
