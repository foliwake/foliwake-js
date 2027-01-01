import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { Config } from '../packages/cli/node_modules/@oclif/core/lib/index.js';
import { BIN, cliHome, runCli } from './helpers/cli.js';

// next init forwards its arguments to the installed wizard. Give it an app and omit the required URL.
async function nextApp(cwd) {
  const dependencies = { next: '16.2.12', '@foliwake/next': '0.9.0' };
  await writeFile(path.join(cwd, 'package.json'), JSON.stringify({ name: 'app', dependencies }));
  await mkdir(path.join(cwd, 'app'));
  await mkdir(path.join(cwd, 'node_modules/@foliwake'), { recursive: true });
  await symlink(new URL('../packages/next', import.meta.url), path.join(cwd, 'node_modules/@foliwake/next'), 'dir');
}

function incomplete(command) {
  if (command.id === 'next:init') return '--yes';
  const option = Object.keys(command.flags).find((name) => command.flags[name].type === 'option');
  return option ? `--${option}` : '--no-such-flag';
}

test('every command exits 2 for an incomplete line in text and JSON', async (t) => {
  const home = await cliHome();
  t.after(home.cleanup);
  await nextApp(home.cwd);
  const config = await Config.load(path.dirname(path.dirname(BIN)));
  const commands = config.commands;
  assert.ok(commands.some(({ id }) => id === 'project:publish'));
  assert.ok(commands.some(({ id }) => id === 'release:rollback'));
  t.diagnostic(`Comparing ${commands.length} commands`);
  for (const command of commands) {
    await t.test(command.id, async () => {
      const words = command.id.split(':');
      const flag = incomplete(command);
      const text = await runCli([...words, flag], home);
      const json = await runCli([...words, '--json', flag], home);
      assert.equal(text.code, 2, text.stdout + text.stderr);
      assert.equal(json.code, text.code, json.stdout + json.stderr);
      if (command.enableJsonFlag) {
        assert.ok(json.json?.error, json.stdout + json.stderr);
        assert.equal(json.json.error.parse, undefined);
      }
    });
  }
});

test('a missing option value in the short project commands and release rollback', async (t) => {
  const home = await cliHome();
  t.after(home.cleanup);
  for (const line of ['publish --page', 'publish --expect', 'preview --page', 'release rollback --expect']) {
    const args = line.split(' ');
    const text = await runCli(args, home);
    const json = await runCli([...args, '--json'], home);
    assert.equal(text.code, 2, line);
    assert.equal(json.code, text.code, line);
    assert.ok(json.json?.error, line);
  }
});
