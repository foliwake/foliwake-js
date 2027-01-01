// The start script of the instance's Varnish (config/docker/compose.varnish.yaml), run by `sh` with stand-ins for
// varnishd and varnishreload. Varnish puts pages into every storage its rules do not tell apart, so it must have the
// storage for slices exactly while the rules name it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import YAML from 'yaml';

import { VARNISH_FILE } from '../packages/cli/dist/docker/compose-file.js';

const T = { timeout: 30_000 };
const RULES_FILE = '/etc/varnish/foliwake/default.vcl';
const PAGES = 'vcl 4.1;\nsub vcl_recv { }\n# Slices of large files are not kept here.\n';
const SLICES = 'vcl 4.1;\nsub slice_storage {\n  set beresp.storage = storage.slices;\n}\n';
const PAGE_STORAGE = '-s malloc,64M';
const BOTH_STORAGES = '-s malloc,64M -s slices=malloc,32M';

const STAND_INS = {
  // Its worker ends with it, as Varnish's does, but not when only varnishd itself is killed. A start beside an older
  // worker is the one that the port refuses. It says so when the rules it reads do not fit its storages, or when it
  // would store slices under rules for pages.
  varnishd: `#!/bin/sh
if [ "$1" = -C ]; then
  if [ -e "$REFUSES" ]; then echo refused >> "$LOG"; exit 2; fi
  exit 0
fi
echo "start $*" >> "$LOG"
case "$*" in
  *slices=*) /usr/bin/grep -q '= storage.slices;' "$3" || echo mixed >> "$LOG" ;;
  *) /usr/bin/grep -q '= storage.slices;' "$3" && echo mixed >> "$LOG"
     /usr/bin/grep -q 'set beresp.uncacheable = true;' "$3" || echo "slices among pages" >> "$LOG" ;;
esac
if [ -e "$DIES" ]; then exit 3; fi
if [ -e "$WORKER" ] && kill -0 "$(cat "$WORKER")" 2>/dev/null; then echo "port is taken" >> "$LOG"; exit 1; fi
( while :; do /bin/sleep 0.02; done ) &
echo $! > "$WORKER"
trap 'kill "$(cat "$WORKER")"; echo stop >> "$LOG"; exit 0' TERM
cp "$3" "$WORKER.runs"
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
  // Shorter than the script asks for, but never over before a varnishd that was started runs, for 5 seconds at most.
  sleep: `#!/bin/sh
/bin/sleep 0.05
left=100
while [ -e "$LOADED" ] && [ ! -e "$DIES" ] && ! cmp -s "$LOADED" "$WORKER.runs" && [ $left -gt 0 ]; do
  /bin/sleep 0.05
  left=$((left - 1))
done
`,
  // The server replaces its file right after the script has looked into the rules.
  grep: `#!/bin/sh
/usr/bin/grep "$@"
found=$?
if [ -e "$SWAP" ]; then mv "$SWAP" "$RULES"; fi
exit $found
`,
};

/** The script as the shell in the container gets it, with its file of rules in `dir`. */
function scriptFor(dir) {
  const { varnish } = YAML.parse(readFileSync(VARNISH_FILE, 'utf8')).services;
  const script = varnish.command.at(-1).replaceAll('$$', '$');
  assert.equal(script.split(RULES_FILE).length, 2, 'the script names its file of rules once');
  return script.replace(RULES_FILE, path.join(dir, 'default.vcl')).replaceAll('/var/lib/varnish', dir);
}

function startScript(t, env = { VARNISH_SIZE: '64M', VARNISH_SLICES_SIZE: '32M' }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'foliwake-varnish-script-'));
  const at = (name) => path.join(dir, name);
  for (const [name, text] of Object.entries(STAND_INS)) {
    writeFileSync(at(name), text);
    chmodSync(at(name), 0o755);
  }
  writeFileSync(at('log'), '');
  const files = { LOG: at('log'), DIES: at('dies'), REFUSES: at('refuses'), WORKER: at('worker'), SWAP: at('swap') };
  const standIns = { PATH: `${dir}:/usr/bin:/bin`, RULES: at('default.vcl'), LOADED: at('loaded.vcl') };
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
    flag: (name, text = '') => writeFileSync(at(name), text),
    unflag: (name) => rmSync(at(name)),
    /** Until varnishd is past its start, when it can be stopped in order. */
    runs: async () => {
      for (let left = 500; left > 0 && !existsSync(at('worker.runs')); left--) await pause(20);
    },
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

test('rules for other storages that do not compile never take the running Varnish away', T, async (t) => {
  const varnish = startScript(t);
  varnish.writeRules(PAGES);
  await waitForLog(varnish, [`start ${PAGE_STORAGE}`]);
  varnish.flag('refuses');
  varnish.writeRules(SLICES);
  const refusedAt = Date.now() + 10_000;
  while (varnish.log().length < 4 && Date.now() < refusedAt) await pause(20);
  varnish.unflag('refuses');
  while (varnish.log().at(-1) !== `start ${BOTH_STORAGES}` && Date.now() < refusedAt) await pause(20);
  const [first, ...others] = varnish.log();
  assert.equal(first, `start ${PAGE_STORAGE}`);
  assert.equal(others.pop(), `start ${BOTH_STORAGES}`, 'as soon as they compile');
  assert.ok(others.length >= 3 && others.every((line) => line === 'refused'), others.join());
});

test('a file that is replaced while the script looks at it gives no Varnish with other storages', T, async (t) => {
  const varnish = startScript(t);
  varnish.flag('swap', PAGES);
  varnish.writeRules(SLICES);
  const starts = [`start ${BOTH_STORAGES}`, `start ${PAGE_STORAGE}`];
  await waitForLog(varnish, starts);
  varnish.flag('swap', PAGES);
  varnish.writeRules(SLICES);
  await waitForLog(varnish, [...starts, ...starts]);
});

test('a file of rules that is empty or missing for a moment ends nothing', T, async (t) => {
  const varnish = startScript(t);
  varnish.writeRules(PAGES);
  await waitForLog(varnish, [`start ${PAGE_STORAGE}`]);
  varnish.writeRules('');
  await pause(500);
  varnish.unflag('default.vcl');
  await pause(500);
  assert.deepEqual(varnish.log(), [`start ${PAGE_STORAGE}`]);
  varnish.writeRules(`${PAGES}# another site\n`);
  await waitForLog(varnish, [`start ${PAGE_STORAGE}`, 'reload']);
});

test('the script ends with Varnish, and Varnish with the script', T, async (t) => {
  const dead = startScript(t);
  dead.flag('dies');
  dead.writeRules(PAGES);
  assert.equal(await dead.exited, 3);
  const stopped = startScript(t);
  stopped.writeRules(SLICES);
  await waitForLog(stopped, [`start ${BOTH_STORAGES}`]);
  await stopped.runs();
  stopped.script.kill('SIGTERM');
  assert.equal(await stopped.exited, 0);
  assert.equal(stopped.log().at(-1), 'stop');
});
