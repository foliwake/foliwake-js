// Encrypted copies of an instance in a bucket: `docker backup-setup`, `backup --to-remote`, `backup-status`, `restore
// --from-remote` and `backup-timer`, against the fake Docker and its model of the engine (fake-remote-engine.js).
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { runBackup } from '../packages/cli/dist/docker/backup.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { findInstance } from '../packages/cli/dist/docker/instance.js';
import { withFetchedArchive } from '../packages/cli/dist/docker/remote/fetch.js';
import { runRemoteBackup } from '../packages/cli/dist/docker/remote/send.js';
import { runBackupSetup } from '../packages/cli/dist/docker/remote/setup.js';
import { backupStatus, statusText } from '../packages/cli/dist/docker/remote/status.js';
import { runBackupTimer, timerLines } from '../packages/cli/dist/docker/remote/timer.js';
import { runRemove } from '../packages/cli/dist/docker/remove.js';
import { instanceStatus, statusLines } from '../packages/cli/dist/docker/report.js';
import { restoreName, runRestore } from '../packages/cli/dist/docker/restore.js';
import { cliHome, runCli } from './helpers/cli.js';
import { execDocker } from '../packages/cli/dist/docker/runner.js';
import { FakeDocker, digestOf, fakeContext } from './helpers/fake-docker.js';

const OWN_ID = 'sha256:aaaa1111';
const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-docker-bin', import.meta.url));
const SECRET = 'fake+secret/of=the-bucket';
const MINE = `age1${'q'.repeat(58)}`;
const SPARE = `age1${'p'.repeat(58)}`;
const PRIVATE = 'AGE-SECRET-KEY-FAKE';
const BUCKET = {
  FOLIWAKE_BACKUP_ENDPOINT: 'https://s3.example.com',
  FOLIWAKE_BACKUP_REGION: 'auto',
  FOLIWAKE_BACKUP_BUCKET: 'copies',
  FOLIWAKE_BACKUP_ACCESS_KEY_ID: 'fake-id',
  FOLIWAKE_BACKUP_SECRET_ACCESS_KEY: SECRET,
  FOLIWAKE_BACKUP_RECIPIENTS: `${MINE}, ${SPARE}`,
};

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));

function context(options) {
  const made = fakeContext(options);
  cleanups.push(made.remove);
  return made;
}

const settingsDir = ({ dir }, name = 'foliwake') => path.join(dir, 'docker', name);
const backupEnv = (made) => path.join(settingsDir(made), 'backup.env');
const localArchives = (made) => readdirSync(path.join(settingsDir(made), 'backups')).sort();
const helpers = ({ docker }) => [...(docker.helpers ?? new Map()).values()];
const helpersOf = (made, command) => helpers(made).filter(({ args }) => args.includes(command));
const own = (made) => findInstance(made.ctx, 'foliwake');
const forget = (made) => {
  made.out.length = 0;
  made.err.length = 0;
};

/** An instance whose engine knows encrypted copies. */
async function installed({ env = BUCKET, ...options } = {}) {
  const made = context({ env, ...options });
  made.docker.newEngines.add(OWN_ID);
  const interactive = made.ctx.interactive;
  made.ctx.interactive = false;
  await runInstall(made.ctx, { ownerEmail: 'a@example.com' });
  made.ctx.interactive = interactive;
  forget(made);
  return made;
}

/** The same with its copies set up. */
async function setUp(options) {
  const made = await installed(options);
  assert.equal(await runBackupSetup(made.ctx, await own(made)), 0, made.text());
  forget(made);
  return made;
}

const send = async (made, request) => runRemoteBackup(made.ctx, await own(made), request);

/** Everything that a list of processes, a log or a person could see. */
const allSaid = (made) => [made.text(), JSON.stringify(made.docker.calls)].join('\n');

