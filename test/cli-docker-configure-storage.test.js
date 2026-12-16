// The storage flags of `docker configure` (src/docker/storage-settings.ts) on the fake engine: what is kept, where the
// key comes from, and the way out for storage settings written into .env by hand.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { DockerUsageError } from '../packages/cli/dist/docker/context.js';
import { parseEnv } from '../packages/cli/dist/docker/env-block.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { discoverInstances } from '../packages/cli/dist/docker/instance.js';
import { instanceStatus } from '../packages/cli/dist/docker/report.js';
import { runConfigure } from '../packages/cli/dist/docker/update.js';
import { fakeContext } from './helpers/fake-docker.js';

const T = { timeout: 60_000 };
const KEY = { FOLIWAKE_STORAGE_ACCESS_KEY_ID: 'AKIAFIRST', FOLIWAKE_STORAGE_SECRET_ACCESS_KEY: 'first/Secret+1' };
const NEW_KEY = { FOLIWAKE_STORAGE_ACCESS_KEY_ID: 'AKIASECOND', FOLIWAKE_STORAGE_SECRET_ACCESS_KEY: 'second/Secret+2' };
const ENDPOINT = 'https://s3.example.com';

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));

async function installed({ request = {}, ...options } = {}) {
  const made = fakeContext(options);
  cleanups.push(made.remove);
  const { interactive } = made.ctx;
  made.ctx.interactive = false;
  await runInstall(made.ctx, { ownerEmail: 'a@example.com', ...request });
  made.ctx.interactive = interactive;
  const file = path.join(made.dir, 'docker', 'foliwake', '.env');
  return {
    ...made,
    file,
    text: () => readFileSync(file, 'utf8'),
    env: () => parseEnv(readFileSync(file, 'utf8')).values,
    said: () => [...made.out, ...made.err, ...made.asked].join('\n'),
    configure: async (asked) => runConfigure(made.ctx, (await discoverInstances(made.ctx))[0], asked),
  };
}

const withKey = (made, key) => {
  for (const name of Object.keys(KEY)) delete made.ctx.env[name];
  Object.assign(made.ctx.env, key);
};

const ups = (made) => made.docker.calls.filter(({ args }) => args.includes('up')).length;

/** Refused before a file is written or a container is started; `secret` is nowhere in what the operator sees. */
async function assertRefused(made, request, pattern, secret = 'no-secret-here') {
  const [before, started] = [made.text(), ups(made)];
  await assert.rejects(made.configure(request), (error) => {
    assert.ok(error instanceof DockerUsageError, String(error));
    assert.match(error.message, pattern);
    assert.ok(!error.message.includes(secret), error.message);
    return true;
  });
  assert.ok(!made.said().includes(secret));
  assert.equal(made.text(), before);
  assert.equal(ups(made), started);
}

test('an instance on its data volume gets S3 storage, with the defaults of install; no key is shown', T, async () => {
  const made = await installed();
  withKey(made, KEY);
  assert.equal(await made.configure({ storageEndpoint: ENDPOINT }), 0);
  const env = made.env();
  assert.equal(env.FOLIWAKE_STORAGE_ENDPOINT, ENDPOINT);
  assert.equal(env.FOLIWAKE_STORAGE_REGION, 'us-east-1');
  assert.equal(env.FOLIWAKE_STORAGE_BUCKET, 'foliwake-{org}-{site}');
  assert.equal(env.FOLIWAKE_STORAGE_CREATE_BUCKETS, '1');
  for (const [name, value] of Object.entries(KEY)) {
    assert.equal(env[name], value);
    assert.ok(!made.said().includes(value), `${name} is not printed`);
    assert.ok(!made.docker.calls.some(({ args }) => args.join(' ').includes(value)), `${name} is no argument`);
  }
  assert.match(made.said(), /Sites created from now on are kept at https:\/\/s3\.example\.com\. Existing sites stay/);
});

