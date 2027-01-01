// Slices of large indexed files in `foliwake docker configure` (src/docker/slices.ts) on the fake engine. That pages
// and slices never share a storage is the work of Varnish's start script: test/cli-docker-varnish-script.test.js.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { DockerFailure, DockerUsageError } from '../packages/cli/dist/docker/context.js';
import { parseEnv } from '../packages/cli/dist/docker/env-block.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { discoverInstances } from '../packages/cli/dist/docker/instance.js';
import { instanceStatus, statusLines } from '../packages/cli/dist/docker/report.js';
import { finishSlices } from '../packages/cli/dist/docker/slices.js';
import { runConfigure, runUpdate } from '../packages/cli/dist/docker/update.js';
import { fakeContext } from './helpers/fake-docker.js';

const T = { timeout: 30_000 };
const SLICE_KEYS = ['VARNISH_SLICES_SIZE', 'FOLIWAKE_CACHE_SLICE_STORAGE', 'FOLIWAKE_SLICES'];
const PAGES_ONLY = { code: 0, stdout: 'Storage devices:\n\tstorage.Transient = malloc\n\tstorage.s0 = malloc\n' };

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));

async function installed(cache = 'varnish') {
  const made = fakeContext();
  cleanups.push(made.remove);
  await runInstall(made.ctx, { ownerEmail: 'a@example.com', cache });
  const instance = async () => (await discoverInstances(made.ctx))[0];
  const read = (name) => readFileSync(path.join(made.dir, 'docker', 'foliwake', name), 'utf8');
  return {
    ...made,
    files: () => ({ compose: read('compose.yaml'), env: read('.env') }),
    env: () => parseEnv(read('.env')).values,
    configure: async (request) => runConfigure(made.ctx, await instance(), request),
    update: async () => runUpdate(made.ctx, await instance(), undefined),
    status: async () => statusLines(await instanceStatus(made.ctx, await instance())).join('\n'),
    ups: () => made.docker.calls.filter(({ args }) => args.includes('up')).length,
  };
}

async function withSlicesOffered() {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  await made.configure({ offerSlices: true });
  return made;
}

/** The request is refused with `pattern`, and neither the files nor the containers change. */
async function assertRefused(made, request, pattern) {
  const [before, ups] = [made.files(), made.ups()];
  await assert.rejects(made.configure(request), (error) => {
    assert.ok(error instanceof DockerUsageError, String(error));
    assert.match(error.message, pattern);
    return true;
  });
  assert.deepEqual(made.files(), before);
  assert.equal(made.ups(), ups);
}

test('without slices no setting names them, and status says nothing of them', T, async () => {
  const made = await installed();
  for (const key of SLICE_KEYS) assert.equal(made.env()[key], undefined, key);
  assert.doesNotMatch(await made.status(), /Slices/);
});

test('--cache-slices gives Varnish the storage and offers nothing; --offer-slices is the next step', T, async () => {
  const made = await installed();
  assert.equal(await made.configure({ cacheSlices: '256m' }), 0);
  const { VARNISH_SLICES_SIZE, FOLIWAKE_CACHE_SLICE_STORAGE, FOLIWAKE_SLICES } = made.env();
  assert.deepEqual([VARNISH_SLICES_SIZE, FOLIWAKE_CACHE_SLICE_STORAGE, FOLIWAKE_SLICES], ['256M', 'slices', undefined]);
  assert.match(made.out.at(-1), /Readers are not told yet\. Next: `foliwake docker configure foliwake --offer-slices`/);
  assert.match(await made.status(), /^ {2}Slices\s+256M of memory, not offered to readers; kept apart from pages$/m);

  assert.equal(await made.configure({ offerSlices: true }), 0);
  assert.equal(made.env().FOLIWAKE_SLICES, '16k');
  assert.match(await made.status(), /^ {2}Slices\s+256M of memory, offered to readers; kept apart from pages$/m);
});