describe('docker backup-setup', () => {
  test('from the environment: a private file that the engine has tried, and nothing secret is said', async () => {
    const made = await installed();
    assert.equal(await runBackupSetup(made.ctx, await own(made)), 0);
    assert.equal(statSync(backupEnv(made)).mode & 0o777, 0o600);
    const lines = readFileSync(backupEnv(made), 'utf8').split('\n');
    for (const [key, value] of Object.entries(BUCKET)) {
      assert.ok(lines.includes(`${key}=${value.replace(', ', ',')}`), key);
    }
    assert.ok(lines.includes('FOLIWAKE_BACKUP_INSTANCE=foliwake'));
    const [helper] = helpers(made);
    assert.ok(!helper.args.includes('none'), 'it reaches the bucket');
    assert.deepEqual(helper.args.slice(-6), [
      'backup-check',
      '--settings',
      '/tmp/backup.env',
      '--data',
      '/data',
      '--json',
    ]);
    assert.ok(helper.removed);
    assert.equal(made.docker.copied[0].mode, 0o600);
    assert.match(made.text(), /ok +A small encrypted object[^]*unknown +Lock/);
    assert.ok(!allSaid(made).includes(SECRET));
    assert.ok(!readFileSync(path.join(settingsDir(made), '.env'), 'utf8').includes('BACKUP'));
  });

  test('in a terminal: it tells how to make the keys elsewhere, and asks for public ones', async () => {
    const answers = ['https://s3.example.com', '', 'copies', 'fake-id', SECRET, MINE, 'shop'];
    const made = await installed({ env: {}, interactive: true, answers });
    assert.equal(await runBackupSetup(made.ctx, await own(made)), 0);
    assert.equal(made.docker.checked.REGION, 'us-east-1');
    assert.equal(made.docker.checked.INSTANCE, 'shop');
    assert.equal(made.docker.checked.SECRET_ACCESS_KEY, SECRET);
    assert.match(made.text(), /on ANOTHER computer, one of your own .* never on this server/s);
    assert.match(made.text(), /docker run --rm --log-driver none --entrypoint age-keygen/);
    assert.ok(made.asked.every((question) => !/private/i.test(question)));
    assert.ok(!allSaid(made).includes(SECRET));
  });

  test('again in a terminal: what is set is offered, and an empty secret keeps the one that is there', async () => {
    const made = await setUp();
    for (const key of Object.keys(BUCKET)) delete made.ctx.env[key];
    made.ctx.interactive = true;
    made.ctx.asker.text = async (_message, { initial }) => initial;
    made.ctx.asker.secret = async () => '';
    const before = readFileSync(backupEnv(made), 'utf8');
    assert.equal(await runBackupSetup(made.ctx, await own(made)), 0);
    assert.equal(readFileSync(backupEnv(made), 'utf8'), before);
  });

  const wrong = {
    'no endpoint': ['ENDPOINT', '', /ENDPOINT: it is missing/],
    'an endpoint with the bucket': ['ENDPOINT', 'https://s3.example.com/quoted', /without the bucket/],
    'an endpoint with a password': ['ENDPOINT', 'https://me:quoted@s3.example.com', /the address of the S3 service/],
    'an endpoint of this computer': ['ENDPOINT', 'http://localhost:9000', /a container does not reach/],
    'a key with a line break': ['SECRET_ACCESS_KEY', 'quoted\nX=1', /as one word/],
    'no public key': ['RECIPIENTS', '', /none is given[^]*age-keygen/],
    'a key of another kind': ['RECIPIENTS', `${MINE},age1pq1quoted`, /number 2 is no public key/],
    'a private key': ['RECIPIENTS', 'AGE-SECRET-KEY-1QUOTED', /PRIVATE key.*Do not use this pair any more/],
    'a name with a slash': ['INSTANCE', 'quoted/x', /lowercase letters, digits and dashes/],
  };
  for (const [name, [key, value, message]] of Object.entries(wrong)) {
    test(`refused without quoting it: ${name}`, async () => {
      const made = await installed({ env: { ...BUCKET, [`FOLIWAKE_BACKUP_${key}`]: value } });
      await assert.rejects(runBackupSetup(made.ctx, await own(made)), (error) => {
        assert.match(error.message, message);
        assert.doesNotMatch(error.message, /quoted/i);
        return true;
      });
      assert.equal(existsSync(backupEnv(made)), false);
      assert.equal(helpers(made).length, 0);
    });
  }

  test('settings that do not work are not saved anywhere, and no backup goes by them', async () => {
    const made = await installed();
    made.docker.checkFails = '<file>: the bucket is not there.';
    assert.equal(await runBackupSetup(made.ctx, await own(made)), 1);
    assert.ok(made.err.includes('A backup would fail: the settings: the bucket is not there.'), made.text());
    assert.match(made.err.at(-1), /^These settings were not saved\. Run this again/);
    assert.deepEqual(readdirSync(settingsDir(made)).sort(), ['.env', 'compose.yaml']);
    await assert.rejects(send(made), /are not set up/);

    made.docker.checkFails = null;
    assert.equal(await runBackupSetup(made.ctx, await own(made)), 0);
    made.docker.checkFails = 'no';
    const before = readFileSync(backupEnv(made), 'utf8');
    made.ctx.env.FOLIWAKE_BACKUP_BUCKET = 'other';
    assert.equal(await runBackupSetup(made.ctx, await own(made)), 1);
    assert.equal(readFileSync(backupEnv(made), 'utf8'), before);
    assert.match(made.err.at(-1), /were not saved; .* is as it was/);
    const beside = readdirSync(path.join(made.dir, 'docker')).filter((name) => name.startsWith('.restore-'));
    assert.deepEqual(beside, [], 'no copy of the secret is left');
  });

  describe('a private key, wherever it is, is refused before it is shown, written or copied', () => {
    const KEY = 'AGE-SECRET-KEY-1QUOTED';
    const refusedWith = async (made) => {
      const before = helpers(made).length;
      await assert.rejects(runBackupSetup(made.ctx, await own(made)), ({ message }) => {
        assert.match(message, /PRIVATE key/);
        assert.ok(!message.includes(KEY));
        return true;
      });
      assert.equal(helpers(made).length, before);
      assert.ok(!allSaid(made).includes(KEY));
    };

    for (const key of [...Object.keys(BUCKET), 'FOLIWAKE_BACKUP_INSTANCE']) {
      test(`${key} in the environment, with nobody asked`, async () => {
        const made = await installed({ env: { ...BUCKET, [key]: KEY }, interactive: true });
        await refusedWith(made);
        assert.deepEqual(made.asked, []);
        assert.equal(existsSync(backupEnv(made)), false);
      });
    }

    test('typed as the secret of the bucket', async () => {
      const made = await installed({ interactive: true });
      made.ctx.asker.text = async (_message, { initial }) => initial;
      made.ctx.asker.secret = async () => KEY;
      await refusedWith(made);
      assert.equal(existsSync(backupEnv(made)), false);
    });

    test('in a backup.env that is there: no command reads on', async () => {
      const made = await setUp();
      made.ctx.interactive = true;
      writeFileSync(backupEnv(made), `${readFileSync(backupEnv(made), 'utf8')}# ${KEY}\n`);
      await refusedWith(made);
      await assert.rejects(send(made), /PRIVATE key/);
      assert.deepEqual(made.asked, []);
    });
  });

  test('an older image is refused before anything is asked', async () => {
    const made = await installed({ interactive: true });
    made.docker.knowsCopies = false;
    await assert.rejects(runBackupSetup(made.ctx, await own(made)), /is older .* `foliwake docker update foliwake`/);
    assert.deepEqual(made.asked, []);
  });

  test('refused where the settings of the instance are not', async () => {
    const made = await installed();
    rmSync(settingsDir(made), { recursive: true });
    await assert.rejects(runBackupSetup(made.ctx, await own(made)), /not on this computer/);
  });
});

