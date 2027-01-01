// @foliwake/cli: where a new sign-in keeps its token. The OS keychain when it works (a Linux Secret Service only
// when a probe item is stored, read back and cleared), else the 0600 file with a notice; a keychain that refuses
// after the approval gives way to the file, and a token that cannot be kept at all is revoked. `secret-tool` is
// a fake on PATH; the platform is passed in, so these run on any computer.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { connectStep, laterConnectCommand } from '../packages/cli/dist/create-connect.js';
import { CredentialStoreError, storeForSignIn } from '../packages/cli/dist/remote/credentials.js';
import { readProfiles } from '../packages/cli/dist/remote/servers.js';
import { signInHere } from '../packages/cli/dist/remote/sign-in-here.js';
import { deviceSignIn } from '../packages/cli/dist/remote/sign-in.js';

import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const PROBE = 'foliwake-probe';

// FAKE_SECRET_TOOL: works | refuses | probe-only (stores only the probe item: a keyring that fails later).
const FAKE_SECRET_TOOL = `#!/bin/sh
cmd="$1"; shift
account=""
while [ $# -gt 0 ]; do
  if [ "$1" = account ]; then account="$2"; shift; fi
  shift
done
echo "$cmd $account" >> "$FAKE_SECRET_DIR/calls.log"
slot="$FAKE_SECRET_DIR/item-$(printf %s "$account" | tr -c 'A-Za-z0-9' '_')"
[ "$FAKE_SECRET_TOOL" = refuses ] && exit 1
[ "$FAKE_SECRET_TOOL" = probe-only ] && [ "$cmd" = store ] && [ "$account" != ${PROBE} ] && exit 1
case "$cmd" in
  store) cat > "$slot" ;;
  lookup) [ -f "$slot" ] && cat "$slot" || exit 1 ;;
  clear) rm -f "$slot" ;;
esac
`;

