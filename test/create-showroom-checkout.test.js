// The real demos, each taken with create-foliwake from a checkout of the showroom repository. That repository is not
// part of this one, so the test runs only where FOLIWAKE_SHOWROOM_CHECKOUT names a checkout; it reads the last commit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { git, json, plainIO, runCreate, workspaces } from './helpers/create.js';
import { archiveOf, serve } from './helpers/showroom.js';

const CHECKOUT = process.env.FOLIWAKE_SHOWROOM_CHECKOUT;
const skip = CHECKOUT ? false : 'FOLIWAKE_SHOWROOM_CHECKOUT names no checkout of the showroom';
const ws = workspaces(after);

test('every demo of the showroom can be taken, and passes its own tests', { skip, timeout: 120_000 }, async () => {
  const demos = readdirSync(path.join(CHECKOUT, 'demos')).filter((name) => !name.startsWith('.'));
  assert.ok(demos.length > 0);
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
      const { leaveOut = [] } = json(path.join(CHECKOUT, 'demos', name, 'template.json'));
      for (const place of leaveOut) assert.ok(!existsSync(path.join(target, place)), `${name}: ${place}`);
      const options = { cwd: target, env: w.env, encoding: 'utf8', timeout: 60_000 };
      const tests = spawnSync(process.execPath, ['--test', 'tests/*.test.mjs'], options);
      assert.equal(tests.status, 0, `${name}: ${tests.stdout}${tests.stderr}`);
    }
  } finally {
    await server.close();
  }
});
