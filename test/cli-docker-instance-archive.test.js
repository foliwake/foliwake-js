// An archive of a whole instance: `docker backup`, `restore`, `compare` and the backup of `docker update`, against the
// fake engine, with Foliwake images whose engine knows such archives and with older ones.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';

import { readArchiveHead } from '../packages/cli/dist/docker/archive-head.js';
import { runBackup } from '../packages/cli/dist/docker/backup.js';
import { runCompare } from '../packages/cli/dist/docker/compare.js';
import { composeFile } from '../packages/cli/dist/docker/compose-file.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { chooseInstance, findInstance } from '../packages/cli/dist/docker/instance.js';
import { runRemove } from '../packages/cli/dist/docker/remove.js';
import { listLines, summarize } from '../packages/cli/dist/docker/report.js';
import { openArchive, restoreName, runRestore } from '../packages/cli/dist/docker/restore.js';
import { startRestored } from '../packages/cli/dist/docker/start.js';
import { runUpdate } from '../packages/cli/dist/docker/update.js';
import { fakeContext } from './helpers/fake-docker.js';

const SERVER = 'ghcr.io/foliwake/foliwake:main';
const OWN_ID = 'sha256:aaaa1111';
const OWN_DIGEST = 'ghcr.io/foliwake/foliwake@sha256:digest-aaaa';
const NEXT_ID = 'sha256:bbbb2222';
const SECRET = 'the-secret-storage-key';

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));

function context(options) {
  const made = fakeContext(options);
  cleanups.push(made.remove);
  return made;
}

const helpers = ({ docker }) => [...(docker.helpers ?? new Map()).values()];
const settingsDir = ({ dir }, name = 'foliwake') => path.join(dir, 'docker', name);
const textOf = (folder, file) => readFileSync(path.join(folder, file), 'utf8');
const bothFiles = (made, name) => ['.env', 'compose.yaml'].map((file) => textOf(settingsDir(made, name), file));
const said = (made) => made.text();
/** The folders of the instances, and what a command would have left beside them. */
const besideSettings = (made) => readdirSync(path.join(made.dir, 'docker')).filter((name) => name !== '.locks');

/** The value after a flag in the arguments of a helper. */
const valueOf = ({ args }, flag) => args[args.indexOf(flag) + 1];

async function installed({ isNew = true, ...options } = {}) {
  const made = context(options);
  if (isNew) made.docker.newEngines.add(OWN_ID);
  await runInstall(made.ctx, { ownerEmail: 'a@example.com' });
  writeFileSync(
    path.join(settingsDir(made), '.env'),
    `MYSITE__PREVIEW_TOKEN=${SECRET}\n${textOf(settingsDir(made), '.env')}`,
  );
  made.out.length = 0;
  made.err.length = 0;
  return { made, instance: await findInstance(made.ctx, 'foliwake') };
}

async function stopped(made) {
  for (const container of made.docker.containers) container.State.Status = 'exited';
  return findInstance(made.ctx, 'foliwake');
}