/** A settings folder and a PATH with a fake `secret-tool` (or none: `withTool: false`). */
async function storageHome(mode, { withTool = true } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-token-storage-'));
  const bin = path.join(root, 'bin');
  const secrets = path.join(root, 'secrets');
  await mkdir(bin);
  await mkdir(secrets);
  if (withTool) {
    await writeFile(path.join(bin, 'secret-tool'), FAKE_SECRET_TOOL);
    await chmod(path.join(bin, 'secret-tool'), 0o755);
  }
  const config = path.join(root, 'config');
  const env = {
    FOLIWAKE_CONFIG_DIR: config,
    FOLIWAKE_KEYCHAIN_SERVICE: 'foliwake-token-storage-test',
    PATH: `${bin}:/usr/bin:/bin`,
    FAKE_SECRET_TOOL: mode,
    FAKE_SECRET_DIR: secrets,
  };
  const items = async () => (await readdir(secrets)).filter((name) => name.startsWith('item-'));
  const calls = async () => (await readFile(path.join(secrets, 'calls.log'), 'utf8').catch(() => '')).trim();
  const credentials = path.join(config, 'credentials.json');
  return { root, env, config, credentials, items, calls, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/** The fake secret-tool's slot name of an account. */
const slotOf = (account) => account.replace(/[^A-Za-z0-9]/g, '_');

const READABLE_NOTICE = (file) => `No system keychain here: the token is kept in ${file} (readable only by you).`;

describe('the store a new sign-in uses', () => {
  const homes = [];
  const home = async (mode, options) => {
    const made = await storageHome(mode, options);
    homes.push(made);
    return made;
  };
  after(() => Promise.all(homes.map((made) => made.cleanup())));

  test('Linux: a Secret Service whose probe item is stored, read back and cleared is used', async () => {
    const h = await home('works');
    const choice = storeForSignIn({ insecureStorage: false, platform: 'linux' }, h.env);
    assert.equal(choice.store.kind, 'secret-service');
    assert.equal(choice.notice, null);
    assert.equal(await h.calls(), `store ${PROBE}\nlookup ${PROBE}\nclear ${PROBE}`);
    assert.deepEqual(await h.items(), [], 'the probe item is cleared');
  });

  test('Linux: a Secret Service that refuses the probe means the file, with a notice', async () => {
    const h = await home('refuses');
    const choice = storeForSignIn({ insecureStorage: false, platform: 'linux' }, h.env);
    assert.equal(choice.store.kind, 'file');
    assert.equal(choice.notice, READABLE_NOTICE(h.credentials));
  });

  test('Linux without secret-tool: the file, with the same notice', async () => {
    const h = await home('works', { withTool: false });
    const choice = storeForSignIn({ insecureStorage: false, platform: 'linux' }, h.env);
    assert.equal(choice.store.kind, 'file');
    assert.equal(choice.notice, READABLE_NOTICE(h.credentials));
  });

  test('--insecure-storage: the file even when the Secret Service works; nothing is probed', async () => {
    const h = await home('works');
    const choice = storeForSignIn({ insecureStorage: true, platform: 'linux' }, h.env);
    assert.equal(choice.store.kind, 'file');
    assert.equal(choice.notice, `The token is kept in ${h.credentials} (readable only by you).`);
    assert.equal(await h.calls(), '');
  });

  test('Windows: the file, without claiming it is readable only by you', async () => {
    const h = await home('works');
    const choice = storeForSignIn({ insecureStorage: false, platform: 'win32' }, h.env);
    assert.equal(choice.store.kind, 'file');
    assert.equal(choice.notice, `No system keychain here: the token is kept in ${h.credentials}.`);
  });

  test('macOS: the Keychain', async () => {
    const h = await home('works');
    const choice = storeForSignIn({ insecureStorage: false, platform: 'darwin' }, h.env);
    assert.equal(choice.store.kind, 'keychain');
    assert.equal(choice.notice, null);
  });
});

describe('a sign-in keeps its token, or revokes it', () => {
  let fake;
  const homes = [];
  before(async () => {
    fake = await startFakeCoreServer();
  });
  after(async () => {
    await fake.close();
    await Promise.all(homes.map((made) => made.cleanup()));
  });

  /** deviceSignIn on "Linux" against the fake server; what it logged, and its result or error. */
  async function signIn(mode, prepare = async () => {}) {
    const h = await storageHome(mode);
    homes.push(h);
    await prepare(h);
    const lines = [];
    const options = { browser: false, tty: false, insecureStorage: false, env: h.env, platform: 'linux' };
    const outcome = await deviceSignIn(fake.origin, { ...options, log: (text) => lines.push(text) }).then(
      (signed) => ({ signed }),
      (error) => ({ error }),
    );
    return { ...outcome, h, log: lines.join('') };
  }

  const revocations = () => fake.requests.filter((request) => request.path === '/api/auth/logout');

  test('a working Secret Service keeps the token; no notice', async () => {
    const { signed, h, log } = await signIn('works');
    assert.equal(signed.store, 'secret-service');
    assert.doesNotMatch(log, /No system keychain/);
    const slot = path.join(h.env.FAKE_SECRET_DIR, `item-${slotOf(fake.origin)}`);
    assert.equal(await readFile(slot, 'utf8'), FAKE_TOKEN);
    assert.equal(readProfiles(h.env).servers[fake.origin].store, 'secret-service');
  });

  test('no keychain: the notice comes before the code, and the token is in the file', async () => {
    const { signed, h, log } = await signIn('refuses');
    assert.equal(signed.store, 'file');
    const notice = log.indexOf(READABLE_NOTICE(h.credentials));
    assert.ok(notice >= 0, log);
    assert.ok(notice < log.indexOf('Your one-time code'), 'the store is chosen before the code is shown');
    assert.equal(JSON.parse(await readFile(h.credentials, 'utf8'))[fake.origin], FAKE_TOKEN);
  });

  test('a Secret Service that refuses after the approval: the file instead, no failure', async () => {
    const before = revocations().length;
    const { signed, h, log } = await signIn('probe-only');
    assert.equal(signed.store, 'file');
    assert.match(log, /The Secret Service refused to store the token: it needs a running Secret Service/);
    assert.ok(log.includes(`The token is kept in ${h.credentials} (readable only by you) instead.`), log);
    assert.equal(JSON.parse(await readFile(h.credentials, 'utf8'))[fake.origin], FAKE_TOKEN);
    assert.equal(readProfiles(h.env).servers[fake.origin].store, 'file');
    assert.equal(revocations().length, before, 'a kept token is not revoked');
  });

  test('neither the keychain nor the file keeps it: the new token is revoked and the sign-in fails', async () => {
    const before = revocations().length;
    // credentials.json is a folder: the file store cannot read or write it.
    const { error, log } = await signIn('probe-only', (h) => mkdir(h.credentials, { recursive: true }));
    assert.ok(error instanceof CredentialStoreError, String(error));
    assert.match(error.message, /could not be saved in the file/);
    const revoked = revocations().slice(before);
    assert.equal(revoked.length, 1);
    assert.equal(revoked[0].headers.authorization, `Bearer ${FAKE_TOKEN}`);
    assert.match(log, new RegExp(`The sign-in was not kept on this computer; ${fake.origin} revoked its new token`));
  });
});

describe('signInHere (create, connect)', () => {
  let fake;
  let h;
  const saved = {};
  const written = { out: '', err: '' };
  const EARLIER = 'an-earlier-token';
  let interruptAt = null;
  let held = [];
  before(async () => {
    // The server runs in this process, so a Ctrl-C comes while the request is on its way.
    const onRequest = (at) => {
      if (at === interruptAt) process.emit('SIGINT', 'SIGINT');
      return held.includes(at) ? 'hold' : undefined;
    };
    fake = await startFakeCoreServer({ onRequest, tokens: [FAKE_TOKEN, EARLIER] });
    h = await storageHome('works');
    saved.config = process.env.FOLIWAKE_CONFIG_DIR;
    process.env.FOLIWAKE_CONFIG_DIR = h.config;
    saved.out = process.stdout.write;
    saved.err = process.stderr.write;
    // The test runner reports through the same stream, in bytes: those pass.
    const isText = (chunk) => typeof chunk === 'string';
    process.stdout.write = (chunk, ...rest) =>
      isText(chunk) ? ((written.out += chunk), true) : saved.out.call(process.stdout, chunk, ...rest);
    process.stderr.write = (text) => ((written.err += text), true);
  });
  after(async () => {
    process.stdout.write = saved.out;
    process.stderr.write = saved.err;
    if (saved.config === undefined) delete process.env.FOLIWAKE_CONFIG_DIR;
    else process.env.FOLIWAKE_CONFIG_DIR = saved.config;
    await fake.close();
    await h.cleanup();
  });

  test('passes --insecure-storage on: the token goes to the file', async () => {
    assert.equal(await signInHere(fake.origin, { insecureStorage: true }), true);
    assert.equal(JSON.parse(await readFile(h.credentials, 'utf8'))[fake.origin], FAKE_TOKEN);
    assert.ok(written.err.includes(`The token is kept in ${h.credentials}`), written.err);
  });

  test('a failure ends in one full stop', async () => {
    written.err = '';
    assert.equal(await signInHere('http://127.0.0.1:9', { insecureStorage: true }), false);
    assert.match(written.err, /^The sign-in to http:\/\/127\.0\.0\.1:9 failed: .*[^.]\.\n$/m);
  });

  /** `connect --create newsite` in a terminal with Ctrl-C at the request to `at`: its result and what was asked. */
  async function connectInterrupted(at) {
    written.err = '';
    const asked = fake.requests.length;
    const step = {
      target: h.root,
      siteId: 'newsite',
      committed: true,
      interactive: true,
      createSite: true,
      server: fake.origin,
      relink: false,
      prompts: { input: process.stdin, output: process.stdout },
      signIn: (origin) => signInHere(origin, { insecureStorage: true }),
    };
    interruptAt = at;
    try {
      const exit = await connectStep(step, { out: () => {}, err: () => {} });
      return { exit, paths: fake.requests.slice(asked).map((request) => request.path) };
    } finally {
      interruptAt = null;
    }
  }

  for (const at of ['/api/auth/device/token', '/api/rpc/whoami']) {
    test(`Ctrl-C during ${at}: the new token is revoked, and connect creates no site`, async () => {
      await rm(h.config, { recursive: true, force: true });
      const { exit, paths } = await connectInterrupted(at);
      assert.equal(exit, null);
      assert.equal(paths.at(-1), '/api/auth/logout');
      assert.ok(paths.includes(at) && !paths.includes('/api/rpc/sites.create'), paths.join('\n'));
      assert.match(written.err, /The sign-in to .* was cancelled\.\n$/);
      await assert.rejects(readFile(h.credentials), { code: 'ENOENT' });
    });
  }

  const CODE = '/api/auth/device/code';
  const TOKEN_POLL = '/api/auth/device/token';
  const WHOAMI = '/api/rpc/whoami';
  const LOGOUT = '/api/auth/logout';
  const IN_TIME = { timeout: 30_000 };
  const stalled = [
    { requests: [CODE], last: CODE },
    { requests: [TOKEN_POLL], last: TOKEN_POLL },
    { requests: [WHOAMI], last: LOGOUT },
    { requests: [WHOAMI, LOGOUT], last: LOGOUT },
  ];
  for (const { requests, last } of stalled) {
    test(`Ctrl-C while ${requests.join(' and ')} never answers: it ends soon, and no site`, IN_TIME, async () => {
      await rm(h.config, { recursive: true, force: true });
      held = requests;
      const since = performance.now();
      try {
        const { exit, paths } = await connectInterrupted(requests[0]);
        assert.equal(exit, null);
        assert.equal(paths.at(-1), last);
        assert.ok(!paths.includes('/api/rpc/sites.create'), paths.join('\n'));
      } finally {
        held = [];
      }
      assert.ok(performance.now() - since < 10_000, 'not held up until a request times out');
      assert.match(written.err, /The sign-in to .* was cancelled\.\n$/);
      if (requests.includes(LOGOUT)) assert.match(written.err, /could not revoke its new token/);
      await assert.rejects(readFile(h.credentials), { code: 'ENOENT' });
    });
  }

  test('Ctrl-C while an earlier sign-in is revoked elsewhere: the new token is not kept', IN_TIME, async () => {
    await rm(h.config, { recursive: true, force: true });
    let isStalled = false;
    const onRequest = (at) => {
      if (!isStalled || at !== LOGOUT) return undefined;
      process.emit('SIGINT', 'SIGINT');
      return 'hold';
    };
    const elsewhere = await startFakeCoreServer({ onRequest });
    const signInAs = async (cloud, origin) => {
      process.env.FOLIWAKE_CLOUD_ORIGIN = cloud;
      return signInHere(origin, { insecureStorage: true });
    };
    try {
      assert.equal(await signInAs(elsewhere.origin, elsewhere.origin), true); // kept as "cloud"
      assert.equal(await signInAs(fake.origin, elsewhere.origin), true); // and by its address
      isStalled = true;
      written.err = '';
      assert.equal(await signInAs(fake.origin, fake.origin), false);
      assert.equal(fake.requests.at(-1).path, LOGOUT);
      assert.match(written.err, /was cancelled\.\n$/);
      assert.doesNotMatch(written.err, /replaced/);
    } finally {
      delete process.env.FOLIWAKE_CLOUD_ORIGIN;
      await elsewhere.close();
    }
  });

  test('Ctrl-C after the token was kept: the sign-in stays, and the command does not go on', async () => {
    assert.equal(await signInHere(fake.origin, { insecureStorage: true }), true);
    await writeFile(h.credentials, JSON.stringify({ [fake.origin]: EARLIER }), { mode: 0o600 });
    interruptAt = '/api/auth/logout';
    try {
      assert.equal(await signInHere(fake.origin, { insecureStorage: true }), false);
    } finally {
      interruptAt = null;
    }
    assert.equal(JSON.parse(await readFile(h.credentials, 'utf8'))[fake.origin], FAKE_TOKEN);
  });
});

describe('--insecure-storage on every command that signs in', () => {
  for (const command of ['login', 'create', 'connect']) {
    test(command, async () => {
      const help = await runCli([command, '--help']);
      assert.match(help.stdout, /--insecure-storage\s+keep the token of a sign-in in a 0600/);
    });
  }
});

describe('create, not linked: the exact command that links it later', () => {
  test('laterConnectCommand: cd into the folder, --create or --link, the server when known, shell-quoted', () => {
    const base = { cwd: '/work', target: '/work/mytest', site: 'mytest', link: false };
    const on = 'http://localhost:8080';
    assert.equal(
      laterConnectCommand({ ...base, server: on }),
      'cd mytest && foliwake connect --create mytest --server http://localhost:8080',
    );
    assert.equal(laterConnectCommand({ ...base, server: null }), 'cd mytest && foliwake connect --create mytest');
    assert.equal(
      laterConnectCommand({ ...base, target: '/work', link: true, site: 'docs', server: null }),
      'foliwake connect --link docs',
    );
    assert.equal(
      laterConnectCommand({ ...base, target: "/work/it's here", server: null }),
      `cd 'it'\\''s here' && foliwake connect --create mytest`,
    );
  });

  test('create without a terminal, --server but no --create-site: prints that command', async () => {
    const home = await cliHome();
    try {
      const args = ['create', 'later', '--no-interactive', '--no-git', '--server', 'http://127.0.0.1:8080'];
      const run = await runCli(args, { env: home.env, cwd: home.cwd });
      assert.equal(run.code, 0, run.stderr);
      const command = 'cd later && foliwake connect --create later --server http://127.0.0.1:8080';
      assert.ok(run.stdout.includes(`\n  ${command}\n`), run.stdout);
    } finally {
      await home.cleanup();
    }
  });
});
