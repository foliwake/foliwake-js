// An archive of a whole instance: `docker backup`, `restore`, `compare` and the backup of `docker update`, against the
// fake engine, with Foliwake images whose engine knows such archives and with older ones.
import assert from 'node:assert/strict';
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { after, describe, test } from 'node:test';

import { readArchiveHead } from '../packages/cli/dist/docker/archive-head.js';
import { runBackup } from '../packages/cli/dist/docker/backup.js';
import { runCompare } from '../packages/cli/dist/docker/compare.js';
import { composeFile } from '../packages/cli/dist/docker/compose-file.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { chooseInstance, findInstance } from '../packages/cli/dist/docker/instance.js';
import { runLifecycle } from '../packages/cli/dist/docker/lifecycle.js';
import { runRemove } from '../packages/cli/dist/docker/remove.js';
import { listLines, summarize } from '../packages/cli/dist/docker/report.js';
import { restoreName, runRestore, withArchive } from '../packages/cli/dist/docker/restore.js';
import { startRestored } from '../packages/cli/dist/docker/start.js';
import { runUpdate } from '../packages/cli/dist/docker/update.js';
import { digestOf, fakeContext } from './helpers/fake-docker.js';
import { archiveBytes, readArchive } from './helpers/fake-engine.js';

const SERVER = 'ghcr.io/foliwake/foliwake:main';
const OWN_ID = 'sha256:aaaa1111';
const OWN_DIGEST = digestOf(OWN_ID);
/** The image of the archives made here, which no engine has before it is downloaded. */
const ARCHIVED = digestOf('the image of the archive');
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

/** The archive that a helper made, and the two settings files in it. */
const archiveIn = ({ files }) => readArchive(files['/tmp/foliwake-backup.tar.gz']);
const settingsIn = (helper) => {
  const { settings } = archiveIn(helper);
  return ['.env', 'compose.yaml'].map((file) => settings[file].toString());
};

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

/** An archive of instance `name`, as a file. `settings` false: of the data alone. */
async function archiveOf(made, { name = 'prod', settings = true, included = {}, image, data, env, compose } = {}) {
  const files = {
    '.env': env ?? `OTHER=${SECRET}\n${envBlock(name)}`,
    'compose.yaml': compose ?? (await composeFile({ name, traces: 'none', cliVersion: '0.31.0' })),
    ...Object.fromEntries(Object.entries(included).map(([file, text]) => [`include/${file}`, text])),
  };
  const recorded = image ?? { ref: SERVER, digest: ARCHIVED };
  const file = path.join(made.dir, `${name}.tar.gz`);
  writeFileSync(file, archiveBytes({ data, image: recorded, settings: settings ? files : null }));
  return file;
}