describe('docker backup --to-remote', () => {
  test('the whole archive goes to the bucket, and only the helper that sends has a network', async () => {
    const made = await setUp();
    assert.equal(await send(made), 0);
    const [making] = helpersOf(made, 'backup');
    const [sending] = helpersOf(made, 'backup-send');
    assert.equal(making.args[making.args.indexOf('--network') + 1], 'none');
    assert.ok(!sending.args.includes('--network'));
    assert.ok(!sending.args.includes('-v'), 'the data is not in the helper with the network');
    assert.ok(sending.removed);
    assert.ok(!Object.keys(making.files).some((file) => file.includes('backup.env')));
    assert.equal(made.docker.bucket.objects.size, 1);
    assert.equal(localArchives(made).length, 1);
    assert.match(made.out.at(-1), /encrypted copy is in the bucket and was read back: foliwake\/daily\/1/);
    assert.ok(!allSaid(made).includes(SECRET));
  });

  test('the state outlives the helper, and another bucket begins a new one', async () => {
    const made = await setUp();
    await send(made);
    await send(made);
    const sent = () => JSON.parse(helpersOf(made, 'backup-send').at(-1).files['/tmp/backup-state.json']).sent.length;
    assert.equal(sent(), 2);
    made.ctx.env.FOLIWAKE_BACKUP_BUCKET = 'other';
    await runBackupSetup(made.ctx, await own(made));
    await send(made);
    assert.equal(sent(), 1);
  });

  const refusals = {
    'copies that are not set up': [(made) => rmSync(backupEnv(made)), /not set up .* `foliwake docker backup-setup/],
    'settings that others can read': [(made) => chmodSync(backupEnv(made), 0o644), /chmod 600/],
    'an engine without encrypted copies': [(made) => (made.docker.knowsCopies = false), /older and does not know/],
    'an instance without its settings here': [
      (made) => rmSync(path.join(settingsDir(made), 'compose.yaml')),
      /settings of foliwake cannot be saved.*No backup was made/,
    ],
  };
  for (const [name, [change, message]] of Object.entries(refusals)) {
    test(`refused before anything is made: ${name}`, async () => {
      const made = await setUp();
      change(made);
      const before = helpers(made).length;
      await assert.rejects(send(made), message);
      assert.equal(helpers(made).length, before);
      assert.equal(existsSync(path.join(settingsDir(made), 'backups')), false);
    });
  }

  test('backup.env does not come into an archive', async () => {
    const made = await setUp();
    const include = [backupEnv(made)];
    await assert.rejects(send(made, { include }), /holds the key of the backups/);
    const link = path.join(made.dir, 'a-hard-link');
    linkSync(backupEnv(made), link);
    await assert.rejects(send(made, { include: [link] }), /holds the key of the backups/);
    await assert.rejects(runBackup(made.ctx, await own(made), undefined, include), /holds the key of the backups/);
  });

  test('what the engine refuses is a failure in the words of this computer; the archive stays', async () => {
    const made = await setUp();
    made.docker.sendFails = '/tmp/foliwake-instance.tar.gz changed; look at /tmp/backup.env.';
    await assert.rejects(send(made, { keepLocal: 1 }), ({ message }) => {
      const [archive] = localArchives(made);
      const local = path.join(settingsDir(made), 'backups', archive);
      assert.equal(message, `${local} changed; look at ${backupEnv(made)}.`);
      assert.ok(made.out[0].includes(local));
      return true;
    });
  });

  test('a good copy that was not recorded everywhere is a failure, and what is known is kept', async () => {
    const made = await setUp();
    made.docker.recordFails = 'foliwake/daily/1 is a good copy; but it could not be recorded everywhere.';
    await assert.rejects(send(made), /could not be recorded everywhere/);
    assert.equal((await backupStatus(made.ctx, await own(made))).verdict, 'good');
  });

  test('a state that does not come back to this computer is a failure', async () => {
    const made = await setUp();
    const { run } = made.ctx.docker;
    made.ctx.docker.run = async (args, call) =>
      args[0] === 'cp' && args[1].endsWith('backup-state.json')
        ? { code: 1, stdout: '', stderr: 'no space left' }
        : run(args, call);
    await assert.rejects(send(made), /is a good copy, it was read back; but .* this computer: no space left/);
  });

  test('a folder that takes no state, or an archive that does not fit into Docker, is a failure', async () => {
    const made = await setUp();
    writeFileSync(path.join(settingsDir(made), 'backup-state'), 'in the way');
    await assert.rejects(send(made), /is a good copy, it was read back; but .* this computer: (EEXIST|ENOTDIR)/);
    rmSync(path.join(settingsDir(made), 'backup-state'));
    const { run } = made.ctx.docker;
    made.ctx.docker.run = async (args, call) =>
      args[0] === 'cp' && args[2].endsWith('foliwake-instance.tar.gz')
        ? { code: 1, stdout: '', stderr: 'no space left on device' }
        : run(args, call);
    await assert.rejects(send(made, { keepLocal: 1 }), /could not be copied in: no space left on device/);
    assert.equal(localArchives(made).length, 2);
  });

  test('an engine that could not be asked is not called an older one', async () => {
    const made = await setUp();
    for (const code of [125, 126, 127, 137]) {
      made.docker.probeFails = code;
      await assert.rejects(send(made), /could not be asked what it can do: killed/);
    }
  });

  test('warnings of the engine are told', async () => {
    const made = await setUp();
    made.docker.sendWarnings = ['check the clock'];
    assert.equal(await send(made), 0);
    assert.ok(made.err.includes('Warning: check the clock'));
  });
});

describe('docker backup --to-remote --keep-local', () => {
  test('only older archives of this command go, and only after a good copy', async () => {
    const made = await setUp();
    await runBackup(made.ctx, await own(made));
    const [plain] = localArchives(made);
    for (let i = 0; i < 3; i++) await send(made);
    assert.equal(localArchives(made).length, 4, 'all stay by default');
    assert.ok(!made.text().includes('may have no good copy'));

    made.docker.sendFails = 'no network';
    await assert.rejects(send(made, { keepLocal: 1 }));
    assert.equal(localArchives(made).length, 5);

    made.docker.sendFails = null;
    assert.equal(await send(made, { keepLocal: 2 }), 0);
    const left = localArchives(made);
    assert.equal(left.length, 4, 'the plain one, the one that failed, and two with a copy');
    assert.ok(left.includes(plain));
    assert.match(made.out.at(-1), /^Deleted older archives on this computer: /);
  });

  test('the archive of a failed night outlives the good ones after it, and is told each time', async () => {
    const made = await setUp();
    for (const how of ['sendFails', 'recordFails']) {
      made.docker[how] = 'failed';
      await assert.rejects(send(made, { keepLocal: 1 }));
      made.docker[how] = null;
    }
    const failed = localArchives(made);
    assert.match(
      made.err.at(-1),
      /^Warning: 2 archives on this computer \([1-9]\d* KB in .*backups\) may have no good/,
    );
    for (let night = 0; night < 3; night++) {
      forget(made);
      await send(made, { keepLocal: 1 });
      assert.match(made.err.at(-1), /^Warning: 2 archives on this computer .* may have no good copy/);
    }
    const left = localArchives(made);
    assert.equal(left.length, 3);
    assert.ok(failed.every((name) => left.includes(name)));
  });

  test('a file that took the place of an archive stays, and so do all without the list', async () => {
    const made = await setUp();
    await send(made);
    const [first] = localArchives(made);
    const file = path.join(settingsDir(made), 'backups', first);
    rmSync(file);
    writeFileSync(file, 'something else');
    await send(made, { keepLocal: 1 });
    assert.equal(readFileSync(file, 'utf8'), 'something else');

    rmSync(path.join(settingsDir(made), 'backup-state', 'local-archives.json'));
    await send(made, { keepLocal: 1 });
    assert.equal(localArchives(made).length, 3);
  });

  test('a file that took the place of an archive while it was sent was not sent, and stays', async () => {
    const made = await setUp();
    const { run } = made.ctx.docker;
    let file = null;
    made.ctx.docker.run = async (args, call) => {
      const result = await run(args, call);
      if (file === null && args[0] === 'cp' && args[2].endsWith('foliwake-instance.tar.gz')) {
        file = args[1];
        rmSync(file);
        writeFileSync(file, 'never sent');
      }
      return result;
    };
    await send(made, { keepLocal: 1 });
    for (let night = 0; night < 2; night++) await send(made, { keepLocal: 1 });
    assert.equal(readFileSync(file, 'utf8'), 'never sent');
    assert.equal(localArchives(made).length, 2);
  });

  test('an entry of the list that is not understood: its file stays', async () => {
    const made = await setUp();
    await send(made);
    const list = path.join(settingsDir(made), 'backup-state', 'local-archives.json');
    const entries = JSON.parse(readFileSync(list, 'utf8')).map(({ name, facts }) => ({ name, facts }));
    writeFileSync(list, JSON.stringify(entries));
    const [first] = localArchives(made);
    for (let night = 0; night < 2; night++) await send(made, { keepLocal: 1 });
    assert.equal(localArchives(made).length, 2);
    assert.ok(localArchives(made).includes(first));
  });

  test('a good copy whose state was not saved: its archive stays, and nobody says that there is no copy', async () => {
    const made = await setUp();
    const { run } = made.ctx.docker;
    made.ctx.docker.run = async (args, call) =>
      args[0] === 'cp' && args[1].endsWith('backup-state.json')
        ? { code: 1, stdout: '', stderr: 'no space left' }
        : run(args, call);
    await assert.rejects(send(made, { keepLocal: 1 }), /is a good copy, it was read back/);
    made.ctx.docker.run = run;
    assert.match(made.err.at(-1), /^Warning: 1 archive on this computer \(.*\) may have no good copy/);
    assert.doesNotMatch(made.text(), /no recorded copy|has no copy/);
    const [kept] = localArchives(made);
    await send(made, { keepLocal: 1 });
    await send(made, { keepLocal: 1 });
    assert.ok(localArchives(made).includes(kept));
  });

  test('an archive with a place of its own is not counted', async () => {
    const made = await setUp();
    const out = path.join(made.dir, 'mine.tar.gz');
    await send(made, { out });
    await send(made, { keepLocal: 1 });
    assert.ok(existsSync(out));
  });
});

describe('docker backup-status', () => {
  const HOUR = 3_600_000;
  const lineOf = async (made) =>
    statusLines(await instanceStatus(made.ctx, await own(made))).find((line) => line.includes('Encrypted copy'));

  test('none, good, too old, and gone from the bucket', async () => {
    const made = await setUp();
    const verdict = async (request) => (await backupStatus(made.ctx, await own(made), request)).verdict;
    assert.equal(await verdict(), 'none');
    assert.match(await lineOf(made), /NO GOOD COPY/);
    await send(made);
    assert.equal(await verdict(), 'good');
    assert.match(await lineOf(made), /good, 0 hours old \(foliwake\/daily\/1/);
    made.docker.now = () => Date.now() + 31 * HOUR;
    assert.equal(await verdict(), 'old');
    assert.match(await lineOf(made), /TOO OLD: .* 31 hours old .* limit is 30 hours/);
    assert.equal(await verdict({ maxAgeHours: 48 }), 'good');
    made.docker.bucket.objects.clear();
    assert.equal(await verdict({ maxAgeHours: 48 }), 'good', 'this computer does not know it');
    assert.equal(await verdict({ maxAgeHours: 48, bucket: true }), 'gone');
  });

  test('only a look at the bucket has a network and the key', async () => {
    const made = await setUp();
    await backupStatus(made.ctx, await own(made));
    await backupStatus(made.ctx, await own(made), { bucket: true });
    const [state, bucket] = helpersOf(made, 'backup-status');
    assert.ok(state.args.includes('none'));
    assert.deepEqual(Object.keys(state.files), []);
    assert.ok(!bucket.args.includes('none'));
    assert.deepEqual(Object.keys(bucket.files), ['/tmp/backup.env']);
  });

  test('docker status has no line without copies, and neither fails nor downloads for one', async () => {
    const made = await installed();
    assert.equal(await lineOf(made), undefined);
    assert.equal(helpers(made).length, 0);
    await runBackupSetup(made.ctx, await own(made));
    made.docker.calls.length = 0;
    made.docker.images = {};
    made.docker.seen.clear();
    assert.match(await lineOf(made), /not known \(.* is not here\)/);
    assert.ok(!made.docker.calls.some(({ args }) => args[0] === 'pull' || args[0] === 'create'));
  });

  test('every other verdict has its words', () => {
    const known = { from: 'bucket', maxAgeHours: 30, ageHours: -5 };
    const readBack = { object: 'x', bytes: 1, madeAt: '2030-01-01T00:00:00Z' };
    assert.match(statusText({ ...known, verdict: 'future', readBack }), /^WRONG CLOCK.*2030/);
    assert.match(statusText({ ...known, verdict: 'gone', readBack }), /^GONE/);
    assert.match(statusText({ ...known, verdict: 'none', readBack: null }), /^NO GOOD COPY: the bucket/);
  });

  test('docker status says of an older image that it is older', async () => {
    const made = await setUp();
    made.docker.knowsCopies = false;
    made.docker.answers = { code: 2, stdout: '', stderr: 'Command data:backup-status not found.' };
    assert.match(await lineOf(made), /not known \(the engine of .* is older/);
  });

  describe('the exit code of the command', () => {
    const COPY = { object: 'shop/daily/1', bytes: 5, madeAt: '2026-12-30T00:00:00Z' };
    const FAILED = 'a good verdict of a helper that failed';
    const cases = {
      good: [{ verdict: 'good', ageHours: 1, readBack: COPY }, 0],
      old: [{ verdict: 'old', ageHours: 40, readBack: COPY }, 1],
      none: [{ verdict: 'none', ageHours: null, readBack: null }, 1],
      [FAILED]: [{ verdict: 'good', ageHours: 1, readBack: COPY }, 1],
      'an engine that cannot say it': [{ error: { message: 'damaged' }, warnings: [] }, 1],
    };
    for (const [name, [said, code]] of Object.entries(cases)) {
      for (const flags of [[], ['--json']]) {
        test([name, ...flags].join(' '), async (t) => {
          const home = await cliHome();
          t.after(home.cleanup);
          const folder = path.join(home.env.FOLIWAKE_CONFIG_DIR, 'docker', 'shop');
          mkdirSync(folder, { recursive: true });
          writeFileSync(path.join(folder, 'backup.env'), 'FOLIWAKE_BACKUP_BUCKET=copies\n', { mode: 0o600 });
          const env = {
            ...home.env,
            PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}`,
            FAKE_DOCKER_LOG: path.join(home.root, 'log'),
            FAKE_DOCKER_INSTANCE: 'shop',
            FAKE_DOCKER_RUN_OUTPUT: '--settings',
            FAKE_DOCKER_START_OUTPUT: JSON.stringify({ from: 'state', maxAgeHours: 30, ...said }),
            FAKE_DOCKER_START_EXIT: String(code),
          };
          const ran = await runCli(['docker', 'backup-status', 'shop', ...flags], { env });
          assert.equal(ran.code, code, ran.stderr);
          if (flags.length > 0 && said.verdict && name !== FAILED) assert.equal(ran.json.verdict, said.verdict);
        });
      }
    }
  });
});

