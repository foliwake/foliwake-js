// Slices of large indexed files in `foliwake docker` (src/docker/slices.ts) on the fake engine. That pages and slices
// never share a storage is the work of Varnish's start script: test/cli-docker-varnish-script.test.js.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { DockerFailure, DockerUsageError } from '../packages/cli/dist/docker/context.js';
import { parseEnv } from '../packages/cli/dist/docker/env-block.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { containerOf, discoverInstances } from '../packages/cli/dist/docker/instance.js';
import { instanceStatus, statusLines } from '../packages/cli/dist/docker/report.js';
import { runConfigure, runUpdate } from '../packages/cli/dist/docker/update.js';
import { fakeContext } from './helpers/fake-docker.js';

const T = { timeout: 30_000 };
const SLICE_KEYS = ['VARNISH_SLICES_SIZE', 'FOLIWAKE_CACHE_SLICE_STORAGE', 'FOLIWAKE_SLICES'];
const PAGES_ONLY = { code: 0, stdout: 'Storage devices:\n\tstorage.Transient = malloc\n\tstorage.s0 = malloc\n' };
/** Varnish runs other rules than the server wrote last, or does not answer. */
const NO_ANSWER = { code: 1, stdout: '', stderr: '' };

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));

async function installed(cache = 'varnish') {
  const made = fakeContext();
  cleanups.push(made.remove);
  made.ctx.varnishWaitMs = 20;
  await runInstall(made.ctx, { ownerEmail: 'a@example.com', cache });
  const instance = async () => (await discoverInstances(made.ctx))[0];
  const file = (name) => path.join(made.dir, 'docker', 'foliwake', name);
  const read = (name) => readFileSync(file(name), 'utf8');
  return {
    ...made,
    instance,
    files: () => ({ compose: read('compose.yaml'), env: read('.env') }),
    env: () => parseEnv(read('.env')).values,
    writeEnv: (change) => writeFileSync(file('.env'), change(read('.env'))),
    configure: async (request) => runConfigure(made.ctx, await instance(), request),
    update: async (image) => runUpdate(made.ctx, await instance(), image),
    status: async () => statusLines(await instanceStatus(made.ctx, await instance())).join('\n'),
    offers: async () => containerOf(await instance(), 'server').env.offersSlices,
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

/** Whether the server made the offer, each time Varnish was asked for its storages during `work`. */
async function offersWhenAsked(made, work) {
  const seen = [];
  const answer = made.docker.storagesByRules.bind(made.docker);
  made.docker.storagesByRules = (id) => {
    seen.push(made.docker.containers.some(({ Config }) => Config.Env.includes('FOLIWAKE_SLICES=16k')));
    return answer(id);
  };
  await work();
  made.docker.storagesByRules = answer;
  return seen;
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
  assert.match(await made.status(), /^ {2}Slices\s+set: 256M memory, no offer; kept apart .* in Varnish: yes$/m);

  assert.equal(await made.configure({ offerSlices: true }), 0);
  assert.equal(made.env().FOLIWAKE_SLICES, '16k');
  assert.equal(await made.offers(), true);
  assert.match(await made.status(), /^ {2}Slices\s+set: 256M memory, offer; kept apart .* in Varnish: yes$/m);
});

test('an offer needs memory for slices, in the same command or before it', T, async () => {
  const made = await installed();
  await assertRefused(made, { offerSlices: true }, /no memory for slices in Varnish.*--cache-slices 256M/);
  await assertRefused(made, { offerSlices: true, cacheSlices: 'none' }, /no memory for slices/);
  await assertRefused(made, { offerSlices: true, cache: 'none' }, /no memory for slices/);
  assert.equal(await made.configure({ offerSlices: true, cacheSlices: '64M' }), 0);
  assert.equal(await made.offers(), true);
});

test('the offer stays off, and the command fails, while Varnish was not seen to keep slices apart', T, async () => {
  const cases = [
    [
      PAGES_ONLY,
      /readers are not told of slices: its Varnish has no memory for slices.*docker logs foliwake-varnish-1/,
    ],
    [NO_ANSWER, /readers are not told of slices: its Varnish could not be asked, or does not run the rules/],
  ];
  for (const [answer, pattern] of cases) {
    for (const request of [{ cacheSlices: '64M' }, { offerSlices: true }]) {
      const made = await installed();
      if (request.offerSlices) await made.configure({ cacheSlices: '64M' });
      made.docker.storages = answer;
      await assert.rejects(made.configure(request), (error) => {
        assert.ok(error instanceof DockerFailure);
        assert.match(error.message, pattern);
        assert.match(error.message, /--offer-slices`.*--cache-slices none`/);
        return true;
      });
      assert.equal(made.env().FOLIWAKE_SLICES, undefined);
      assert.equal(await made.offers(), false);
      assert.doesNotMatch(made.out.join('\n'), /readers are told/);
      const state = answer === PAGES_ONLY ? 'no' : 'not known';
      assert.match(await made.status(), new RegExp(`set: 64M memory, no offer; .* in Varnish: ${state}$`, 'm'));
    }
  }
});

test('a start with another image or another Varnish makes no offer before Varnish was seen', T, async () => {
  const changes = {
    update: (made) => made.update('ghcr.io/foliwake/foliwake:sha-1'),
    'configure --image': (made) => made.configure({ image: 'ghcr.io/foliwake/foliwake:sha-1' }),
    'another size': (made) => made.configure({ cacheSlices: '1G' }),
    'another port': (made) => made.configure({ cachePort: '8095' }),
  };
  for (const [what, change] of Object.entries(changes)) {
    const made = await withSlicesOffered();
    assert.deepEqual(await offersWhenAsked(made, () => change(made)), [false], what);
    assert.equal(await made.offers(), true, what);

    const unseen = await withSlicesOffered();
    unseen.docker.storages = PAGES_ONLY;
    await change(unseen).catch((error) => assert.ok(error instanceof DockerFailure));
    assert.equal(await unseen.offers(), false, what);
    assert.equal(unseen.env().FOLIWAKE_SLICES, undefined, what);
    assert.equal(typeof unseen.env().VARNISH_SLICES_SIZE, 'string', 'the memory stays');
  }
});

test('an update that Varnish does not follow stands, and says that the offer is off', T, async () => {
  const made = await withSlicesOffered();
  made.docker.storages = PAGES_ONLY;
  assert.equal(await made.update('ghcr.io/foliwake/foliwake:sha-1'), 0);
  assert.match(made.err.at(-1), /readers are not told of slices.*16 December 2026.*--offer-slices/);
});

test('an update that brings nothing new leaves the offer, unless Varnish does not keep slices apart', T, async () => {
  const made = await withSlicesOffered();
  const ups = made.ups();
  assert.equal(await made.update(), 0);
  assert.equal(made.ups(), ups + 1);
  assert.equal(await made.offers(), true);
  made.docker.storages = NO_ANSWER;
  assert.equal(await made.update(), 0);
  assert.equal(await made.offers(), false);
});

test('an update that was stopped is finished without the offer first', T, async () => {
  const made = await withSlicesOffered();
  made.docker.upFailsAfterSwitch = 'stopped';
  await assert.rejects(made.update('ghcr.io/foliwake/foliwake:sha-1'), DockerFailure);
  made.docker.upFailsAfterSwitch = null;
  const seen = await offersWhenAsked(made, () => made.update('ghcr.io/foliwake/foliwake:sha-1'));
  assert.equal(seen[0], false);
  assert.equal(await made.offers(), true);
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
  const bare = await withSlicesOffered();
  await bare.configure({ cache: 'none' });
  for (const key of SLICE_KEYS) assert.equal(bare.env()[key], undefined, key);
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

test('a line that an operator wrote before goes on working, until the flags are used', T, async () => {
  const made = await installed('none');
  made.writeEnv((text) => `FOLIWAKE_SLICES=16k\n${text}`);
  assert.equal(await made.update(), 0);
  assert.equal(await made.configure({ port: '8099' }), 0);
  assert.equal(await made.offers(), true);
  assert.match(await made.status(), /^ {2}Slices\s+set: no memory, offer; kept apart .* in Varnish: no$/m);

  const withFlags = { cache: 'varnish', cacheSlices: '64M' };
  await assertRefused(made, withFlags, /line 1: FOLIWAKE_SLICES is set outside the block.*Remove that line/);
  made.writeEnv((text) => text.replace('FOLIWAKE_SLICES=16k\n', ''));
  assert.equal(await made.configure({ ...withFlags, offerSlices: true }), 0);
  assert.equal(await made.offers(), true);
});