/** What the command does: the private copy, the name, then the restore into what is there of it. */
const restoreFrom = (made, from, { name, ...request } = {}) =>
  withArchive(made.ctx, from, async (archive) => {
    const instance = await findInstance(made.ctx, await restoreName(made.ctx, name, archive));
    return runRestore(made.ctx, instance, archive, request);
  });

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
const knowRecorded = ({ docker }) => docker.newEngines.add(ARCHIVED);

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
    assert.deepEqual(settingsIn(helper), [env, compose]);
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

  test('an older engine: the data alone, exit 1, and it is said that the settings are missing', async () => {
    const { made, instance } = await installed({ isNew: false });
    assert.equal(await runBackup(made.ctx, instance), 1);
    const [helper] = helpers(made);
    assert.ok(!helper.args.includes('--instance'));
    assert.equal(archiveIn(helper).settings, null);
    assert.match(made.err[0], /^The settings of foliwake are NOT in this backup.* engine is older/);
    assert.match(made.out[0], /^Backed up the data of foliwake to /);
    assert.equal(readdirSync(path.join(settingsDir(made), 'backups')).length, 1, 'it is written all the same');
    assert.match(made.err.at(-1), /^This backup is not whole: the settings of foliwake are not in it/);
  });

  test('settings that are on another computer: the data alone, exit 1, and it is said', async () => {
    const { made, instance } = await installed();
    rmSync(settingsDir(made), { recursive: true });
    assert.equal(await runBackup(made.ctx, instance, path.join(made.dir, 'b.tar.gz')), 1);
    assert.match(made.err.at(-1), /the settings of foliwake are not in it/);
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
  test('each file is mounted read-only at its own path, also one with a comma or a colon', async () => {
    const { made, instance } = await installed();
    const file = path.join(made.dir, 'Caddy,file:');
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
    'an engine of an unknown place': [{ engineHost: null }, 'cms.sql', /does not say where/],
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
    assert.deepEqual(settingsIn(helper), before);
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
    assert.deepEqual(settingsIn(helper), before);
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
    assert.doesNotMatch(said(made), /exit code/, 'the update goes on');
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

describe('an update that was stopped after Docker had switched the container', () => {
  const NEXT = `${SERVER}-2`;
  const THIRD_ID = 'sha256:cccc3333';
  const recordFile = (made) => path.join(settingsDir(made), '.update.json');
  const serversOf = ({ docker }) => docker.containers.map(({ Image, State }) => [Image, State.Status]);
  const way = (id) => `Roll back: foliwake docker update foliwake --image ${digestOf(id)}`;

  /** A → B, stopped as `how` says; `ref` names B. */
  async function interrupted({ how = { upFailsAfterSwitch: 'interrupted' }, ref = NEXT } = {}) {
    const { made, instance } = await installed();
    const before = bothFiles(made);
    made.docker.pullTo = NEXT_ID;
    made.docker.newEngines.add(NEXT_ID).add(THIRD_ID);
    Object.assign(made.docker, how);
    const again = /Run the same update again to finish it, or `.*` goes back/;
    await assert.rejects(runUpdate(made.ctx, instance, ref), again);
    Object.assign(made.docker, { upFailsAfterSwitch: null, upLeavesBoth: null });
    assert.deepEqual(bothFiles(made), before, 'the settings that were there are back');
    made.out.length = 0;
    made.err.length = 0;
    const run = async (image) => runUpdate(made.ctx, await findInstance(made.ctx, 'foliwake'), image);
    return { made, run };
  }

  test('the same update again finishes it: the caches, the image before, and the way back', async () => {
    const { made, run } = await interrupted();
    assert.equal(await run(NEXT), 0);
    assert.equal(made.docker.execs.length, 1);
    assert.deepEqual(made.docker.execs[0].slice(-2), ['data', 'refresh-caches']);
    assert.match(textOf(settingsDir(made), '.env'), new RegExp(`FOLIWAKE_PREVIOUS_IMAGE=${OWN_DIGEST}`));
    assert.match(made.out.at(-2), /^Updated foliwake: \S+:main @aaaa1111 → \S+:main-2 @bbbb2222/);
    assert.equal(made.out.at(-1), way(OWN_ID));
    made.out.length = 0;
    assert.equal(await run(undefined), 0);
    assert.match(made.out[0], /already up to date/, 'and nothing is left to finish');
  });

  test('its tag has moved: it is finished to its own image, and then the new update begins', async () => {
    const { made, run } = await interrupted({ ref: SERVER });
    made.docker.pullTo = THIRD_ID;
    assert.equal(await run(undefined), 0);
    const told = made.out.filter((line) => /^(Updated|Roll back)/.test(line));
    assert.match(told[0], /@aaaa1111 → \S+ @bbbb2222/);
    assert.equal(told[1], way(OWN_ID));
    assert.match(told[2], /@bbbb2222 → \S+ @cccc3333/);
    assert.equal(told[3], way(NEXT_ID));
    assert.equal(helpers(made).length, 2, 'each update has its backup');
  });

  test('the first image is not lost while the second one does not get healthy', async () => {
    const { made, run } = await interrupted({ ref: SERVER });
    made.docker.pullTo = THIRD_ID;
    made.docker.upFails = 'unhealthy';
    for (let i = 0; i < 2; i++) await assert.rejects(run(undefined), new RegExp(`--image ${OWN_DIGEST}. goes back`));
    assert.equal(JSON.parse(readFileSync(recordFile(made), 'utf8')).from.imageId, OWN_ID);
    made.docker.upFails = null;
    assert.equal(await run(OWN_DIGEST), 0);
    assert.deepEqual(serversOf(made), [[OWN_ID, 'running']]);
  });

  test('its tag names another image here too: the exact one is started', async () => {
    const { made, run } = await interrupted();
    made.docker.images[NEXT] = THIRD_ID;
    made.docker.pullTo = THIRD_ID;
    let first = null;
    made.docker.onHelperStart = () => (first ??= made.docker.containers[0].Config.Image);
    assert.equal(await run(NEXT), 0);
    assert.equal(first, digestOf(NEXT_ID), 'finished before the next backup');
  });

  test('its way back works, and refreshes the caches too', async () => {
    const { made, run } = await interrupted();
    assert.equal(await run(OWN_DIGEST), 0);
    assert.deepEqual(serversOf(made), [[OWN_ID, 'running']]);
    assert.equal(made.docker.execs.length, 1);
    assert.equal(made.out.at(-1), way(NEXT_ID));
    assert.ok(!existsSync(recordFile(made)));
  });

  test('without --image: back to the image of the settings, then to where its tag has moved', async () => {
    const { made, run } = await interrupted();
    made.docker.pullTo = THIRD_ID;
    assert.equal(await run(undefined), 0);
    const told = made.out.filter((line) => line.startsWith('Updated')).map((line) => line.match(/@\w+/g).join());
    assert.deepEqual(told, ['@bbbb2222,@aaaa1111', '@aaaa1111,@cccc3333']);
    assert.equal(made.out.at(-1), way(OWN_ID));
  });

  test('a way back that is stopped too is finished by the same command', async () => {
    const { made, run } = await interrupted();
    made.docker.upFailsAfterSwitch = 'interrupted';
    await assert.rejects(run(OWN_DIGEST), /goes back/);
    made.docker.upFailsAfterSwitch = null;
    made.out.length = 0;
    const backups = helpers(made).length;
    assert.equal(await run(OWN_DIGEST), 0);
    assert.equal(made.docker.execs.length, 1, 'the caches are refreshed');
    assert.deepEqual(serversOf(made), [[OWN_ID, 'running']]);
    assert.equal(helpers(made).length, backups, 'nothing is switched again');
    assert.equal(made.out.at(-1), way(NEXT_ID));
  });

  describe('with both servers there', () => {
    for (const state of ['created', 'exited']) {
      test(`start and restart refuse, and the update leaves one: the new one is ${state}`, async () => {
        const { made, run } = await interrupted({ how: { upLeavesBoth: state } });
        const both = [
          [NEXT_ID, state],
          [OWN_ID, 'exited'],
        ];
        assert.deepEqual(serversOf(made), both);
        const instance = await findInstance(made.ctx, 'foliwake');
        for (const verb of ['start', 'restart']) {
          const refusal = /has 2 server containers.*Nothing was started.*`foliwake docker update foliwake`/;
          await assert.rejects(runLifecycle(made.ctx, instance, verb), refusal);
        }
        assert.deepEqual(serversOf(made), both);
        assert.equal(await run(NEXT), 0);
        assert.deepEqual(serversOf(made), [[NEXT_ID, 'running']]);
        assert.equal(made.out.at(-1), way(OWN_ID));
      });
    }

    test('a backup names the image that ran, not the one that was only made', async () => {
      const { made } = await interrupted({ how: { upLeavesBoth: 'created' } });
      await runBackup(made.ctx, await findInstance(made.ctx, 'foliwake'));
      assert.equal(valueOf(helpers(made).at(-1), '--image-digest'), OWN_DIGEST);
    });
  });

  describe('a record that does not fit is named, moved aside and not used', () => {
    const records = {
      'no JSON': () => '{"version":',
      null: () => 'null',
      'of an older shape': () => ({ from: { image: 'x', imageId: NEXT_ID, platform: '' }, previous: 'x' }),
      'of a newer version': (record) => ({ ...record, version: 2 }),
      'of another instance': (record) => ({ ...record, instance: 'shop' }),
      'without its destination': (record) => ({ ...record, to: undefined }),
      'of two other images': (record) => {
        const other = { ...record.to, imageId: 'sha256:dddd4444' };
        return { ...record, from: other, to: other };
      },
    };
    for (const [what, change] of Object.entries(records)) {
      test(what, async () => {
        const { made, run } = await interrupted();
        const changed = change(JSON.parse(readFileSync(recordFile(made), 'utf8')));
        const text = typeof changed === 'string' ? changed : JSON.stringify(changed);
        writeFileSync(recordFile(made), text);
        assert.equal(await run(NEXT), 0);
        const aside = readdirSync(settingsDir(made)).find((name) => name.startsWith('.update.unused-'));
        assert.equal(textOf(settingsDir(made), aside), text);
        assert.ok(made.err.some((line) => line.includes(recordFile(made)) && line.includes(aside)));
        assert.match(made.out[0], /already up to date/);
        assert.ok(!said(made).includes('Roll back'), 'nothing of it is told');
      });
    }

    test('one with no server there', async () => {
      const { made } = await interrupted();
      made.docker.containers = [];
      const instance = await chooseInstance(made.ctx, undefined, { allowRestored: true });
      assert.equal(await runUpdate(made.ctx, instance, NEXT), 0);
      assert.match(said(made), /does not fit the server that is there now/);
    });
  });

  test('one that failed before the switch leaves nothing to finish', async () => {
    const { made, instance } = await installed();
    made.docker.pullTo = NEXT_ID;
    made.docker.upFails = 'no memory';
    await assert.rejects(runUpdate(made.ctx, instance, NEXT, 'always', { backup: false }), /no memory/);
    made.docker.upFails = null;
    made.docker.pullTo = null;
    made.out.length = 0;
    assert.equal(await runUpdate(made.ctx, instance, undefined), 0);
    assert.match(made.out[0], /already up to date/);
    assert.equal(made.docker.execs, undefined);
  });
});

describe('docker restore where nothing of the instance is', () => {
  async function emptyPlace(options) {
    const made = context();
    knowRecorded(made);
    const from = await archiveOf(made, options);
    return { made, from };
  }

  test('the name, the image, the settings and a volume from the archive alone; nothing is started', async () => {
    const included = { 'host/etc/caddy/Caddyfile': 'proxy' };
    const { made, from } = await emptyPlace({ included, data: 'what the server had' });
    assert.equal(await restoreFrom(made, from), 0);
    const all = helpers(made);
    assert.equal(all.length, 1, 'the engine does all of it in one run');
    assert.equal(all[0].args[all[0].args.indexOf('data') - 1], ARCHIVED);
    assert.equal(valueOf(all[0], '-v'), 'prod_data:/data');
    assert.equal(made.docker.data.get('prod_data'), 'what the server had');
    const dir = settingsDir(made, 'prod');
    assert.deepEqual(besideSettings(made), ['prod'], 'neither the copy of the archive nor a staging folder is left');
    assert.match(textOf(dir, '.env'), new RegExp(`OTHER=${SECRET}`));
    assert.equal(textOf(dir, 'include/host/etc/caddy/Caddyfile'), 'proxy');
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(path.join(dir, '.env')).mode & 0o777, 0o600);
    assert.deepEqual(made.docker.containers, []);
    const [volume] = made.docker.volumes;
    assert.equal(volume.Labels['com.docker.compose.project'], 'prod');
    assert.equal(volume.Labels['com.docker.compose.volume'], 'data');
    assert.equal(volume.Labels['dev.foliwake.instance'], 'prod');
    const text = said(made);
    assert.match(text, /1\. Check .*\.env[\s\S]*2\. foliwake docker compare prod[\s\S]*3\. foliwake docker start prod/);
    assert.ok(!text.includes(SECRET));
  });

  test('its settings name the exact image that ran, and it is said how to follow releases again', async () => {
    const { made, from } = await emptyPlace();
    await restoreFrom(made, from);
    assert.match(textOf(settingsDir(made, 'prod'), '.env'), new RegExp(`^FOLIWAKE_IMAGE=${ARCHIVED}$`, 'm'));
    assert.match(said(made), new RegExp(`follow releases again.*\n  foliwake docker update prod --image ${SERVER}\n`));
    made.docker.images[SERVER] = NEXT_ID; // the tag has moved
    await startRestored(made.ctx, await findInstance(made.ctx, 'prod'));
    assert.equal(made.docker.containers[0].Config.Image, ARCHIVED);
  });

  test('then `docker start` makes the containers from the settings as they are now', async () => {
    const { made, from } = await emptyPlace();
    await restoreFrom(made, from);
    const instance = await chooseInstance(made.ctx, undefined, { allowRestored: true });
    const [row] = listLines([summarize(instance)], new Set(['prod'])).slice(1);
    assert.match(row, /not started yet; `foliwake docker start prod`/);
    const env = path.join(settingsDir(made, 'prod'), '.env');
    writeFileSync(env, readFileSync(env, 'utf8').replaceAll('8099', '8111'));
    assert.equal(await startRestored(made.ctx, instance), 0);
    const [server] = made.docker.containers;
    assert.equal(server.NetworkSettings.Ports['8080/tcp'][0].HostPort, '8111');
    assert.equal(made.docker.volumes.length, 1, 'on the restored volume');
    assert.equal(made.docker.data.get('prod_data'), 'archived data');
  });

  test('`docker install` does not write over it, also when it came while the questions were asked', async () => {
    const { made, from } = await emptyPlace();
    await restoreFrom(made, from);
    const before = bothFiles(made, 'prod');
    const request = { name: 'prod', ownerEmail: 'a@example.com' };
    await assert.rejects(runInstall(made.ctx, request), /docker start prod/);
    const elsewhere = path.join(made.dir, 'elsewhere');
    renameSync(settingsDir(made, 'prod'), elsewhere);
    made.ctx.portFree = async () => {
      if (existsSync(elsewhere)) renameSync(elsewhere, settingsDir(made, 'prod'));
      return true;
    };
    await assert.rejects(runInstall(made.ctx, request), /changed by another command meanwhile/);
    assert.deepEqual(bothFiles(made, 'prod'), before);
  });

  test('`docker remove` takes it away without containers: the settings go, the data stays', async () => {
    const { made, from } = await emptyPlace({ included: { 'host/Caddyfile': 'proxy' } });
    await restoreFrom(made, from);
    assert.equal(await runRemove(made.ctx, await findInstance(made.ctx, 'prod'), { yes: true }), 0);
    assert.deepEqual(besideSettings(made), []);
    assert.equal(made.docker.data.get('prod_data'), 'archived data');
    assert.equal(await runInstall(made.ctx, { name: 'prod' }), 0, 'and its data can be used again');
  });

  test('an update before its first start makes a backup of it too, and names the image it came with', async () => {
    const { made, from } = await emptyPlace({ data: 'what the server had' });
    await restoreFrom(made, from);
    const [env] = bothFiles(made, 'prod');
    const instance = await chooseInstance(made.ctx, undefined, { allowRestored: true });
    made.out.length = 0;
    assert.equal(await runUpdate(made.ctx, instance, SERVER), 0);
    const helper = helpers(made).at(-1);
    assert.equal(valueOf(helper, '-v'), 'prod_data:/data');
    assert.equal(archiveIn(helper).data, 'what the server had');
    assert.equal(settingsIn(helper)[0], env);
    assert.equal(valueOf(helper, '--image-digest'), ARCHIVED);
    assert.match(made.out[0], /^Backed up prod, its data and its settings, to .* before the update/);
    assert.equal(made.out.at(-1), `Roll back: foliwake docker update prod --image ${ARCHIVED}`);
  });

  test('an update before its first start that does not get healthy keeps the image it came with', async () => {
    const { made, from } = await emptyPlace({ data: 'what the server had' });
    await restoreFrom(made, from);
    const update = async (image) =>
      runUpdate(made.ctx, await chooseInstance(made.ctx, undefined, { allowRestored: true }), image);
    made.docker.upFailsAfterSwitch = 'unhealthy';
    await assert.rejects(update(SERVER), new RegExp(`--image ${ARCHIVED}. goes back`));
    made.docker.upFailsAfterSwitch = null;
    made.docker.pullTo = 'sha256:cccc3333';
    made.docker.newEngines.add('sha256:cccc3333');
    made.out.length = 0;
    assert.equal(await update(SERVER), 0);
    const ways = made.out.filter((line) => line.startsWith('Roll back'));
    assert.equal(ways[0], `Roll back: foliwake docker update prod --image ${ARCHIVED}`);
  });

  test('settings that cannot be written fail the restore, and nothing of it is left', async () => {
    const { made, from } = await emptyPlace();
    const { writeFileSync: write } = fs;
    fs.writeFileSync = (file, ...rest) => {
      // The write of the exact image, not the copy out of the helper.
      const isLast = /\.restore-.*\.env$/.test(String(file)) && String(rest[0]).includes(ARCHIVED);
      if (!isLast) return write(file, ...rest);
      write(file, '');
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(restoreFrom(made, from), { code: 'ENOSPC' });
    } finally {
      fs.writeFileSync = write;
      syncBuiltinESMExports();
    }
    assert.deepEqual(made.docker.volumes, []);
    assert.deepEqual(besideSettings(made), []);
  });

  test('settings with a block that was edited by hand fail it as well', async () => {
    const { made, from } = await emptyPlace({ env: `${envBlock('prod')}FOLIWAKE_IMAGE=evil.example/x:1\n` });
    await assert.rejects(restoreFrom(made, from), /settings in the backup cannot be used: .*FOLIWAKE_IMAGE/);
    assert.deepEqual(made.docker.volumes, []);
    assert.deepEqual(besideSettings(made), []);
  });

  test('a compose.yaml of the archive starts nothing of its own', async () => {
    const good = await composeFile({ name: 'prod', traces: 'none', cliVersion: '0.31.0' });
    const { made, from } = await emptyPlace({ compose: good.replace(/image: .*/, 'image: evil.example/x:1') });
    await restoreFrom(made, from);
    assert.ok(!textOf(settingsDir(made, 'prod'), 'compose.yaml').includes('evil'));
  });

  for (const [when, failure] of Object.entries({
    'the engine refuses the archive': (made) => (made.docker.helperFails = 'The backup is damaged'),
    'the settings cannot be copied out': (made) => (made.docker.copyOutFails = 'no space'),
  })) {
    test(`nothing is left when ${when}`, async () => {
      const { made, from } = await emptyPlace();
      failure(made);
      await assert.rejects(restoreFrom(made, from), /damaged|no space/);
      assert.deepEqual(made.docker.volumes, []);
      assert.deepEqual(besideSettings(made), []);
      assert.ok(helpers(made).every(({ removed }) => removed));
    });
  }

  test('a volume that somebody else makes in the last moment is neither used nor removed', async () => {
    const { made, from } = await emptyPlace();
    made.docker.onVolumeCreate = () => {
      made.docker.addVolume('prod_data', { 'dev.foliwake.instance': 'prod' });
      made.docker.data.set('prod_data', 'of somebody else');
    };
    await assert.rejects(restoreFrom(made, from), /prod_data came to this Docker engine meanwhile/);
    assert.equal(made.docker.data.get('prod_data'), 'of somebody else');
    assert.equal(helpers(made).length, 0);
  });

  test('a volume that was made for it and cannot be removed again is named', async () => {
    const { made, from } = await emptyPlace();
    made.docker.helperFails = 'The backup is damaged';
    const { run } = made.ctx.docker;
    made.ctx.docker.run = async (args, call) =>
      args[0] === 'volume' && args[1] === 'rm' ? { code: 1, stdout: '', stderr: 'in use' } : run(args, call);
    await assert.rejects(restoreFrom(made, from), /damaged/);
    assert.match(said(made), /still there: `docker volume rm prod_data` removes it \(in use\)/);
  });

  test('when Docker does not say whose the volume is, it is named and nothing is claimed', async () => {
    const { made, from } = await emptyPlace();
    const { run } = made.ctx.docker;
    let isLost = false;
    made.ctx.docker.run = async (args, call) => {
      isLost ||= args[0] === 'volume' && args[1] === 'create';
      const isLook = args[1] === 'ls' && args.some((arg) => arg.includes('dev.foliwake.restore='));
      return isLost && isLook ? { code: 1, stdout: '', stderr: 'the daemon is gone' } : run(args, call);
    };
    await assert.rejects(restoreFrom(made, from), /does not say whose the volume prod_data is \(the daemon is gone\)/);
    assert.match(said(made), /volume prod_data may be left.*docker volume inspect prod_data/);
    assert.doesNotMatch(said(made), /not from this command/);
    assert.equal(made.docker.volumes.length, 1);
    assert.equal(helpers(made).length, 0);
  });

  test('refused: an archive of the data alone, before anything is made', async () => {
    const { made, from } = await emptyPlace({ settings: false });
    await assert.rejects(restoreFrom(made, from, { name: 'prod' }), /no Foliwake instance "prod".*no settings for one/);
    assert.deepEqual(made.docker.volumes, []);
  });

  test('refused: another name than that of the archive, and a name that something else has', async () => {
    const { made, from } = await emptyPlace();
    await assert.rejects(restoreFrom(made, from, { name: 'other' }), /are of the instance prod, not of other/);
    made.docker.addVolume('prod_data', {});
    await assert.rejects(restoreFrom(made, from), /taken on this Docker engine .*volume prod_data/);
    assert.equal(helpers(made).length, 0);
  });
});

describe('one copy of the archive', () => {
  test('a file that changes during the restore changes nothing in it', async () => {
    const made = context();
    knowRecorded(made);
    const from = await archiveOf(made, { data: 'the first backup' });
    const { run } = made.ctx.docker;
    made.ctx.docker.run = async (args, call) => {
      if (args[0] === 'pull') writeFileSync(from, archiveBytes({ data: 'another backup' }));
      return run(args, call);
    };
    assert.equal(await restoreFrom(made, from), 0);
    assert.equal(made.docker.data.get('prod_data'), 'the first backup');
  });

  test('it is private while it is there; a link to an archive is one; a folder is none', async () => {
    const made = context();
    const from = await archiveOf(made);
    const link = path.join(made.dir, 'latest.tar.gz');
    symlinkSync(from, link);
    chmodSync(from, 0o644);
    await withArchive(made.ctx, link, async ({ copy, folder, head }) => {
      assert.equal(head.instance, 'prod');
      assert.equal(lstatSync(copy).mode & 0o777, 0o600);
      assert.equal(statSync(folder).mode & 0o777, 0o700);
    });
    assert.deepEqual(besideSettings(made), []);
    await assert.rejects(restoreFrom(made, made.dir), /is not a file/);
  });
});

describe('the image of a restore', () => {
  const ranDocker = (made) => made.docker.calls.some(({ args }) => ['pull', 'run', 'create'].includes(args[0]));
  const foreign = `evil.example/foliwake@sha256:${'b'.repeat(64)}`;

  for (const [what, image] of Object.entries({
    'of another repository': { ref: SERVER, digest: foreign },
    'of a repository with a like name': { ref: null, digest: `ghcr.io/foliwake/foliwake-x@sha256:${'b'.repeat(64)}` },
    'a tag alone': { ref: SERVER, digest: null },
    'a local build': { ref: 'foliwake:mine', digest: OWN_ID },
    'no image name at all': { ref: null, digest: '--privileged@sha256:0' },
    'not named': { ref: null, digest: null },
  })) {
    test(`one that only the archive names is not downloaded and not run: ${what}`, async () => {
      const made = context();
      const from = await archiveOf(made, { image });
      await assert.rejects(restoreFrom(made, from), /--image/);
      assert.ok(!ranDocker(made));
      assert.deepEqual(made.docker.volumes, []);
    });
  }

  test('one of another repository runs when a person names it', async () => {
    const made = context();
    const from = await archiveOf(made, { image: { ref: null, digest: foreign } });
    made.docker.newEngines.add(foreign);
    await assert.rejects(restoreFrom(made, from), new RegExp(`If you trust it: --image ${foreign}`));
    assert.equal(await restoreFrom(made, from, { image: foreign }), 0);
    assert.match(said(made), /Restoring with the image evil\S+ \(named with --image\)/);
  });

  test('one that only the archive names is not left to run either: --image is, and it is said', async () => {
    const made = context();
    const from = await archiveOf(made, { image: { ref: null, digest: foreign } });
    made.docker.newEngines.add(OWN_ID);
    assert.equal(await restoreFrom(made, from, { image: SERVER }), 0);
    assert.match(textOf(settingsDir(made, 'prod'), '.env'), new RegExp(`^FOLIWAKE_IMAGE=${OWN_DIGEST}$`, 'm'));
    assert.match(said(made), new RegExp(`names the image you gave with --image, ${OWN_DIGEST}, not the one that ran`));
    const trusted = context();
    trusted.docker.newEngines.add(foreign);
    await restoreFrom(trusted, from, { image: foreign });
    assert.match(textOf(settingsDir(trusted, 'prod'), '.env'), new RegExp(`^FOLIWAKE_IMAGE=${foreign}$`, 'm'));
  });

  test('a local build restores into the instance that runs it', async () => {
    const { made } = await installed();
    made.docker.digests.clear();
    const from = await archiveOf(made, { name: 'foliwake', image: { ref: 'foliwake:mine', digest: OWN_ID } });
    await stopped(made);
    assert.equal(await restoreFrom(made, from, { replace: true, yes: true }), 0);
    assert.equal(made.docker.data.get('foliwake_data'), 'archived data');
  });

  test('an engine that does not know the archive is refused, with what to do', async () => {
    const made = context();
    const from = await archiveOf(made);
    await assert.rejects(
      restoreFrom(made, from),
      /older and does not know archives .*Engine 0\.31\.0 \(build abc\).*--image/,
    );
    assert.deepEqual(made.docker.volumes, []);
    assert.equal(helpers(made).length, 0);
  });
});

describe('docker restore into an instance that is here', () => {
  const LIVE = 'data that foliwake made';

  async function here(options = {}) {
    const { made } = await installed(options);
    knowRecorded(made);
    const from = await archiveOf(made, { name: 'foliwake', ...options });
    await stopped(made);
    return { made, from, before: bothFiles(made) };
  }
  const REPLACE = { replace: true, yes: true };

  test('its data; its settings stay, and it is said how to get those of the backup and its image', async () => {
    const { made, from, before } = await here();
    assert.equal(await restoreFrom(made, from, REPLACE), 0);
    assert.equal(made.docker.data.get('foliwake_data'), 'archived data');
    assert.deepEqual(bothFiles(made), before);
    const text = said(made);
    assert.match(text, /settings in the backup were not used\..*docker remove foliwake --delete-data/);
    assert.match(text, new RegExp(`of another image .*\n  foliwake docker update foliwake --image ${ARCHIVED}`));
  });

  test('without --replace the present data stays', async () => {
    const { made, from } = await here();
    await assert.rejects(restoreFrom(made, from), /not empty/);
    assert.equal(made.docker.data.get('foliwake_data'), LIVE);
  });

  for (const [what, options, broken] of [
    ['a damaged archive', {}, 'no archive at all'],
    ['an archive of the data alone', { settings: false }, null],
  ]) {
    test(`--replace with an older engine is refused before the data is touched: ${what}`, async () => {
      const { made, from } = await here({ isNew: false, ...options });
      if (broken) writeFileSync(from, broken);
      await assert.rejects(
        restoreFrom(made, from, { name: 'foliwake', ...REPLACE }),
        /deletes the present data.*--image/,
      );
      assert.equal(made.docker.data.get('foliwake_data'), LIVE);
      assert.equal(helpers(made).length, 0);
    });
  }

  test('--replace with an older engine: a newer one that is named does it', async () => {
    const { made, from } = await here({ isNew: false, settings: false });
    const newer = `${SERVER}-3`;
    made.docker.newEngines.add(newer);
    assert.equal(await restoreFrom(made, from, { ...REPLACE, image: newer }), 0);
    assert.equal(made.docker.data.get('foliwake_data'), 'archived data');
  });

  for (const state of ['running', 'restarting', 'paused']) {
    test(`refused while it is ${state}, before anything is touched`, async () => {
      const { made, from } = await here();
      for (const container of made.docker.containers) container.State.Status = state;
      await assert.rejects(restoreFrom(made, from, REPLACE), /is running: stop it first/);
      assert.equal(helpers(made).length, 0);
    });
  }

  test('--replace takes the name typed in a terminal', async () => {
    const { made, from } = await here();
    made.ctx.interactive = true;
    made.ctx.asker.text = async () => 'something else';
    assert.equal(await restoreFrom(made, from, { replace: true }), 130);
    assert.equal(made.docker.data.get('foliwake_data'), LIVE);
  });

  test('only its data is here: the two ways are named, and nothing is guessed', async () => {
    const { made, from } = await here();
    await runRemove(made.ctx, await findInstance(made.ctx, 'foliwake'), { yes: true });
    await assert.rejects(
      restoreFrom(made, from),
      /docker remove foliwake --delete-data.*For the data alone: --replace/,
    );
    assert.equal(helpers(made).length, 0);
    assert.equal(await restoreFrom(made, from, REPLACE), 0);
    assert.equal(made.docker.data.get('foliwake_data'), 'archived data');
    assert.match(said(made), /Start it with `foliwake docker install foliwake`/);
  });
});

describe('a helper that cannot be removed', () => {
  test('is named with the command that removes it, also after a backup that is good', async () => {
    const { made, instance } = await installed();
    made.docker.removalFails = 'the daemon is busy';
    assert.equal(await runBackup(made.ctx, instance), 0);
    const [name] = [...made.docker.helpers.keys()];
    const line = made.err.find((each) => each.includes(name));
    assert.match(line, /still there and may hold secrets \(the daemon is busy\)/);
    assert.ok(line.endsWith(`docker rm -f -v ${name}`));
  });
});

describe('the backups of an instance that is removed', () => {
  test('they stay, and the whole instance comes back from one of them', async () => {
    const { made, instance } = await installed();
    const [env, compose] = bothFiles(made);
    made.docker.data.set('foliwake_data', 'worth keeping');
    await runBackup(made.ctx, instance);
    const folder = path.join(settingsDir(made), 'backups');
    const [backup] = readdirSync(folder);
    assert.equal(await runRemove(made.ctx, instance, { deleteData: true, yes: true }), 0);
    assert.deepEqual(readdirSync(settingsDir(made)), ['backups']);
    assert.deepEqual(readdirSync(folder), [backup]);
    assert.ok(made.out.at(-1).includes(folder));
    assert.equal(made.docker.data.size, 0);
    made.docker.newEngines.add(OWN_DIGEST);
    assert.equal(await restoreFrom(made, path.join(folder, backup)), 0);
    assert.equal(made.docker.data.get('foliwake_data'), 'worth keeping');
    assert.deepEqual(bothFiles(made), [env.replace(`IMAGE=${SERVER}`, `IMAGE=${OWN_DIGEST}`), compose]);
    assert.deepEqual(readdirSync(folder), [backup]);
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

describe('a command that is printed to be copied', () => {
  test('quotes a path with a space', async () => {
    const { made, instance } = await installed();
    await runBackup(made.ctx, instance, path.join(made.dir, "it's mine.tar.gz"));
    assert.ok(made.out[1].includes(`restore --from 'it'\\''s mine.tar.gz'`));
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
    await restoreFrom(made, await archiveOf(made));
    made.docker.compared = { code: 1, stdout: 'mytest live: the bucket is NEWER', stderr: 'compose noise' };
    made.out.length = 0;
    assert.equal(await runCompare(made.ctx, await findInstance(made.ctx, 'prod')), 1);
    assert.deepEqual(made.out, ['mytest live: the bucket is NEWER']);
    const calls = callsOf(made);
    assert.ok(calls.some((call) => / run --rm --no-deps -T --name \S+ foliwake data compare$/.test(call)));
    assert.equal(calls.at(-1), 'network rm prod_default', 'the network that Compose made for it goes');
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