describe('docker restore --from-remote', () => {
  /** A computer that has nothing but backup.env and a private key, and Docker with the same bucket. */
  async function newComputer({ key = MINE, env = BUCKET } = {}) {
    const lost = await setUp({ env });
    lost.docker.data.set('foliwake_data', 'the data of the lost server');
    await send(lost);
    const docker = new FakeDocker();
    docker.newEngines.add(OWN_ID).add(digestOf(OWN_ID));
    docker.bucket = lost.docker.bucket;
    docker.keys = new Map([[PRIVATE, key]]);
    const made = context({ docker });
    const settings = path.join(made.dir, 'backup.env');
    writeFileSync(settings, readFileSync(backupEnv(lost)), { mode: 0o600 });
    const identity = path.join(made.dir, 'key.txt');
    writeFileSync(identity, PRIVATE, { mode: 0o600 });
    return { made, lost, settings, identity };
  }

  const restore = ({ made, settings, identity }, { name, ...request } = {}) => {
    const all = { replace: false, settings, identity, ...request };
    return withFetchedArchive(made.ctx, name, all, async (archive) => {
      assert.equal(statSync(archive.copy).mode & 0o777, 0o600);
      assert.equal(statSync(archive.folder).mode & 0o777, 0o700);
      const instance = await findInstance(made.ctx, await restoreName(made.ctx, name, archive));
      return runRestore(made.ctx, instance, archive, all);
    });
  };
  const besideSettings = ({ dir }) =>
    existsSync(path.join(dir, 'docker')) ? readdirSync(path.join(dir, 'docker')) : [];

  test('backup.env and one key bring the instance back; the key is only mounted, and no archive is left', async () => {
    const computer = await newComputer();
    const { made, lost, identity } = computer;
    assert.equal(await restore(computer), 0, made.text());
    assert.equal(made.docker.data.get('foliwake_data'), 'the data of the lost server');
    const envOf = (each) => readFileSync(path.join(settingsDir(each), '.env'), 'utf8');
    assert.equal(envOf(made).replace(digestOf(OWN_ID), 'IMAGE'), envOf(lost).replace(/(?<=_IMAGE=).*/, 'IMAGE'));
    assert.deepEqual(besideSettings(made), ['foliwake']);
    const [fetching] = helpersOf(made, 'backup-fetch');
    const mount = fetching.args[fetching.args.indexOf('--mount') + 1];
    assert.match(mount, /key\.txt,target=\/tmp\/foliwake-private-key,readonly$/);
    assert.ok(made.docker.copied.every(({ from }) => !from.includes('key.txt')));
    assert.ok(!fetching.args.includes('-v'));
    assert.ok(fetching.removed);
    assert.ok(!allSaid(made).includes(SECRET) && !allSaid(made).includes(PRIVATE));
    assert.ok(made.out.some((line) => line.includes('take the private key away') && line.includes(identity)));
  });

  test('another copy by its name', async () => {
    const computer = await newComputer();
    await send(computer.lost);
    await assert.rejects(restore(computer, { copy: 'foliwake/daily/9.tar.gz.age' }), /is not in the bucket/);
    assert.equal(await restore(computer, { copy: 'foliwake/daily/1.tar.gz.age' }), 0);
    assert.ok(computer.made.out.some((line) => line.startsWith('Restored foliwake from foliwake/daily/1.tar.gz.age')));
  });

  test('a key that does not open the copy: nothing is restored or left', async () => {
    const computer = await newComputer({ key: `age1${'z'.repeat(58)}` });
    await assert.rejects(restore(computer), ({ message }) => {
      assert.match(message, /key\.txt does not open the copy\.\nNothing was restored/);
      return true;
    });
    assert.deepEqual(besideSettings(computer.made), []);
    assert.equal(computer.made.docker.volumes.length, 0);
  });

  /** Data of an instance that was there, stopped. */
  function addStopped({ docker }, name) {
    docker.addContainer({ project: name, state: 'exited' });
    docker.addVolume(`${name}_data`, { 'dev.foliwake.instance': name, 'dev.foliwake.role': 'data' });
    docker.data.set(`${name}_data`, 'the present data');
  }

  test('the name in the bucket is none of an instance: one of that name here is not looked at', async () => {
    const env = { ...BUCKET, FOLIWAKE_BACKUP_INSTANCE: 'shop' };
    const computer = await newComputer({ env });
    const { made } = computer;
    made.docker.addContainer({ project: 'shop' });
    assert.equal(await restore(computer), 0, made.text());
    assert.equal(made.docker.data.get('foliwake_data'), 'the data of the lost server');
    assert.ok(!made.text().includes('--delete-data'));
  });

  test('a stopped instance gets the data of the copy with --replace, and keeps it when the fetch fails', async () => {
    const computer = await newComputer();
    const { made } = computer;
    addStopped(made, 'foliwake');
    const request = { replace: true, yes: true };
    made.docker.sizeOfHelper = 1e18;
    await assert.rejects(restore(computer, request), /does not fit into .*make room there first/);
    assert.equal(made.docker.data.get('foliwake_data'), 'the present data');
    assert.deepEqual(besideSettings(made), []);
    made.docker.sizeOfHelper = 1;
    assert.equal(await restore(computer, request), 0, made.text());
    assert.equal(made.docker.data.get('foliwake_data'), 'the data of the lost server');
  });

  test('without a record the newest copy is named first, and never replaces data unasked', async () => {
    const computer = await newComputer();
    const { made } = computer;
    made.docker.bucket.record = null;
    addStopped(made, 'foliwake');
    const object = 'foliwake/daily/1.tar.gz.age';
    await assert.rejects(restore(computer, { replace: true, yes: true }), ({ message }) => {
      assert.match(message, /no record of a good copy.* Nothing was replaced/);
      assert.ok(message.includes(`--copy ${object}`));
      return true;
    });
    assert.equal(made.docker.data.get('foliwake_data'), 'the present data');
    const latest = { replace: true, yes: true, copy: 'latest' };
    await assert.rejects(restore(computer, latest), /no record of a good copy.* Nothing was replaced/);
    assert.equal(made.docker.data.get('foliwake_data'), 'the present data');

    made.ctx.interactive = true;
    made.ctx.asker.text = async () => {
      assert.match(made.err.join('\n'), /Warning: The bucket has no record of a good copy.*foliwake\/daily\/1/);
      return 'no';
    };
    assert.equal(await restore(computer, { replace: true }), 130);
    made.ctx.interactive = false;
    assert.equal(await restore(computer, { replace: true, yes: true, copy: object }), 0);
  });

  test('the way to fetch again names the very copy', async () => {
    const computer = await newComputer();
    const { made, settings, identity } = computer;
    const all = { replace: false, settings, identity };
    await withFetchedArchive(made.ctx, undefined, all, async ({ again }) => {
      assert.ok(again.endsWith(' --copy foliwake/daily/1.tar.gz.age'), again);
      return 1;
    });
  });

  const refusals = {
    'settings that others can read': [({ settings }) => chmodSync(settings, 0o644), {}, /chmod 600/],
    'no file of a key': [({ identity }) => rmSync(identity), {}, /there is no such file/],
    'an engine on another computer': [({ made }) => (made.docker.engineHost = 'ssh://a@b'), {}, /runs elsewhere/],
    'an older image': [({ made }) => (made.docker.knowsCopies = false), {}, /older .*docker pull/],
    '--replace without --yes': [() => {}, { replace: true }, /needs --yes/],
    'a server that runs': [
      ({ made }) => made.docker.addContainer({ project: 'foliwake' }),
      { name: 'foliwake', replace: true, yes: true },
      /is running: stop it first/,
    ],
    'data without --replace': [
      ({ made }) => {
        made.docker.addContainer({ project: 'foliwake', state: 'exited' });
        made.docker.addVolume('foliwake_data', { 'dev.foliwake.instance': 'foliwake', 'dev.foliwake.role': 'data' });
      },
      { name: 'foliwake' },
      /data of foliwake is here already, and nothing was fetched/,
    ],
  };
  for (const [name, [change, request, message]] of Object.entries(refusals)) {
    test(`refused before the download: ${name}`, async () => {
      const computer = await newComputer();
      change(computer);
      await assert.rejects(restore(computer, request), message);
      assert.equal(helpers(computer.made).length, 0);
    });
  }
});