test('the offer is refused until Varnish keeps slices apart, also when the settings say that it does', T, async () => {
  const made = await installed();
  await assertRefused(made, { offerSlices: true }, /no memory for slices in Varnish.*--cache-slices 256M/);
  await assertRefused(made, { offerSlices: true, cacheSlices: '64M' }, /does not keep slices apart.*slices 64M/);
  await made.configure({ cacheSlices: '64M' });
  const answers = [PAGES_ONLY, { code: 1, stdout: '', stderr: 'no CLI' }];
  for (const answer of answers) {
    made.docker.storages = answer;
    await assertRefused(made, { offerSlices: true }, /does not keep slices apart.*Nothing was changed.*slices 64M/);
    assert.match(await made.status(), /64M of memory, not offered to readers; Varnish does not keep them now/);
  }
  made.docker.storages = null;
  await assertRefused(made, { offerSlices: true, cacheSlices: 'none' }, /no memory for slices/);
  await assertRefused(made, { offerSlices: true, cache: 'none' }, /no memory for slices/);
});

test('a size that Varnish does not read, and an instance without Varnish, are refused', T, async () => {
  const made = await installed();
  for (const cacheSlices of ['', '0M', '256', '256MB', '1.5G', '-1M', '12k', '1M,x', '$(id)M']) {
    await assertRefused(made, { cacheSlices }, /must be a size such as 256M or 1G/);
  }
  const bare = await installed('none');
  await assertRefused(bare, { cacheSlices: '256M' }, /has no Varnish.*--cache varnish/);
  await assertRefused(made, { cacheSlices: '256M', cache: 'none' }, /has no Varnish/);
  assert.equal(await bare.configure({ cacheSlices: '1g', cache: 'varnish' }), 0);
  assert.equal(bare.env().VARNISH_SLICES_SIZE, '1G');
});

test('off in one step leaves the files as they were before', T, async () => {
  const before = (await installed()).files();
  for (const off of [{ cacheSlices: 'none' }, { cacheSlices: 'none', offerSlices: false }]) {
    const made = await withSlicesOffered();
    assert.equal(await made.configure(off), 0);
    assert.deepEqual(made.files(), before);
  }
  const withdrawn = await withSlicesOffered();
  await withdrawn.configure({ offerSlices: false });
  assert.equal(withdrawn.env().FOLIWAKE_SLICES, undefined);
  assert.equal(withdrawn.env().VARNISH_SLICES_SIZE, '256M');
});

test('--cache none takes slices away with the Varnish', T, async () => {
  const made = await withSlicesOffered();
  await made.configure({ cache: 'none' });
  for (const key of SLICE_KEYS) assert.equal(made.env()[key], undefined, key);
});

test('other settings, another size and an update keep slices on', T, async () => {
  const made = await withSlicesOffered();
  await made.configure({ cachePort: '8095' });
  await made.configure({ cacheSlices: '1G' });
  made.docker.pullTo = 'sha256:bbbb2222';
  assert.equal(await made.update(), 0);
  const env = made.env();
  assert.deepEqual(
    SLICE_KEYS.map((key) => env[key]),
    ['1G', 'slices', '16k'],
  );
});

test('a start that fails puts the settings back, and the same command can be run again', T, async () => {
  const made = await installed();
  const before = made.files();
  made.docker.upFailsAfterSwitch = 'stopped';
  await assert.rejects(made.configure({ cacheSlices: '256M' }), DockerFailure);
  assert.deepEqual(made.files(), before);
  made.docker.upFailsAfterSwitch = null;
  assert.equal(await made.configure({ cacheSlices: '256M' }), 0);
  assert.equal(made.env().VARNISH_SLICES_SIZE, '256M');
});

test('a Varnish that does not get the storage fails the command, with the way back', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  made.docker.storages = PAGES_ONLY;
  await assert.rejects(finishSlices(made.ctx, 'foliwake', { cacheSlices: '256M' }, 20), (error) => {
    assert.ok(error instanceof DockerFailure);
    assert.match(error.message, /no memory for slices yet.*same command again.*--cache-slices none/);
    return true;
  });
});
