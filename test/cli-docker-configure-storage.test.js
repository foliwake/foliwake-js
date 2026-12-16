// The storage flags of `docker configure` (src/docker/storage-settings.ts) on the fake engine: what is kept, where the
// key comes from, and the way out for storage settings written into .env by hand.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { DockerUsageError } from '../packages/cli/dist/docker/context.js';
import { parseEnv } from '../packages/cli/dist/docker/env-block.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { discoverInstances } from '../packages/cli/dist/docker/instance.js';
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

async function assertRefused(made, request, pattern) {
  const before = made.text();
  await assert.rejects(made.configure(request), (error) => {
    assert.ok(error instanceof DockerUsageError, String(error));
    assert.match(error.message, pattern);
    return true;
  });
  assert.equal(made.text(), before);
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
  for (const storageEndpoint of ['', 's3.example.com', 'file:///data/storage'])
    await assertRefused(made, { storageEndpoint }, /--storage-endpoint must be an http\(s\) address/);
  await assertRefused(made, { storageEndpoint: ENDPOINT }, /never from a flag\); set both/);
  withKey(made, { FOLIWAKE_STORAGE_ACCESS_KEY_ID: 'AKIAFIRST' });
  await assertRefused(made, { storageEndpoint: ENDPOINT }, /Only one part of the S3 key is set in the environment/);
});

test('in a terminal the key is asked, hidden, only when there is none', T, async () => {
  const answers = Object.values(KEY);
  const made = await installed({ interactive: true, answers });
  assert.equal(await made.configure({ storageEndpoint: ENDPOINT }), 0);
  assert.deepEqual(made.asked, ['Access key id', 'Secret access key']);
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
  writeFileSync(made.file, `FOLIWAKE_STORAGE_ENDPOINT=${ENDPOINT}\n${lines.join('\n')}\n${clean}`);
  const way = /line 1: .*remove those lines, then run `foliwake docker configure --storage-endpoint/;
  await assertRefused(made, { port: '8099' }, way);
  await assertRefused(made, { port: '8099' }, /The running server keeps its settings until then/);
  writeFileSync(made.file, clean);
  withKey(made, KEY);
  assert.equal(await made.configure({ storageEndpoint: ENDPOINT }), 0);
  assert.equal(made.env().FOLIWAKE_STORAGE_ENDPOINT, ENDPOINT);
});