describe('what stays of an instance that was removed', () => {
  test('backup.env stays and is named; an instance of this name can be installed again', async () => {
    const made = await setUp();
    await send(made);
    const before = readFileSync(backupEnv(made), 'utf8');
    await runRemove(made.ctx, await own(made), { deleteData: true, yes: true });
    assert.deepEqual(readdirSync(settingsDir(made)).sort(), ['backup-state', 'backup.env', 'backups']);
    assert.ok(made.out.some((line) => line.includes(backupEnv(made)) && line.includes('the key of the bucket')));
    await runInstall(made.ctx, { ownerEmail: 'a@example.com' });
    assert.equal(readFileSync(backupEnv(made), 'utf8'), before);
    assert.equal(await send(made), 0);
  });
});

describe('docker backup-timer', () => {
  const programs = { node: '/opt/node/bin/node', cli: '/opt/fo li/100%$/dist/bin.js', user: 'me' };
  const env = { FOLIWAKE_CONFIG_DIR: '/home/me/.config/foliwake', PATH: FAKE_BIN, DOCKER_CONTEXT: 'other' };
  const HOST = 'unix:///run/d.sock';

  test('a service, a timer and a cron line, all by absolute paths, with their own escapes', () => {
    const lines = timerLines(env, 'shop', HOST, programs);
    const words = 'docker backup shop --to-remote --keep-local 7';
    assert.ok(lines.includes(`ExecStart=/opt/node/bin/node "/opt/fo li/100%%$$/dist/bin.js" ${words}`));
    assert.ok(lines.some((line) => line.startsWith(`Environment="PATH=${FAKE_BIN}:/usr/local/sbin:`)));
    assert.ok(lines.includes('Environment="FOLIWAKE_CONFIG_DIR=/home/me/.config/foliwake"'));
    assert.ok(lines.includes('Environment="DOCKER_HOST=unix:///run/d.sock"'));
    assert.ok(lines.includes('User=me'));
    const cron = lines.find((line) => line.startsWith('17 3 * * * PATH='));
    assert.ok(cron.includes(` DOCKER_HOST=${HOST} DOCKER_CONTEXT='' `), cron);
    assert.deepEqual(
      lines.filter((line) => /^Environment="DOCKER_/.test(line)),
      [`Environment="DOCKER_HOST=${HOST}"`, 'Environment="DOCKER_CONTEXT="'],
      'the address decides, and no context from elsewhere',
    );
    assert.match(
      lines.join('\n'),
      /local time[^]*off or\n# asleep[^]*systemd runs the backup once it is back; cron leaves/,
    );
    assert.ok(cron.endsWith(` /opt/node/bin/node '/opt/fo li/100\\%$/dist/bin.js' ${words}`), cron);
  });

  test('refused for a program that is there for one run, and without the docker command', () => {
    const oneOff = { ...programs, cli: '/home/me/.npm/_npx/ab12/node_modules/@foliwake/cli/dist/bin.js' };
    assert.throws(() => timerLines(env, 'shop', HOST, oneOff), /npm install --global/);
    assert.throws(() => timerLines({ ...env, PATH: 'bin' }, 'shop', HOST, programs), /not in PATH/);
  });

  test('it names a program that is there, holds no secret, and needs the copies set up', async () => {
    const made = await installed();
    await assert.rejects(runBackupTimer(made.ctx, 'foliwake'), /not set up/);
    await runBackupSetup(made.ctx, await own(made));
    made.ctx.env.PATH = FAKE_BIN;
    made.docker.engineHost = null;
    await assert.rejects(runBackupTimer(made.ctx, 'foliwake'), /does not say where its engine runs/);
    made.docker.engineHost = 'unix:///present/context.sock';
    assert.equal(await runBackupTimer(made.ctx, 'foliwake'), 0);
    assert.ok(made.out.includes('Environment="DOCKER_HOST=unix:///present/context.sock"'));
    const program = /^ExecStart=\S+ (\S+)/m.exec(made.out.join('\n'))[1];
    assert.ok(existsSync(program), program);
    assert.ok(!made.text().includes(SECRET));
  });
});

describe('docker backup-timer for an engine that its address alone does not reach', () => {
  const cases = {
    'a context with certificates': (made) => (made.docker.tlsMaterial = { docker: ['ca.pem', 'cert.pem', 'key.pem'] }),
    'a context that does not check them': (made) => (made.docker.skipsTls = true),
    'DOCKER_TLS_VERIFY in the environment': (made) => (made.ctx.env.DOCKER_TLS_VERIFY = '1'),
    'DOCKER_CERT_PATH in the environment': (made) => (made.ctx.env.DOCKER_CERT_PATH = '/certs'),
  };
  for (const [name, change] of Object.entries(cases)) {
    test(`refused: ${name}`, async () => {
      const made = await setUp();
      made.ctx.env.PATH = FAKE_BIN;
      made.docker.engineHost = 'tcp://10.0.0.5:2376';
      change(made);
      await assert.rejects(runBackupTimer(made.ctx, 'foliwake'), /10\.0\.0\.5:2376 is reached with TLS settings/);
      assert.deepEqual(made.out, []);
    });
  }
});

describe('an answer counts only with its exit code and its form', () => {
  const COPY = { object: 'foliwake/daily/1.tar.gz.age', bytes: 5 };
  const checks = { findings: [{ kind: 'ok', text: 'fine' }], warnings: [] };
  const commands = {
    'backup-setup': [async (made) => runBackupSetup(made.ctx, await own(made)), checks, { warnings: [] }],
    'backup --to-remote': [send, { copy: COPY, monthly: null }, { copy: {}, monthly: null }],
    'backup-status': [
      async (made) => backupStatus(made.ctx, await own(made)),
      { verdict: 'good', from: 'state', maxAgeHours: 30, ageHours: 1, readBack: { ...COPY, madeAt: 'x' } },
      { verdict: 'fine', readBack: null },
    ],
    'restore --from-remote': [
      async (made) => {
        const identity = path.join(made.dir, 'key.txt');
        writeFileSync(identity, PRIVATE);
        const request = { replace: false, settings: backupEnv(made), identity };
        return withFetchedArchive(made.ctx, undefined, request, () => assert.fail('nothing was fetched'));
      },
      { object: COPY.object, isDecrypted: true, isAsRecorded: true },
      { object: COPY.object, isDecrypted: false, isAsRecorded: true },
    ],
  };
  for (const wrong of [{ ageHours: undefined }, { maxAgeHours: '30' }, { from: 'elsewhere' }]) {
    test(`backup-status: ${Object.keys(wrong)[0]} is not what it should be`, async () => {
      const made = await setUp();
      const said = { ...commands['backup-status'][1], ...wrong };
      made.docker.answers = { code: 0, stdout: JSON.stringify(said), stderr: '' };
      await assert.rejects(commands['backup-status'][0](made), /no answer that can be used/);
    });
  }

  for (const [name, [run, good, other]] of Object.entries(commands)) {
    for (const [how, answers] of Object.entries({
      'a good answer with exit code 1': { code: 1, stdout: JSON.stringify(good), stderr: '' },
      'exit code 137 after a good answer': { code: 137, stdout: JSON.stringify(good), stderr: 'killed' },
      'exit code 0 with another form': { code: 0, stdout: JSON.stringify(other), stderr: '' },
      'exit code 0 with no JSON': { code: 0, stdout: 'fine', stderr: '' },
    })) {
      test(`${name}: ${how}`, async () => {
        const made = await setUp();
        const before = readFileSync(backupEnv(made), 'utf8');
        made.docker.answers = answers;
        const code = await run(made).catch((error) => (made.ctx.err(error.message), 1));
        assert.equal(code, 1);
        assert.match(made.err.join('\n'), /no answer that can be used \(exit code \d+\)|fine/);
        assert.equal(readFileSync(backupEnv(made), 'utf8'), before);
      });
    }
  }
});

test('no docker process has the settings of the bucket in its environment', async (t) => {
  const home = await cliHome();
  t.after(home.cleanup);
  const seen = path.join(home.root, 'seen');
  writeFileSync(path.join(home.root, 'docker'), `#!/bin/sh\necho "called $1" >> '${seen}'\nenv >> '${seen}'\n`, {
    mode: 0o755,
  });
  const before = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
  });
  Object.assign(process.env, BUCKET, { PATH: `${home.root}:${before.PATH}`, KEPT_FOR_DOCKER: 'yes' });
  for (const call of [undefined, { env: { ...process.env } }]) {
    await execDocker.run(['run'], call);
    await execDocker.attached(['attached'], call);
    await execDocker.shown(['shown'], call);
  }
  execDocker.runNow(['now']);
  const text = readFileSync(seen, 'utf8');
  assert.equal(text.match(/^called /gm).length, 7);
  assert.equal(text.match(/^KEPT_FOR_DOCKER=yes$/gm).length, 7);
  assert.doesNotMatch(text, /FOLIWAKE_BACKUP_/);
});

describe('Windows itself', () => {
  const CHANGE = 'Object.defineProperty(process, "platform", { value: "win32" })';
  const PRELOAD = `data:text/javascript,${encodeURIComponent(CHANGE)}`;

  const COMMANDS = [
    ['backup-setup'],
    ['backup', '--to-remote'],
    ['backup-status'],
    ['backup-timer'],
    ['restore', '--from-remote', 'backup.env', '--identity', 'key.txt'],
  ];
  for (const words of COMMANDS) {
    test(`${words.slice(0, 2).join(' ')} is refused before Docker or a person is asked`, async (t) => {
      const home = await cliHome();
      t.after(home.cleanup);
      const env = { ...home.env, NODE_OPTIONS: `--import=${PRELOAD}`, PATH: '/nowhere' };
      const { code, stderr } = await runCli(['docker', ...words], { env });
      assert.equal(code, 2, stderr);
      assert.match(stderr, /do not work on Windows itself.*inside WSL/);
      assert.doesNotMatch(stderr, /chmod|Install Docker/);
    });
  }

  test('a backup.env is not read there', async (t) => {
    const made = await setUp();
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    t.after(() => Object.defineProperty(process, 'platform', platform));
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await assert.rejects(send(made), /inside WSL/);
  });
});
