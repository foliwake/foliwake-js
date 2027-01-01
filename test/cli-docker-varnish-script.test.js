// The start script of the instance's Varnish (config/docker/compose.varnish.yaml), run by `sh` with stand-ins for
// varnishd and varnishreload. Varnish puts pages into every storage its rules do not tell apart, so it must have the
// storage for slices exactly while the rules name it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import YAML from 'yaml';

import { VARNISH_FILE } from '../packages/cli/dist/docker/compose-file.js';

const T = { timeout: 30_000 };
const RULES_FILE = '/etc/varnish/foliwake/default.vcl';
const PAGES = 'sub vcl_recv { }\n# Slices of large files are not kept here.\n';
const SLICES = 'sub slice_storage {\n  set beresp.storage = storage.slices;\n}\n';
const PAGE_STORAGE = '-s malloc,64M';
const BOTH_STORAGES = '-s malloc,64M -s slices=malloc,32M';

const STAND_INS = {
  // Its worker ends with it, as Varnish's does, but not when only varnishd itself is killed. A start beside an older
  // worker is the one that the port refuses.
  varnishd: `#!/bin/sh
echo "start $*" >> "$LOG"
if [ -e "$DIES" ]; then exit 3; fi
if [ -e "$WORKER" ] && kill -0 "$(cat "$WORKER")" 2>/dev/null; then echo "port is taken" >> "$LOG"; exit 1; fi
( while :; do /bin/sleep 0.02; done ) &
echo $! > "$WORKER"
trap 'kill "$(cat "$WORKER")"; echo stop >> "$LOG"; exit 0' TERM
while :; do /bin/sleep 0.02; done
`,
  // macOS has no such command.
  setsid: `#!/usr/bin/perl
use POSIX qw(setsid);
setsid() != -1 or die "setsid: $!";
exec @ARGV or die "exec: $!";
`,
  varnishreload: `#!/bin/sh
if [ -e "$REFUSES" ]; then echo refused >> "$LOG"; exit 1; fi
echo reload >> "$LOG"
`,
  sleep: '#!/bin/sh\nexec /bin/sleep 0.05\n',
};

/** The script as the shell in the container gets it, with its file of rules in `dir`. */
function scriptFor(dir) {
  const { varnish } = YAML.parse(readFileSync(VARNISH_FILE, 'utf8')).services;
  const script = varnish.command.at(-1).replaceAll('$$', '$');
  assert.equal(script.split(RULES_FILE).length, 2, 'the script names its file of rules once');
  return script.replace(RULES_FILE, path.join(dir, 'default.vcl'));
}

function startScript(t, env = { VARNISH_SIZE: '64M', VARNISH_SLICES_SIZE: '32M' }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'foliwake-varnish-script-'));
  const at = (name) => path.join(dir, name);
  for (const [name, text] of Object.entries(STAND_INS)) {
    writeFileSync(at(name), text);
    chmodSync(at(name), 0o755);
  }
  writeFileSync(at('log'), '');
  const files = { LOG: at('log'), DIES: at('dies'), REFUSES: at('refuses'), WORKER: at('worker') };
  const standIns = { PATH: `${dir}:/usr/bin:/bin` };
  const script = spawn('sh', ['-c', scriptFor(dir)], { env: { ...files, ...standIns, ...env }, stdio: 'ignore' });
  const exited = new Promise((resolve) => script.once('exit', (code) => resolve(code)));
  t.after(async () => {
    if (script.exitCode === null) script.kill('SIGTERM');
    await exited;
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    script,
    exited,
    flag: (name) => writeFileSync(at(name), ''),
    unflag: (name) => rmSync(at(name)),
    /** As the server writes them: a whole file takes the place of the one before. */
    writeRules: (text) => {
      writeFileSync(at('new.vcl'), text);
      renameSync(at('new.vcl'), at('default.vcl'));
    },
    log: () => readFileSync(at('log'), 'utf8').trim().split('\n').filter(Boolean).map(withoutAddress),
  };
}

const withoutAddress = (line) => line.replace(/^start -F -f \S+ -a http=:80,HTTP /, 'start ');

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForLog(varnish, expected) {
  const deadline = Date.now() + 10_000;
  while (varnish.log().length < expected.length && Date.now() < deadline) await pause(20);
  assert.deepEqual(varnish.log(), expected);
}

test('Varnish waits for the rules, and has the storage for slices exactly while they name it', T, async (t) => {
  const varnish = startScript(t);
  await pause(200);
  assert.deepEqual(varnish.log(), [], 'no start without rules');
  const expected = [`start ${PAGE_STORAGE}`];
  varnish.writeRules(PAGES);
  await waitForLog(varnish, expected);
  varnish.writeRules(SLICES);
  await waitForLog(varnish, expected.concat(`start ${BOTH_STORAGES}`));
  expected.push(`start ${BOTH_STORAGES}`);
  varnish.writeRules(`${SLICES}# another site\n`);
  await waitForLog(varnish, expected.concat('reload'));
  expected.push('reload');
  // An engine that does not know slices, or `--cache-slices none`.
  varnish.writeRules(PAGES);
  await waitForLog(varnish, expected.concat(`start ${PAGE_STORAGE}`));
});

test('rules that name slices from the start give both storages, with a size when none is set', T, async (t) => {
  const varnish = startScript(t, {});
  varnish.writeRules(SLICES);
  await waitForLog(varnish, ['start -s malloc,256M -s slices=malloc,256M']);
});

test('rules that Varnish refuses are tried again, and Varnish goes on', T, async (t) => {
  const varnish = startScript(t);
  varnish.writeRules(PAGES);
  await waitForLog(varnish, [`start ${PAGE_STORAGE}`]);
  varnish.flag('refuses');
  varnish.writeRules(`${PAGES}# another site\n`);
  const refusedAt = Date.now() + 10_000;
  while (varnish.log().length < 3 && Date.now() < refusedAt) await pause(20);
  varnish.unflag('refuses');
  while (varnish.log().at(-1) !== 'reload' && Date.now() < refusedAt) await pause(20);
  await pause(300);
  const [first, ...others] = varnish.log();
  assert.equal(first, `start ${PAGE_STORAGE}`);
  assert.equal(others.pop(), 'reload', 'once, and not again after it worked');
  assert.ok(others.length >= 2 && others.every((line) => line === 'refused'), others.join());
});

test('the script ends with Varnish, and Varnish with the script', T, async (t) => {
  const dead = startScript(t);
  dead.flag('dies');
  dead.writeRules(PAGES);
  assert.equal(await dead.exited, 3);
  const stopped = startScript(t);
  stopped.writeRules(SLICES);
  await waitForLog(stopped, [`start ${BOTH_STORAGES}`]);
  await pause(100);
  stopped.script.kill('SIGTERM');
  assert.equal(await stopped.exited, 0);
  assert.equal(stopped.log().at(-1), 'stop');
});
