// `docker backup|restore` and the backup and cache refresh of `docker update` (src/docker/backup.ts,
// src/docker/update.ts) against the fake engine. The real thing is test/docker/docker-backup-it.test.js.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { runBackup } from '../packages/cli/dist/docker/backup.js';
import { discoverInstances } from '../packages/cli/dist/docker/instance.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { confirmReplace, runRestore, withArchive } from '../packages/cli/dist/docker/restore.js';
import { runUpdate } from '../packages/cli/dist/docker/update.js';
import { fakeContext } from './helpers/fake-docker.js';
import { archiveBytes } from './helpers/fake-engine.js';

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));
function context(options) {
  const made = fakeContext(options);
  cleanups.push(made.remove);
  return made;
}

async function installed(options) {
  const made = context(options);
  await runInstall(made.ctx, { ownerEmail: 'a@example.com' });
  const [instance] = await discoverInstances(made.ctx);
  return { made, instance };
}

const restoreFrom = ({ ctx }, instance, { from, ...request }) =>
  withArchive(ctx, from, (archive) => runRestore(ctx, instance, archive, request));

const created = (docker) => [...(docker.helpers ?? new Map()).entries()];

test('backup: a helper of the server image on the data volume, no network; the archive is private', async () => {
  const { made, instance } = await installed();
  assert.equal(await runBackup(made.ctx, instance), 1, 'the settings are not in it');
  const [[, helper]] = created(made.docker);
  assert.ok(helper.started && helper.removed, 'started, then removed');
  assert.deepEqual(helper.args.slice(helper.args.indexOf('-v'), helper.args.indexOf('-v') + 2), [
    '-v',
    'foliwake_data:/data',
  ]);
  assert.ok(helper.args.includes('none'), 'no network');
  assert.deepEqual(helper.args.slice(-6), [
    'data',
    'backup',
    '--data',
    '/data',
    '--out',
    '/tmp/foliwake-backup.tar.gz',
  ]);
  const folder = path.join(made.dir, 'docker', 'foliwake', 'backups');
  const names = readdirSync(folder);
  assert.equal(names.length, 1, 'the archive alone');
  const file = path.join(folder, names[0]);
  assert.equal(path.dirname(path.dirname(made.docker.copied.at(-1).to)), folder, 'copied to a folder beside it');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(made.out.join('\n'), /Backed up the data of foliwake to /);
  await assert.rejects(runBackup(made.ctx, instance, file), /exists already/);
});

test('a failed helper is reported and removed', async () => {
  const { made, instance } = await installed();
  made.docker.helperFails = 'tar failed: disk full';
  await assert.rejects(runBackup(made.ctx, instance), /The backup failed: tar failed: disk full/);
  assert.ok(created(made.docker).every(([, helper]) => helper.removed));
});

test('restore: refused while running; as root; --replace needs --yes without a terminal', async () => {
  const { made, instance } = await installed();
  const from = path.join(made.dir, 'backup.tar.gz');
  writeFileSync(from, archiveBytes({ data: 'from the archive' }));
  made.docker.newEngines.add('sha256:aaaa1111');
  await assert.rejects(restoreFrom(made, instance, { from, replace: false }), /is running: stop it first/);
  for (const container of made.docker.containers) container.State.Status = 'exited';
  const [stopped] = await discoverInstances(made.ctx);
  await assert.rejects(restoreFrom(made, stopped, { from, replace: true }), /needs --yes/);
  assert.equal(created(made.docker).length, 0, 'nothing was begun');
  assert.equal(await restoreFrom(made, stopped, { from, replace: true, yes: true }), 0);
  const [, helper] = created(made.docker).at(-1);
  assert.deepEqual(helper.args.slice(helper.args.indexOf('--user'), helper.args.indexOf('--user') + 2), [
    '--user',
    '0',
  ]);
  assert.deepEqual(helper.args.slice(-7), [
    'data',
    'restore',
    '--data',
    '/data',
    '--from',
    '/tmp/foliwake-backup.tar.gz',
    '--replace',
  ]);
  assert.equal(made.docker.data.get('foliwake_data'), 'from the archive');
  await assert.rejects(confirmReplace(made.ctx, 'foliwake', false), /needs --yes/);
  assert.equal(await confirmReplace(made.ctx, 'foliwake', true), true);
  await assert.rejects(
    restoreFrom(made, stopped, { from: path.join(made.dir, 'missing'), replace: false }),
    /does not exist/,
  );
});

test("update: a new image is backed up before the switch and every site's HTML refreshed after it", async () => {
  const { made } = await installed();
  made.docker.pullTo = 'sha256:bbbb2222';
  let [instance] = await discoverInstances(made.ctx);
  assert.equal(await runUpdate(made.ctx, instance, undefined), 0);
  const text = made.out.join('\n');
  assert.match(text, /Backed up the data of foliwake to .* before the update/);
  assert.match(text, /cache refresh mytest: refreshed/);
  assert.deepEqual(made.docker.execs.at(-1), ['-T', 'foliwake', 'foliwake', 'data', 'refresh-caches']);
  const backupAt = made.docker.calls.findIndex((call) => call.args[0] === 'create');
  const upAt = made.docker.calls.findLastIndex((call) => call.args.includes('up'));
  assert.ok(backupAt !== -1 && backupAt < upAt, 'the backup comes before the switch');
  const [[, helper]] = created(made.docker);
  assert.equal(helper.args.at(-7), 'sha256:bbbb2222', 'the backup runs in the image switched to');
  made.docker.pullTo = 'sha256:cccc3333';
  made.docker.execFails = 'mytest: failed (cache unreachable)';
  [instance] = await discoverInstances(made.ctx);
  const helpers = created(made.docker).length;
  assert.equal(await runUpdate(made.ctx, instance, undefined, 'always', { backup: false }), 0, 'the update stands');
  assert.equal(created(made.docker).length, helpers, '--no-backup: no backup');
  assert.match(made.err.join('\n'), /No backup was taken[\s\S]*Some caches were not refreshed/);
});

test('update: the same image takes no backup and sends no refresh', async () => {
  const { made, instance } = await installed();
  assert.equal(await runUpdate(made.ctx, instance, undefined), 0);
  assert.equal(created(made.docker).length, 0);
  assert.equal(made.docker.execs, undefined);
  assert.equal(existsSync(path.join(made.dir, 'docker', 'foliwake', 'backups')), false);
});
