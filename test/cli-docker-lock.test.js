// One command at a time changes an instance from this computer (packages/cli/src/docker/instance-lock.ts): the real
// commands against a lock that another process holds, and what becomes of a holder that is killed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { onLockedInstance, withInstanceLock } from '../packages/cli/dist/docker/instance-lock.js';
import { cliHome, runCli } from './helpers/cli.js';
import { fakeContext } from './helpers/fake-docker.js';

const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-docker-bin', import.meta.url));
const LOCK_MODULE = JSON.stringify(new URL('../packages/cli/dist/docker/instance-lock.js', import.meta.url).href);

/** A process that takes the lock of instance `name` as `command`, and keeps it until it is killed. */
async function holdLock(configDir, name, command) {
  const source = `
    import { withInstanceLock } from ${LOCK_MODULE};
    const ctx = { env: { FOLIWAKE_CONFIG_DIR: ${JSON.stringify(configDir)} } };
    await withInstanceLock(ctx, ${JSON.stringify(name)}, ${JSON.stringify(command)}, () => {
      // The lock of work that is only waited for must not be taken for garbage.
      setTimeout(() => (globalThis.gc(), process.stdout.write('held')), 50);
      return new Promise(() => setTimeout(() => process.exit(1), 60_000)); // no longer than the tests
    });`;
  const child = spawn(process.execPath, ['--expose-gc', '--input-type=module', '--eval', source], {
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  const ended = new Promise((resolve) => child.on('close', resolve));
  await Promise.race([
    new Promise((resolve) => child.stdout.once('data', resolve)),
    ended.then(() => assert.fail('the process ended without the lock')),
  ]);
  return { pid: child.pid, kill: () => (child.kill('SIGKILL'), ended) };
}

describe('the docker commands while another process changes the instance', () => {
  let home;
  let holder;
  let env;
  let archive;
  before(async () => {
    home = await cliHome();
    env = {
      ...home.env,
      PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}`,
      FAKE_DOCKER_LOG: path.join(home.root, 'log'),
      FAKE_DOCKER_INSTANCE: 'shop',
    };
    archive = path.join(home.root, 'a.tar.gz');
    writeFileSync(archive, 'x');
    holder = await holdLock(home.env.FOLIWAKE_CONFIG_DIR, 'shop', 'update');
  });
  after(async () => {
    await holder.kill();
    await home.cleanup();
  });

  const commands = {
    update: () => ['update'],
    'update --no-backup': () => ['update', '--no-backup'],
    backup: () => ['backup'],
    'backup --to-remote': () => ['backup', '--to-remote'],
    'backup-setup': () => ['backup-setup'],
    restore: () => ['restore', 'shop', '--from', archive],
    configure: () => ['configure', '--port', '8099'],
    remove: () => ['remove', '--yes'],
    compare: () => ['compare'],
    start: () => ['start'],
    restart: () => ['restart'],
  };
  for (const [name, args] of Object.entries(commands)) {
    test(`${name} is refused at once, with who holds it`, async () => {
      const { code, stdout, stderr } = await runCli(['docker', ...args()], { env });
      assert.equal(code, 2, stderr);
      assert.equal(stdout, '');
      assert.match(stderr, /`foliwake docker update` \(process \d+, since \S+\) works on shop right now/);
      assert.ok(stderr.includes(`process ${holder.pid},`));
      assert.doesNotMatch(stderr, /ExperimentalWarning/);
    });
  }
});

describe('the lock of an instance', () => {
  async function context() {
    const made = fakeContext();
    made.docker.addContainer({ project: 'shop' });
    return made;
  }

  test('a holder that was killed blocks nobody', async (t) => {
    const made = await context();
    const holder = await holdLock(made.dir, 'shop', 'backup');
    t.after(() => holder.kill());
    const work = () => withInstanceLock(made.ctx, 'shop', 'update', async () => 'done');
    await assert.rejects(work(), /`foliwake docker backup`/);
    await holder.kill();
    assert.equal(await work(), 'done');
    made.remove();
  });

  test('it is free after work that failed, and another instance has its own', async () => {
    const made = await context();
    const failing = withInstanceLock(made.ctx, 'shop', 'update', async () => {
      assert.equal(await withInstanceLock(made.ctx, 'other', 'backup', async () => 'beside it'), 'beside it');
      throw new Error('no room');
    });
    await assert.rejects(failing, /no room/);
    assert.equal(await withInstanceLock(made.ctx, 'shop', 'update', async () => 'free'), 'free');
    made.remove();
  });

  test('the instance is looked at again once the lock is held', async () => {
    const made = await context();
    const { run } = made.ctx.docker;
    let looks = 0;
    made.ctx.docker.run = async (args, call) => {
      if (args[0] === 'ps' && ++looks === 2) made.docker.containers[0].State.Status = 'exited';
      return run(args, call);
    };
    const state = await onLockedInstance(
      made.ctx,
      undefined,
      'update',
      {},
      async ({ containers }) => containers[0].state,
    );
    assert.equal(state, 'exited');
    made.remove();
  });
});
