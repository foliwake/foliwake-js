// A signal during each command about encrypted copies, also the one of a lost terminal or SSH connection (SIGHUP): the
// helper container goes, and no copy of a key or of a decrypted archive stays on this computer. Each case runs in a
// process of its own, against the fake Docker, whose helper hangs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { describe, test } from 'node:test';

const module = (file) => JSON.stringify(new URL(file, import.meta.url).href);

const START = `
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runInstall } from ${module('../packages/cli/dist/docker/install.js')};
import { findInstance } from ${module('../packages/cli/dist/docker/instance.js')};
import { withFetchedArchive } from ${module('../packages/cli/dist/docker/remote/fetch.js')};
import { runRemoteBackup } from ${module('../packages/cli/dist/docker/remote/send.js')};
import { runBackupSetup } from ${module('../packages/cli/dist/docker/remote/setup.js')};
import { backupStatus } from ${module('../packages/cli/dist/docker/remote/status.js')};
import { fakeContext } from ${module('./helpers/fake-docker.js')};

const made = fakeContext({ env: {
  FOLIWAKE_BACKUP_ENDPOINT: 'https://s3.example.com',
  FOLIWAKE_BACKUP_BUCKET: 'copies',
  FOLIWAKE_BACKUP_ACCESS_KEY_ID: 'fake-id',
  FOLIWAKE_BACKUP_SECRET_ACCESS_KEY: 'fake-secret',
  FOLIWAKE_BACKUP_RECIPIENTS: 'age1' + 'q'.repeat(58),
} });
const { ctx, docker } = made;
const root = path.join(made.dir, 'docker');
const settings = path.join(root, 'foliwake', 'backup.env');
const archives = () => {
  const folder = path.join(root, 'foliwake', 'backups');
  return existsSync(folder) ? readdirSync(folder).length : 0;
};
docker.newEngines.add('sha256:aaaa1111');
await runInstall(ctx, { ownerEmail: 'you@example.com' });
const own = () => findInstance(ctx, 'foliwake');
const setup = async () => runBackupSetup(ctx, await own());

/** Hangs the next helper at \`verb\` and sends the signal; what is left is said in the moment the process ends. */
const kill = process.kill.bind(process);
const stopDuring = (verb, signal) => {
  const before = docker.helpers?.size ?? 0;
  docker.helperHangs = verb;
  process.kill = (...args) => {
    const made_ = [...docker.helpers.values()].slice(before);
    const left = {
      helpers: made_.length,
      removed: made_.every((helper) => helper.removed),
      staging: readdirSync(root).filter((name) => name.startsWith('.restore-')),
      settings: existsSync(settings),
      archives: archives(),
    };
    process.stdout.write(JSON.stringify(left));
    made.remove();
    kill(...args);
  };
  setTimeout(() => kill(process.pid, signal), 1500);
};
`;

async function stopped(body) {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `${START}\n${body}`], {
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 30_000,
    killSignal: 'SIGKILL',
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  const signal = await new Promise((resolve) => child.on('close', (_code, by) => resolve(by)));
  return { signal, left: JSON.parse(stdout) };
}

const FETCH = `
  const identity = path.join(made.dir, 'key.txt');
  writeFileSync(identity, 'fake');
  const request = { replace: false, settings, identity };
  await withFetchedArchive(ctx, undefined, request, () => 0);`;

/** `before`: up to the signal; `run`: the command; what is there afterwards of the instance's own files. */
const COMMANDS = {
  'backup-setup': { before: '', run: 'await setup();', settings: false, archives: 0 },
  'backup-status': {
    before: 'await setup();',
    run: 'await backupStatus(ctx, await own());',
    settings: true,
    archives: 0,
  },
  'restore --from-remote': { before: 'await setup();', run: FETCH, settings: true, archives: 0 },
};

describe('a signal during a command about encrypted copies', () => {
  for (const [name, { before, run, ...kept }] of Object.entries(COMMANDS)) {
    for (const signal of ['SIGHUP', 'SIGINT']) {
      test(`${signal} during ${name}`, async () => {
        const ended = await stopped(`${before}\nstopDuring('start', '${signal}');\n${run}`);
        assert.equal(ended.signal, signal);
        assert.deepEqual(ended.left, { helpers: 1, removed: true, staging: [], ...kept });
      });
    }
  }

  test('SIGHUP while the settings go into the helper of a restore', async () => {
    const { signal, left } = await stopped(`
      await setup();
      setInterval(() => {}, 1000); // as the docker process does, which is not there
      stopDuring('cp', 'SIGHUP');
      ${FETCH}`);
    assert.equal(signal, 'SIGHUP');
    assert.deepEqual([left.removed, left.staging], [true, []]);
  });

  test('SIGHUP while a copy is sent: the archive stays on this computer', async () => {
    const ended = await stopped(`
      await setup();
      const { run } = ctx.docker;
      // Only the helper that sends hangs, not the one that makes the archive.
      ctx.docker.run = (args, call) => {
        if (args[0] === 'create' && args.includes('backup-send')) stopDuring('start', 'SIGHUP');
        return run(args, call);
      };
      await runRemoteBackup(ctx, await own(), { keepLocal: 1 });`);
    assert.equal(ended.signal, 'SIGHUP');
    assert.deepEqual(ended.left, { helpers: 1, removed: true, staging: [], settings: true, archives: 1 });
  });
});