test('what is not given stays: the other settings and the key; a key in the environment replaces it', T, async () => {
  const request = { storage: 's3', storageEndpoint: ENDPOINT, storageRegion: 'auto', storageCreateBuckets: false };
  const made = await installed({ request, env: KEY });
  withKey(made, {});
  assert.equal(await made.configure({ storageBucket: 'sites-{site}' }), 0);
  const env = made.env();
  assert.equal(env.FOLIWAKE_STORAGE_BUCKET, 'sites-{site}');
  assert.equal(env.FOLIWAKE_STORAGE_ENDPOINT, ENDPOINT);
  assert.equal(env.FOLIWAKE_STORAGE_REGION, 'auto');
  assert.equal(env.FOLIWAKE_STORAGE_CREATE_BUCKETS, '0');
  assert.equal(env.FOLIWAKE_STORAGE_ACCESS_KEY_ID, KEY.FOLIWAKE_STORAGE_ACCESS_KEY_ID);
  withKey(made, NEW_KEY);
  assert.equal(await made.configure({ storageCreateBuckets: true }), 0);
  for (const [name, value] of Object.entries(NEW_KEY)) assert.equal(made.env()[name], value);
  assert.equal(made.env().FOLIWAKE_STORAGE_CREATE_BUCKETS, '1');
  assert.match(made.said(), /key is taken from the environment/);
});

test('refused before anything changes: no endpoint, no http address, no key, half a key', T, async () => {
  const made = await installed();
  await assertRefused(made, { storageBucket: 'x' }, /no S3 storage in its settings: name it with --storage-endpoint/);
  await assertRefused(made, { storageEndpoint: ENDPOINT }, /never from a flag\); set both/);
  withKey(made, { FOLIWAKE_STORAGE_ACCESS_KEY_ID: 'AKIAFIRST' });
  await assertRefused(made, { storageEndpoint: ENDPOINT }, /Only one part of the S3 key is set in the environment/);
});

// What the engine refuses: at its start, or when a site is created (its provisioning.ts and storage-config.ts).
const BAD_ENDPOINTS = [
  '',
  's3.example.com',
  'ftp://s3.example.com',
  'file:///data/storage',
  'https://example.com:bad',
  'https://',
  'https://s3.example.com/path',
  'https://s3.example.com?x=1',
  'https://s3.example.com#x',
  'https://s3.example.com\n',
  'https://user:hunter2@s3.example.com',
  'https://hunter2@s3.example.com',
  'https://user:hunter2@:bad',
];
const BAD_REGIONS = ['', ' ', 'us east'];
const BAD_BUCKETS = ['', 'my-bucket', 'foliwake-{org}', '{SITE}', 'Foliwake-{site}', '{site}-{x}', '-{site}', 'a/{site}'];

test('what the engine would refuse is refused first, at install too, and no value is repeated', T, async () => {
  const refusals = [
    ...BAD_ENDPOINTS.map((value) => [{ storageEndpoint: value }, /--storage-endpoint must be an http\(s\) address/]),
    ...BAD_REGIONS.map((value) => [{ storageRegion: value }, /--storage-region must be one word/]),
    ...BAD_BUCKETS.map((value) => [{ storageBucket: value }, /--storage-bucket must be .* holds \{site\}/]),
  ];
  const request = { storage: 's3', storageEndpoint: ENDPOINT };
  const made = await installed({ request, env: KEY });
  for (const [asked, pattern] of refusals) {
    await assertRefused(made, asked, pattern, 'hunter2');
    const fresh = fakeContext({ env: KEY });
    cleanups.push(fresh.remove);
    const install = runInstall(fresh.ctx, { ownerEmail: 'a@example.com', ...request, ...asked });
    await assert.rejects(install, (error) => {
      assert.ok(error instanceof DockerUsageError, String(error));
      assert.match(error.message, pattern);
      assert.ok(!error.message.includes('hunter2'));
      return true;
    });
    assert.equal(existsSync(path.join(fresh.dir, 'docker')), false, 'nothing written');
  }
  for (const storageBucket of ['{site}', 'a.{org}.{site}', '{site}-pages']) await made.configure({ storageBucket });
  await made.configure({ storageEndpoint: 'http://127.0.0.1:9000/' });
});

