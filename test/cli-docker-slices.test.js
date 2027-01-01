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
import { finishSlices } from '../packages/cli/dist/docker/slices.js';
import { runConfigure, runUpdate } from '../packages/cli/dist/docker/update.js';
import { fakeContext } from './helpers/fake-docker.js';

const T = { timeout: 30_000 };
const SLICE_KEYS = ['VARNISH_SLICES_SIZE', 'FOLIWAKE_CACHE_SLICE_STORAGE', 'FOLIWAKE_SLICES'];
const PAGES_ONLY = { code: 0, stdout: 'Storage devices:\n\tstorage.Transient = malloc\n\tstorage.s0 = malloc\n' };
/** Varnish does not answer, or its container does not run. */
const NO_ANSWER = { code: 1, stdout: '', stderr: '' };

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));

async function installed(cache = 'varnish') {
  const made = fakeContext();
  cleanups.push(made.remove);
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

test('without slices no setting names them, and status says nothing of them', T, async () => {
  const made = await installed();
  for (const key of SLICE_KEYS) assert.equal(made.env()[key], undefined, key);
  assert.doesNotMatch(await made.status(), /Slices/);
});

test('status tells of memory that Varnish still has after slices were switched off', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '64M' });
  const withSlices = { code: 0, stdout: 'storage.s0.g_bytes\nstorage.slices.g_bytes\n', stderr: '' };
  assert.equal(await made.configure({ cacheSlices: 'none' }), 0);
  assert.doesNotMatch(await made.status(), /Slices/);
  made.docker.storages = withSlices;
  assert.match(await made.status(), /Slices\s+set: no memory, no offer; Varnish has memory for them now: yes$/m);
});

test('--cache-slices gives Varnish the storage and offers nothing; --offer-slices is the next step', T, async () => {
  const made = await installed();
  assert.equal(await made.configure({ cacheSlices: '256m' }), 0);
  const { VARNISH_SLICES_SIZE, FOLIWAKE_CACHE_SLICE_STORAGE, FOLIWAKE_SLICES } = made.env();
  assert.deepEqual([VARNISH_SLICES_SIZE, FOLIWAKE_CACHE_SLICE_STORAGE, FOLIWAKE_SLICES], ['256M', 'slices', undefined]);
  assert.match(made.out.at(-1), /Readers are not told yet\. Next: `foliwake docker configure foliwake --offer-slices`/);
  assert.match(await made.status(), /^ {2}Slices\s+set: 256M memory, no offer; Varnish has memory for them now: yes$/m);

  assert.equal(await made.configure({ offerSlices: true }), 0);
  assert.equal(made.env().FOLIWAKE_SLICES, '16k');
  assert.equal(await made.offers(), true);
  assert.match(await made.status(), /^ {2}Slices\s+set: 256M memory, offer; Varnish has memory for them now: yes$/m);
});

test('the offer is refused before anything changes, until Varnish was seen with memory for slices', T, async () => {
  const made = await installed();
  await assertRefused(made, { offerSlices: true }, /no memory for slices in Varnish.*--cache-slices 256M/);
  await assertRefused(
    made,
    { offerSlices: true, cacheSlices: '64M' },
    /was not seen .*Nothing was changed.*slices 64M/,
  );
  await made.configure({ cacheSlices: '64M' });
  for (const [answer, state] of [
    [PAGES_ONLY, 'no'],
    [NO_ANSWER, 'not known'],
  ]) {
    made.docker.storages = answer;
    await assertRefused(
      made,
      { offerSlices: true },
      /was not seen .*Nothing was changed.*docker logs foliwake-varnish-1/,
    );
    const line = new RegExp(`set: 64M memory, no offer; Varnish has memory for them now: ${state}$`, 'm');
    assert.match(await made.status(), line);
  }
  made.docker.storages = null;
  await assertRefused(made, { offerSlices: true, cacheSlices: 'none' }, /no memory for slices/);
  await assertRefused(made, { offerSlices: true, cache: 'none' }, /no memory for slices/);
  assert.equal(await made.configure({ offerSlices: true, cacheSlices: '1G' }), 0, 'both, when Varnish has it');
});

test('updates and other settings leave the offer as it is set, and start the server once', T, async () => {
  const changes = {
    'the same image': (made) => made.update(),
    'another image': (made) => made.update('ghcr.io/foliwake/foliwake:sha-1'),
    'configure --image': (made) => made.configure({ image: 'ghcr.io/foliwake/foliwake:sha-1' }),
    'another size': (made) => made.configure({ cacheSlices: '1G' }),
    'another port': (made) => made.configure({ cachePort: '8095' }),
  };
  for (const [what, change] of Object.entries(changes)) {
    const made = await withSlicesOffered();
    // Only another size waits for Varnish; the others do not depend on what it has.
    if (what !== 'another size') made.docker.storages = PAGES_ONLY;
    const ups = made.ups();
    assert.equal(await change(made), 0, what);
    assert.equal(made.ups(), ups + 1, what);
    assert.equal(made.env().FOLIWAKE_SLICES, '16k', what);
    assert.equal(await made.offers(), true, what);
  }
});

test('a Varnish that does not get the memory fails the command, with the way back', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  for (const answer of [PAGES_ONLY, NO_ANSWER]) {
    made.docker.storages = answer;
    await assert.rejects(finishSlices(made.ctx, 'foliwake', { cacheSlices: '256M' }, 20), (error) => {
      assert.ok(error instanceof DockerFailure);
      assert.match(error.message, /was not seen to have memory.*same command again.*--cache-slices none/);
      return true;
    });
  }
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

test(
  'a line that an operator wrote goes on working; every flag of slices names it and changes nothing',
  T,
  async () => {
    const line = 'FOLIWAKE_SLICES=16k\n';
    const places = {
      'line 1': (text) => `${line}${text}`,
      // As an earlier build wrote the file: its header, its keys, then the operator's lines.
      'line \\d+': (text) => {
        const keys = text.split('\n').filter((each) => /^[A-Z]/.test(each));
        return `# Written by \`foliwake docker\`\n${keys.join('\n')}\n${line}`;
      },
    };
    const flags = [
      { cache: 'varnish', cacheSlices: '64M' },
      { cacheSlices: 'none' },
      { offerSlices: true },
      { offerSlices: false },
    ];
    for (const [place, write] of Object.entries(places)) {
      const made = await installed('none');
      made.writeEnv(write);
      for (const request of flags) {
        await assertRefused(made, request, new RegExp(`${place}: FOLIWAKE_SLICES is set outside.*Remove that line`));
      }
      assert.equal(await made.update(), 0);
      assert.equal(await made.configure({ port: '8099' }), 0);
      assert.equal(made.files().env.split(line).length, 2, 'the line is there once');
      assert.equal(made.env().FOLIWAKE_SLICES, undefined, 'and not in the block');
      assert.equal(await made.offers(), true);
      assert.match(await made.status(), /^ {2}Slices\s+set: no memory, offer; Varnish has memory for them now: no$/m);

      made.writeEnv((text) => text.replace(line, ''));
      assert.equal(await made.configure({ cache: 'varnish', cacheSlices: '64M' }), 0);
    }
  },
);
