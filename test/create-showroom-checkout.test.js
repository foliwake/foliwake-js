// The real demos, each taken with create-foliwake from a checkout of the showroom repository. That repository is not
// part of this one, so the test runs only where FOLIWAKE_SHOWROOM_CHECKOUT names a checkout; it reads the last commit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { git, json, plainIO, runCreate, tree, workspaces } from './helpers/create.js';
import { archiveOf, serve } from './helpers/showroom.js';

const CHECKOUT = process.env.FOLIWAKE_SHOWROOM_CHECKOUT;
const skip = CHECKOUT ? false : 'FOLIWAKE_SHOWROOM_CHECKOUT names no checkout of the showroom';
const LOCKFILE = 'package-lock.json';
const ws = workspaces(after);

/**
 * The licence of Australia's recordings forbids a copy (its DATA-LICENSE). This is written here on purpose, and not
 * read from the demo's template.json: that file is what could be wrong. No demo may hand out a recording.
 */
const RECORDING = /\.(mp3|m4a|ogg|opus|wav)(\.|$)/i;

const listed = (text) => text.split('\n').filter(Boolean);
const recordingsIn = (files) => files.filter((file) => RECORDING.test(file));
const committed = (dir, ...below) => listed(git(dir, process.env, 'ls-tree', '-r', '--name-only', 'HEAD', ...below));

/** What the demo itself says a copy does not get. */
function assertLeftOut(target, name) {
  const { leaveOut = [] } = JSON.parse(git(CHECKOUT, process.env, 'show', `HEAD:demos/${name}/template.json`));
  for (const place of leaveOut) assert.ok(!existsSync(path.join(target, place)), `${name}: ${place}`);
}

/** A demo with a lockfile keeps it, with the project's name in both places. */
function assertLockfile(target, name) {
  const inShowroom = committed(CHECKOUT, `demos/${name}/${LOCKFILE}`).length === 1;
  assert.equal(committed(target).includes(LOCKFILE), inShowroom, `${name}: ${LOCKFILE}`);
  if (!inShowroom) return;
  const lock = json(path.join(target, LOCKFILE));
  assert.deepEqual([lock.name, lock.packages[''].name], [`my-${name}`, `my-${name}`]);
}

test('every demo of the showroom can be taken, and passes its own tests', { skip, timeout: 400_000 }, async () => {
  const demos = readdirSync(path.join(CHECKOUT, 'demos')).filter((name) => !name.startsWith('.'));
  assert.ok(demos.length > 0);
  const recordings = recordingsIn(committed(CHECKOUT, 'demos/australia/'));
  assert.ok(recordings.length > 0, 'without recordings in the showroom this test would prove nothing');
  assert.equal(committed(CHECKOUT, `demos/chess/${LOCKFILE}`).length, 1, 'chess has the lockfile to look at');
  const w = await ws();
  const server = await serve(archiveOf(CHECKOUT));
  try {
    const env = { ...w.env, FOLIWAKE_SHOWROOM_ARCHIVE: server.address };
    for (const name of demos) {
      const run = plainIO(w.cwd, env);
      assert.equal(await runCreate({ folder: `my-${name}`, template: name }, run.io), 0, run.err());
      const target = path.join(w.cwd, `my-${name}`);
      assert.equal(json(path.join(target, 'package.json')).name, `my-${name}`);
      assert.equal(git(target, w.env, 'status', '--porcelain'), '', name);
      assert.deepEqual(recordingsIn(await tree(target)), [], `${name}: in the folder`);
      assert.deepEqual(recordingsIn(committed(target)), [], `${name}: in the first commit`);
      assertLeftOut(target, name);
      assertLockfile(target, name);
      const options = { cwd: target, env: w.env, encoding: 'utf8', timeout: 180_000 };
      const tests = spawnSync(process.execPath, ['--test', 'tests/*.test.mjs'], options);
      assert.equal(tests.status, 0, `${name}: ${tests.stdout}${tests.stderr}`);
    }
  } finally {
    await server.close();
  }
});