test('an address with a password in the settings is refused, and status does not show it', T, async () => {
  const made = await installed({ request: { storage: 's3', storageEndpoint: ENDPOINT }, env: KEY });
  writeFileSync(made.file, made.text().replace(ENDPOINT, 'https://user:hunter2@s3.example.com'));
  await made.configure({ port: '8099' });
  await assertRefused(made, { storageRegion: 'auto' }, /--storage-endpoint must be/, 'hunter2');
  const [instance] = await discoverInstances(made.ctx);
  const status = JSON.stringify(await instanceStatus(made.ctx, instance));
  assert.ok(!status.includes('hunter2'), status);
  assert.match(status, /https:\/\/s3\.example\.com \(with a user or a password, not shown\)/);
});

test('a new key is announced before the server starts with it; the same key and a first key are not', T, async () => {
  const made = await installed({ request: { storage: 's3', storageEndpoint: ENDPOINT }, env: KEY });
  const isWarning = (line) => /replaces the S3 key.*must open those buckets too/.test(line);
  const warnings = () => made.err.filter(isWarning).length;
  await made.configure({ storageRegion: 'auto' });
  assert.equal(warnings(), 0);
  withKey(made, NEW_KEY);
  made.docker.upFails = 'stopped here';
  await assert.rejects(made.configure({ storageRegion: 'auto' }), /did not start/);
  assert.equal(warnings(), 1, 'said although the start failed: it came before');
  const first = await installed();
  withKey(first, KEY);
  await first.configure({ storageEndpoint: ENDPOINT });
  assert.doesNotMatch(first.said(), /replaces the S3 key/);
});

test('in a terminal the key is asked, hidden, only when there is none', T, async () => {
  const answers = Object.values(KEY);
  const made = await installed({ interactive: true, answers });
  assert.equal(await made.configure({ storageEndpoint: ENDPOINT }), 0);
  assert.deepEqual(made.askedHidden, ['Access key id', 'Secret access key']);
  assert.deepEqual(made.asked, made.askedHidden);
  for (const [name, value] of Object.entries(KEY)) assert.equal(made.env()[name], value);
  assert.equal(await made.configure({ storageRegion: 'auto' }), 0);
  assert.equal(made.asked.length, 2);
});

test('another setting does not touch the storage, and a key in the environment is then ignored', T, async () => {
  const made = await installed();
  withKey(made, KEY);
  assert.equal(await made.configure({ port: '8099' }), 0);
  assert.equal(made.env().FOLIWAKE_STORAGE_ACCESS_KEY_ID, undefined);
  assert.doesNotMatch(made.said(), /S3|Sites created/);
});

test('storage lines written by hand: the message leads to settings that work', T, async () => {
  const made = await installed();
  const clean = made.text();
  const lines = Object.entries(KEY).map(([name, value]) => `${name}=${value}`);
  lines.push('FOLIWAKE_STORAGE_CREATE_BUCKETS=0');
  writeFileSync(made.file, `FOLIWAKE_STORAGE_ENDPOINT=${ENDPOINT}\n${lines.join('\n')}\n${clean}`);
  const way = /line 1: .*remove those lines, then run `foliwake docker configure --storage-endpoint/;
  await assertRefused(made, { port: '8099' }, way);
  await assertRefused(made, { port: '8099' }, /--no-storage-create-buckets when it is 0/);
  await assertRefused(made, { port: '8099' }, /The running server keeps its settings until then/);
  writeFileSync(made.file, clean);
  withKey(made, KEY);
  assert.equal(await made.configure({ storageEndpoint: ENDPOINT, storageCreateBuckets: false }), 0);
  assert.equal(made.env().FOLIWAKE_STORAGE_ENDPOINT, ENDPOINT);
  assert.equal(made.env().FOLIWAKE_STORAGE_CREATE_BUCKETS, '0');
});