/** An archive as an engine writes it, as far as this computer reads it: the files about it first, then data. */
async function archiveOf(made, { name = 'prod', version = 2, image, included = {}, env = '' } = {}) {
  const root = mkdtempSync(path.join(made.dir, 'archive-'));
  const settings = path.join(root, '.backup-snapshots', '.instance');
  mkdirSync(settings, { recursive: true });
  const about = { version, madeAt: '2026-12-01T10:00:00.000Z', engine: { version: '0.31.0', build: 'abc' } };
  const manifest = version === 1 ? { version, databases: [] } : { ...about, image: image ?? recorded() };
  writeFileSync(path.join(root, '.backup-snapshots', 'foliwake-backup.json'), JSON.stringify(manifest));
  const compose = await composeFile({ name, traces: 'none', cliVersion: '0.31.0' });
  writeFileSync(path.join(settings, 'compose.yaml'), compose);
  writeFileSync(path.join(settings, '.env'), `${env}OTHER=${SECRET}\n${envBlock(name)}`);
  for (const [file, text] of Object.entries(included)) {
    mkdirSync(path.dirname(path.join(settings, 'include', file)), { recursive: true });
    writeFileSync(path.join(settings, 'include', file), text);
  }
  writeFileSync(path.join(root, 'foliwake.config.json'), 'x'.repeat(3000));
  const about2 = version === 1 ? [] : ['.backup-snapshots/.instance'];
  const files = ['.backup-snapshots/foliwake-backup.json', ...about2, 'foliwake.config.json'];
  const file = path.join(root, `${name}.tar.gz`);
  execFileSync('tar', ['-czf', file, ...files], { cwd: root, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  made.docker.archivedSettings = settings;
  return file;
}

const recorded = () => ({ ref: SERVER, digest: 'ghcr.io/foliwake/foliwake@sha256:recorded' });

const envBlock = (
  name,
) => `# >>> managed by foliwake docker (do not edit inside; \`foliwake docker configure\` rewrites it) >>>
FOLIWAKE_INSTANCE=${name}
FOLIWAKE_IMAGE=${SERVER}
FOLIWAKE_HOST_PORT=8099
FOLIWAKE_PUBLIC_ORIGIN=http://localhost:8099
# <<< managed by foliwake docker <<<
`;

/** The engine of the recorded image, once it is downloaded, knows whole archives. */
const knowRecorded = ({ docker }) => docker.newEngines.add(recorded().digest);

describe('docker backup of a whole instance', () => {
  test("the instance's own engine gets the settings, the image and its digest; the server goes on", async () => {
    const { made, instance } = await installed();
    assert.equal(await runBackup(made.ctx, instance), 0);
    const [helper] = helpers(made);
    assert.equal(helper.args[helper.args.indexOf('data') - 1], OWN_ID);
    assert.equal(valueOf(helper, '--instance'), '/tmp');
    assert.equal(valueOf(helper, '--image'), SERVER);
    assert.equal(valueOf(helper, '--image-digest'), OWN_DIGEST);
    assert.equal(valueOf(helper, '--network'), 'none');
    assert.equal(valueOf(helper, '--user'), '0', 'the settings are private files');
    const [env, compose] = bothFiles(made);
    assert.deepEqual(helper.files, { '/tmp/.env': env, '/tmp/compose.yaml': compose });
    assert.ok(helper.removed);
    assert.equal(made.docker.containers[0].State.Status, 'running');
    assert.match(made.out[0], /^Backed up foliwake, its data and its settings, to /);
    assert.ok(!said(made).includes(SECRET));
  });

  test('the archive and its default folder are private, also when the folder was there', async () => {
    const { made, instance } = await installed();
    const folder = path.join(settingsDir(made), 'backups');
    mkdirSync(folder);
    chmodSync(folder, 0o755);
    let partMode = null;
    const { run } = made.ctx.docker;
    made.ctx.docker.run = async (args, call) => {
      const result = await run(args, call);
      if (args[0] === 'cp' && args[2].endsWith('part')) partMode = statSync(path.dirname(args[2])).mode & 0o777;
      return result;
    };
    await runBackup(made.ctx, instance);
    const [file] = readdirSync(folder);
    assert.equal(statSync(path.join(folder, file)).mode & 0o777, 0o600);
    assert.equal(statSync(folder).mode & 0o777, 0o700);
    assert.equal(partMode, 0o700, 'while it is written, nobody else reaches it');
  });

  test('an older engine: the data alone, and it is said that the settings are missing', async () => {
    const { made, instance } = await installed({ isNew: false });
    assert.equal(await runBackup(made.ctx, instance), 0);
    const [helper] = helpers(made);
    assert.ok(!helper.args.includes('--instance'));
    assert.deepEqual(helper.files, {});
    assert.match(made.err[0], /^The settings of foliwake are NOT in this backup.* engine is older/);
    assert.match(made.out[0], /^Backed up the data of foliwake to /);
  });

  test('settings that are on another computer: the data alone, and it is said', async () => {
    const { made, instance } = await installed();
    rmSync(settingsDir(made), { recursive: true });
    assert.equal(await runBackup(made.ctx, instance, path.join(made.dir, 'b.tar.gz')), 0);
    assert.match(made.err[0], /NOT in this backup.* not on this computer/);
  });

  test('an engine that cannot be asked is a failure, not an older one', async () => {
    const { made, instance } = await installed();
    const { run } = made.ctx.docker;
    made.ctx.docker.run = async (args, call) =>
      args[0] === 'run' ? { code: 125, stdout: '', stderr: 'no space left on device' } : run(args, call);
    await assert.rejects(runBackup(made.ctx, instance), /could not be asked what it can do: no space left/);
    assert.equal(helpers(made).length, 0);
  });

  test('a backup that does not fit is not copied', async () => {
    const { made, instance } = await installed();
    made.docker.sizeOfHelper = 1e18;
    await assert.rejects(runBackup(made.ctx, instance), /does not fit into .* are free\. Nothing was written/);
    assert.deepEqual(readdirSync(path.join(settingsDir(made), 'backups')), []);
    assert.ok(helpers(made).every(({ removed }) => removed));
  });
});

describe('docker backup --include', () => {
  test('each file is mounted read-only at its own path, also one with a comma', async () => {
    const { made, instance } = await installed();
    const file = path.join(made.dir, 'Caddy,file');
    writeFileSync(file, 'proxy');
    assert.equal(await runBackup(made.ctx, instance, undefined, [file]), 0);
    const [helper] = helpers(made);
    const target = `/host${file}`;
    assert.equal(valueOf(helper, '--mount'), `type=bind,"source=${realpathSync(file)}","target=${target}",readonly`);
    assert.equal(valueOf(helper, '--include'), target);
    assert.match(made.out[0], /and the included files/);
  });

  const refusals = {
    'a file that is not there': [{}, 'missing.sql', /there is no such file/],
    'a folder': [{}, '.', /there is no such file/],
    'a database in use': [{}, 'cms.db', /database in use \(cms\.db-wal/],
    'an engine on another computer': [{ engineHost: 'ssh://me@example.com' }, 'cms.sql', /runs elsewhere/],
  };
  for (const [name, [docker, given, message]] of Object.entries(refusals)) {
    test(`refused: ${name}`, async () => {
      const { made, instance } = await installed();
      Object.assign(made.docker, docker);
      for (const file of ['cms.db', 'cms.db-wal', 'cms.sql']) writeFileSync(path.join(made.dir, file), 'x');
      await assert.rejects(runBackup(made.ctx, instance, undefined, [path.join(made.dir, given)]), message);
      assert.equal(helpers(made).length, 0);
    });
  }

  test('refused with an older engine: files that were asked for are not left out in silence', async () => {
    const { made, instance } = await installed({ isNew: false });
    const file = path.join(made.dir, 'Caddyfile');
    writeFileSync(file, 'proxy');
    await assert.rejects(runBackup(made.ctx, instance, undefined, [file]), /--include is not possible .* older/);
    assert.equal(helpers(made).length, 0);
  });
});

describe('the backup of docker update', () => {
  /** Runs an update to a new image; the settings on the disk while the backup ran, and its helper. */
  async function updated({ own, next, ...options }) {
    const { made, instance } = await installed({ isNew: own });
    const before = bothFiles(made);
    made.docker.pullTo = NEXT_ID;
    if (next) made.docker.newEngines.add(NEXT_ID);
    let during = null;
    made.docker.onHelperStart = () => (during = bothFiles(made));
    assert.equal(await runUpdate(made.ctx, instance, `${SERVER}-2`, 'always', options), 0);
    return { made, before, during, helper: helpers(made)[0] };
  }
  const imageOf = ({ args }) => args[args.indexOf('data') - 1];
  const ROLLBACK = `Roll back: foliwake docker update foliwake --image ${OWN_DIGEST}`;

  test('it is made before the new settings are written, by the engine that ran, and names its image', async () => {
    const { made, before, during, helper } = await updated({ own: true, next: true });
    assert.deepEqual(during, before);
    assert.deepEqual(helper.files, { '/tmp/.env': before[0], '/tmp/compose.yaml': before[1] });
    assert.equal(imageOf(helper), OWN_ID);
    assert.equal(valueOf(helper, '--image'), SERVER);
    assert.equal(valueOf(helper, '--image-digest'), OWN_DIGEST);
    assert.match(textOf(settingsDir(made), '.env'), /FOLIWAKE_IMAGE=ghcr\.io\/foliwake\/foliwake:main-2/);
    assert.ok(made.out.some((line) => /^Backed up foliwake, its data and its settings, to .* before the/.test(line)));
    assert.equal(made.out.at(-1), ROLLBACK);
  });

  test('from an older engine: the new one makes it, and the image that ran is still named', async () => {
    const { made, before, helper } = await updated({ own: false, next: true });
    assert.equal(imageOf(helper), NEXT_ID);
    assert.equal(helper.files['/tmp/.env'], before[0]);
    assert.equal(valueOf(helper, '--image'), SERVER);
    assert.equal(valueOf(helper, '--image-digest'), OWN_DIGEST);
    assert.equal(made.out.at(-1), ROLLBACK);
  });

  test('back to an older engine: the one that ran makes it', async () => {
    const { helper } = await updated({ own: true, next: false });
    assert.equal(imageOf(helper), OWN_ID);
    assert.ok(helper.args.includes('--instance'));
  });

  test('between older engines: the data alone, which is said', async () => {
    const { made, helper } = await updated({ own: false, next: false });
    assert.ok(!helper.args.includes('--instance'));
    assert.match(said(made), /NOT in this backup/);
    assert.equal(made.out.at(-1), ROLLBACK);
  });

  test('--no-backup from an older engine: no helper, and no engine is asked', async () => {
    const { made } = await updated({ own: false, next: true, backup: false });
    assert.equal(helpers(made).length, 0);
    assert.ok(!made.docker.calls.some(({ args }) => args[0] === 'run'));
    assert.match(said(made), /No backup was taken \(--no-backup\)/);
    assert.equal(made.out.at(-1), ROLLBACK);
  });

  test('settings that Compose would read differently are refused before the download', async () => {
    const { made, instance } = await installed();
    const before = bothFiles(made);
    made.docker.calls.length = 0;
    made.docker.configOverrides = { FOLIWAKE_IMAGE: 'other' };
    await assert.rejects(runUpdate(made.ctx, instance, `${SERVER}-2`), /does not read FOLIWAKE_IMAGE/);
    assert.ok(!made.docker.calls.some(({ args }) => args[0] === 'pull'));
    assert.deepEqual(bothFiles(made), before);
    assert.deepEqual(besideSettings(made), ['foliwake'], 'the checked copy is gone');
  });
});

describe('docker restore on a computer without the instance', () => {
  async function restored(options, request = {}) {
    const made = context();
    knowRecorded(made);
    const from = await archiveOf(made, options);
    const archive = await openArchive(from);
    const name = await restoreName(made.ctx, undefined, archive);
    const run = async () => runRestore(made.ctx, await findInstance(made.ctx, name), { from, ...request }, archive);
    return { made, name, run };
  }

  test('the name, the image, the settings and a volume from the archive alone; nothing is started', async () => {
    const { made, name, run } = await restored({ included: { 'host/etc/caddy/Caddyfile': 'proxy' } });
    assert.equal(name, 'prod');
    assert.equal(await run(), 0);
    const all = helpers(made);
    assert.equal(all.length, 1, 'the archive is read once');
    assert.equal(all[0].args[all[0].args.indexOf('data') - 1], recorded().digest);
    assert.equal(valueOf(all[0], '-v'), 'prod_data:/data');
    assert.ok(!all[0].args.includes('--replace'));
    const dir = settingsDir(made, 'prod');
    assert.deepEqual(besideSettings(made), ['prod'], 'no staging folder is left');
    assert.match(textOf(dir, '.env'), new RegExp(`OTHER=${SECRET}`));
    assert.equal(textOf(dir, 'include/host/etc/caddy/Caddyfile'), 'proxy');
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.deepEqual(made.docker.containers, []);
    const [volume] = made.docker.volumes;
    assert.equal(volume.Name, 'prod_data');
    assert.equal(volume.Labels['com.docker.compose.project'], 'prod');
    assert.equal(volume.Labels['com.docker.compose.volume'], 'data');
    assert.equal(volume.Labels['dev.foliwake.instance'], 'prod');
    const text = said(made);
    assert.match(text, /Restoring with the image ghcr\.io\/foliwake\/foliwake@sha256:recorded \(the one the backup/);
    assert.match(text, /1\. Check .*\.env[\s\S]*2\. foliwake docker compare prod[\s\S]*3\. foliwake docker start prod/);
    assert.ok(!text.includes(SECRET));
  });

  test('then `docker start` makes the containers from the settings as they are now', async () => {
    const { made, run } = await restored();
    await run();
    const instance = await chooseInstance(made.ctx, undefined, { allowRestored: true });
    const [row] = listLines([summarize(instance)], new Set(['prod'])).slice(1);
    assert.match(row, /not started yet; `foliwake docker start prod`/);
    const env = path.join(settingsDir(made, 'prod'), '.env');
    writeFileSync(env, readFileSync(env, 'utf8').replaceAll('8099', '8111'));
    assert.equal(await startRestored(made.ctx, instance), 0);
    const [server] = made.docker.containers;
    assert.equal(server.NetworkSettings.Ports['8080/tcp'][0].HostPort, '8111');
    assert.equal(made.docker.volumes.length, 1, 'on the restored volume');
  });

  test('`docker install` does not write over an instance that was restored', async () => {
    const { made, run } = await restored();
    await run();
    const before = bothFiles(made, 'prod');
    await assert.rejects(runInstall(made.ctx, { name: 'prod', ownerEmail: 'a@example.com' }), /docker start prod/);
    assert.deepEqual(bothFiles(made, 'prod'), before);
  });

  for (const [when, failure] of Object.entries({
    'the engine refuses the archive': (made) => (made.docker.helperFails = 'The backup is damaged'),
    'the settings cannot be copied out': (made) => (made.docker.archivedSettings = '/nowhere'),
  })) {
    test(`nothing is left when ${when}`, async () => {
      const { made, run } = await restored();
      failure(made);
      await assert.rejects(run());
      assert.deepEqual(made.docker.volumes, []);
      assert.deepEqual(besideSettings(made), []);
      assert.ok(helpers(made).every(({ removed }) => removed));
    });
  }

  test('refused: an archive of the data alone, before anything is made', async () => {
    const made = context();
    const from = await archiveOf(made, { version: 1 });
    const instance = await findInstance(made.ctx, 'prod');
    await assert.rejects(runRestore(made.ctx, instance, { from }), /no Foliwake instance "prod".*no settings for one/);
    assert.deepEqual(made.docker.volumes, []);
  });

  test('refused: another name than that of the archive, and a name that something else has', async () => {
    const { made, run } = await restored();
    const from = await archiveOf(made);
    const other = await findInstance(made.ctx, 'other');
    await assert.rejects(runRestore(made.ctx, other, { from }), /are of the instance prod, not of other/);
    made.docker.addVolume('prod_data', {});
    await assert.rejects(run(), /taken on this Docker engine .*volume prod_data/);
    assert.equal(helpers(made).length, 0);
  });
});

describe('the image of a restore', () => {
  async function restoring(options, request = {}) {
    const made = context();
    const from = await archiveOf(made, options);
    const instance = await findInstance(made.ctx, 'prod');
    return { made, run: () => runRestore(made.ctx, instance, { from, ...request }) };
  }

  test('an engine that does not know the archive is refused, with what to do', async () => {
    const { made, run } = await restoring();
    await assert.rejects(
      run(),
      /is older and does not know archives .* Engine 0\.31\.0 \(build abc\) made this one.*--image/s,
    );
    assert.deepEqual(made.docker.volumes, []);
    assert.equal(helpers(made).length, 0);
  });

  test('--image names a newer one, which is said', async () => {
    const { made, run } = await restoring({}, { image: `${SERVER}-3` });
    made.docker.newEngines.add(`${SERVER}-3`);
    assert.equal(await run(), 0);
    assert.match(said(made), /Restoring with the image \S+:main-3 \(named with --image\)/);
  });

  test('a local build: by its id when this engine has it, else a newer image has to be named', async () => {
    const image = { ref: 'foliwake:mine', digest: OWN_ID };
    const here = await restoring({ image });
    here.made.docker.newEngines.add(OWN_ID);
    assert.equal(await here.run(), 0);
    const elsewhere = await restoring({ image: { ...image, digest: 'sha256:0000' } });
    await assert.rejects(elsewhere.run(), /foliwake:mine, a local build that is not on this engine.*--image/);
  });

  test('a recorded image that is no image name is never given to docker', async () => {
    const { made, run } = await restoring({ image: { ref: null, digest: '--privileged@sha256:0' } });
    await assert.rejects(run(), /--image/);
    assert.ok(!made.docker.calls.some(({ args }) => args.some((arg) => arg.startsWith('--privileged'))));
  });
});

describe('docker restore into an instance that is here', () => {
  async function here(options = {}) {
    const { made } = await installed();
    knowRecorded(made);
    const from = await archiveOf(made, { name: 'foliwake', ...options });
    return { made, from, before: bothFiles(made) };
  }

  test('its data; its settings stay, which is said', async () => {
    const { made, from, before } = await here();
    const instance = await stopped(made);
    assert.equal(await runRestore(made.ctx, instance, { from, replace: true, yes: true }), 0);
    const [helper] = helpers(made);
    assert.equal(helper.args.at(-1), '--replace');
    assert.ok(!helper.args.includes('--settings'));
    assert.deepEqual(bothFiles(made), before);
    assert.match(said(made), /settings in the backup were not used/);
  });

  test('--settings takes those of the archive; they are read and checked before the data is touched', async () => {
    const { made, from } = await here();
    const instance = await stopped(made);
    assert.equal(await runRestore(made.ctx, instance, { from, replace: true, settings: true, yes: true }), 0);
    const [first, second] = helpers(made);
    assert.ok(!first.args.includes('-v') && first.args.includes('--settings'));
    assert.ok(second.args.includes('--replace') && !second.args.includes('--settings'));
    assert.match(textOf(settingsDir(made), '.env'), /OTHER=/);
    assert.match(said(made), /3\. foliwake docker update foliwake/);
  });

  test('when the data cannot be restored, the present settings stay', async () => {
    const { made, from, before } = await here();
    const instance = await stopped(made);
    made.docker.onHelperStart = ({ args }) => {
      if (args.includes('--replace')) made.docker.helperFails = 'no room';
    };
    const request = { from, replace: true, settings: true, yes: true };
    await assert.rejects(runRestore(made.ctx, instance, request), /no room/);
    assert.deepEqual(bothFiles(made), before);
    assert.deepEqual(besideSettings(made), ['foliwake']);
  });

  test('an included file never takes the place of another one', async () => {
    const { made, from } = await here({ included: { 'host/Caddyfile': 'archived' } });
    const present = path.join(settingsDir(made), 'include', 'host', 'Caddyfile');
    mkdirSync(path.dirname(present), { recursive: true });
    writeFileSync(present, 'present');
    const instance = await stopped(made);
    const request = { from, replace: true, settings: true, yes: true };
    await assert.rejects(runRestore(made.ctx, instance, request), /is there already with other content/);
    assert.equal(readFileSync(present, 'utf8'), 'present');
    assert.equal(helpers(made).length, 1, 'the data was not touched');
  });

  for (const state of ['running', 'restarting', 'paused']) {
    test(`refused while it is ${state}, before anything is touched`, async () => {
      const { made, from } = await here();
      for (const container of made.docker.containers) container.State.Status = state;
      const instance = await findInstance(made.ctx, 'foliwake');
      const request = { from, replace: true, settings: true, yes: true };
      await assert.rejects(runRestore(made.ctx, instance, request), /is running: stop it first/);
      assert.equal(helpers(made).length, 0);
    });
  }

  test('--settings needs --yes without a terminal, and the name typed in one', async () => {
    const { made, from, before } = await here();
    const instance = await stopped(made);
    await assert.rejects(runRestore(made.ctx, instance, { from, settings: true }), /`restore --settings` needs --yes/);
    made.ctx.interactive = true;
    made.ctx.asker.text = async () => 'something else';
    assert.equal(await runRestore(made.ctx, instance, { from, settings: true }), 130);
    assert.equal(helpers(made).length, 0);
    assert.deepEqual(bothFiles(made), before);
  });

  test('an archive of the data alone goes on working, with the image of the instance', async () => {
    const { made, from } = await here({ version: 1 });
    const instance = await stopped(made);
    await assert.rejects(runRestore(made.ctx, instance, { from, settings: true }), /holds the data alone/);
    assert.equal(await runRestore(made.ctx, instance, { from, replace: true, yes: true }), 0);
    const [helper] = helpers(made);
    assert.equal(helper.args[helper.args.indexOf('data') - 1], OWN_ID);
    assert.match(made.out[0], /Start it with `foliwake docker start foliwake`/);
  });
});

describe('the backups of an instance that is removed', () => {
  test('they stay, and the instance is restored from one of them', async () => {
    const { made, instance } = await installed();
    await runBackup(made.ctx, instance);
    const folder = path.join(settingsDir(made), 'backups');
    const [backup] = readdirSync(folder);
    assert.equal(await runRemove(made.ctx, instance, { deleteData: true, yes: true }), 0);
    assert.deepEqual(readdirSync(settingsDir(made)), ['backups']);
    assert.deepEqual(readdirSync(folder), [backup]);
    assert.ok(made.out.at(-1).includes(folder));
    knowRecorded(made);
    const from = await archiveOf(made, { name: 'foliwake' });
    assert.equal(await runRestore(made.ctx, await findInstance(made.ctx, 'foliwake'), { from }), 0);
    assert.deepEqual(readdirSync(settingsDir(made)).sort(), ['.env', 'backups', 'compose.yaml']);
  });

  test('an install beside them that fails removes its settings, not the backups', async () => {
    const { made, instance } = await installed();
    await runBackup(made.ctx, instance);
    await runRemove(made.ctx, instance, { deleteData: true, yes: true });
    made.docker.pullFails = 'no network';
    await assert.rejects(runInstall(made.ctx, { ownerEmail: 'a@example.com' }), /no network/);
    assert.deepEqual(readdirSync(settingsDir(made)), ['backups']);
  });
});

describe('docker compare', () => {
  const callsOf = (made) => made.docker.calls.map(({ args }) => args.join(' '));

  test('in a running server, beside it', async () => {
    const { made, instance } = await installed();
    assert.equal(await runCompare(made.ctx, instance), 0);
    assert.deepEqual(made.out, ['mytest live: the same, r1']);
    assert.ok(callsOf(made).some((call) => /^exec \S+ foliwake data compare$/.test(call)));
  });

  test('restored and not started: with its settings, starting nothing; a difference is exit 1', async () => {
    const made = context();
    knowRecorded(made);
    made.docker.newEngines.add(OWN_ID);
    await runRestore(made.ctx, await findInstance(made.ctx, 'prod'), { from: await archiveOf(made) });
    made.docker.compared = { code: 1, stdout: 'mytest live: the bucket is NEWER', stderr: 'compose noise' };
    made.out.length = 0;
    assert.equal(await runCompare(made.ctx, await findInstance(made.ctx, 'prod')), 1);
    assert.deepEqual(made.out, ['mytest live: the bucket is NEWER']);
    const calls = callsOf(made);
    assert.ok(calls.some((call) => / run --rm --no-deps -T --name \S+ foliwake data compare$/.test(call)));
    assert.ok(calls.at(-1).endsWith(' down'), 'the network that Compose made for it goes');
    assert.equal(made.docker.volumes.length, 1);
    assert.deepEqual(made.docker.containers, []);
  });

  test('an older engine is refused, and a failure without an answer is one', async () => {
    const older = await installed({ isNew: false });
    await assert.rejects(runCompare(older.made.ctx, older.instance), /foliwake:main\) is older and cannot compare/);
    const failing = await installed();
    failing.made.docker.compared = { code: 1, stdout: '', stderr: 'no such folder' };
    await assert.rejects(runCompare(failing.made.ctx, failing.instance), /The comparison failed: no such folder/);
  });
});

describe('the head of an archive', () => {
  test('is read from its beginning alone, also with a long file before the settings', async () => {
    const made = context();
    const file = await archiveOf(made);
    const whole = readFileSync(file);
    const head = await readArchiveHead(file);
    assert.deepEqual([head.version, head.instance, head.engine], [2, 'prod', '0.31.0 (build abc)']);
    writeFileSync(file, whole.subarray(0, whole.length - 20));
    assert.equal((await readArchiveHead(file)).instance, 'prod');
  });

  test('something else has none', async () => {
    const made = context();
    const file = path.join(made.dir, 'x.tar.gz');
    writeFileSync(file, 'not an archive');
    assert.equal(await readArchiveHead(file), null);
    assert.ok(existsSync(file));
  });
});
