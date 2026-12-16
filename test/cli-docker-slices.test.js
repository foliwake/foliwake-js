// Slices of large indexed files in `foliwake docker` (src/docker/slice-*.ts) on the fake engine: Varnish's storage for
// them, the offer to readers as a step of its own, switching off, and that nothing changes for who does neither.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import YAML from 'yaml';

import { runBackup, runRestore } from '../packages/cli/dist/docker/backup.js';
import { composeFile } from '../packages/cli/dist/docker/compose-file.js';
import { DockerFailure, DockerUsageError } from '../packages/cli/dist/docker/context.js';
import { parseEnv } from '../packages/cli/dist/docker/env-block.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { containerOf, discoverInstances } from '../packages/cli/dist/docker/instance.js';
import { runLifecycle } from '../packages/cli/dist/docker/lifecycle.js';
import { runRemove } from '../packages/cli/dist/docker/remove.js';
import { instanceStatus, statusLines } from '../packages/cli/dist/docker/report.js';
import { sliceSizeOf } from '../packages/cli/dist/docker/slice-storage.js';
import { runConfigure, runUpdate } from '../packages/cli/dist/docker/update.js';
import { FakeDocker, fakeContext } from './helpers/fake-docker.js';

const T = { timeout: 60_000 };
const IMAGE = 'ghcr.io/foliwake/foliwake:main';
const OLD = 'foliwake:old';
const OWNER = { ownerEmail: 'a@example.com' };
const SLICE_KEYS = ['VARNISH_SLICES_SIZE', 'FOLIWAKE_CACHE_SLICE_STORAGE', 'FOLIWAKE_SLICES'];

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));

/** An instance `foliwake` whose engine knows slices, and one older image on the same Docker engine. */
async function installed({ cache = 'varnish', ...request } = {}) {
  const docker = new FakeDocker({ images: { [IMAGE]: 'sha256:aaaa1111', [OLD]: 'sha256:0000dddd' } });
  docker.knowSlices.add('sha256:aaaa1111');
  const made = fakeContext({ docker });
  cleanups.push(made.remove);
  await runInstall(made.ctx, { ...OWNER, cache, ...request });
  const instance = async () => (await discoverInstances(made.ctx))[0];
  const file = (name) => path.join(made.dir, 'docker', 'foliwake', name);
  return {
    ...made,
    instance,
    file,
    read: (name) => readFileSync(file(name), 'utf8'),
    env: () => parseEnv(readFileSync(file('.env'), 'utf8')).values,
    configure: async (asked) => runConfigure(made.ctx, await instance(), asked, { rulesTimeoutMs: 20 }),
    update: async (image, pull) => {
      return runUpdate(made.ctx, await instance(), image, pull, { backup: false, rulesTimeoutMs: 20 });
    },
    status: async () => statusLines(await instanceStatus(made.ctx, await instance())).join('\n'),
    ups: () => docker.calls.filter((call) => call.args.includes('up')).length,
    containerId: async (role) => containerOf(await instance(), role)?.id,
    mark: () => docker.varnish.answer('foliwake').mark,
  };
}

const both = (made) => ({ compose: made.read('compose.yaml'), env: made.read('.env') });

/** `run` is refused with `pattern`, and neither the files nor the containers change. */
async function assertRefused(made, run, pattern) {
  const [before, ups] = [both(made), made.ups()];
  await assert.rejects(run, (error) => {
    assert.ok(error instanceof DockerUsageError, String(error));
    assert.match(error.message, pattern);
    return true;
  });
  assert.deepEqual(both(made), before);
  assert.equal(made.ups(), ups);
}

async function assertServerStarts(made) {
  const values = made.env();
  const isRefused = values.FOLIWAKE_SLICES && values.FOLIWAKE_CACHE_VCL_OUTPUT && !values.FOLIWAKE_CACHE_SLICE_STORAGE;
  assert.ok(!isRefused, 'the engine refuses to start with an offer, a Varnish and no storage for slices');
  const service = YAML.parse(made.read('compose.yaml')).services.varnish;
  if (service === undefined) return;
  assert.ok(!made.docker.varnish.mixed.has('foliwake'), 'no Varnish ever put pages among the slices');
  assert.equal(made.mark(), values.FOLIWAKE_CACHE_SLICE_STORAGE ?? null, 'Varnish runs the rules for its storages');
  const script = service.command.at(-1);
  const hasStorage = script.includes('-s "slices=malloc,');
  assert.equal(hasStorage, values.FOLIWAKE_CACHE_SLICE_STORAGE === 'slices', 'Varnish has the storage the rules name');
  const rules = hasStorage ? 'slices.vcl' : 'default.vcl';
  assert.ok(script.includes(`vcl=/etc/varnish/foliwake/${rules}\n`), 'Varnish reads the rules for its storages');
  assert.equal(values.FOLIWAKE_CACHE_VCL_OUTPUT, `/varnish/${rules}`, 'the server writes the file Varnish reads');
}

test('without slices compose.yaml is, to the byte, what the template gave before: the same CLI version writes the ' +
  'same file', T, async () => {
  for (const traces of ['none', 'jaeger']) {
    for (const cache of ['none', 'varnish']) {
      const name = `traces-${traces}-cache-${cache}.yaml`;
      const before = readFileSync(new URL(`fixtures/docker-compose/${name}`, import.meta.url), 'utf8');
      assert.equal(await composeFile({ name: 'blog', traces, cliVersion: '1.2.3', cache }), before, name);
    }
  }
});

test('without slices no setting is added, and no command asks an image or Varnish about them', T, async () => {
  const made = await installed();
  const before = both(made);
  const containers = [await made.containerId('server'), await made.containerId('cache')];
  await made.update();
  await made.configure({ cache: 'varnish' });
  assert.deepEqual(both(made), before);
  assert.deepEqual([await made.containerId('server'), await made.containerId('cache')], containers);
  for (const key of SLICE_KEYS) assert.ok(!before.env.includes(key), key);
  const status = await made.status();
  assert.match(status, /^ {2}Cache memory\s+pages 256M, slices none$/m);
  assert.doesNotMatch(status, /^ {2}Slices/m);
  for (const { args } of made.docker.calls) {
    assert.notEqual(args[0], 'run');
    assert.ok(!args.includes('node'), args.join(' '));
  }
});

test('--cache-slices: a second storage, its own file of rules, the mark seen, and nothing offered', T, async () => {
  const made = await installed();
  assert.equal(await made.configure({ cacheSlices: '256m' }), 0);
  const env = made.env();
  assert.equal(env.VARNISH_SLICES_SIZE, '256M');
  assert.equal(env.FOLIWAKE_CACHE_SLICE_STORAGE, 'slices');
  assert.equal(env.FOLIWAKE_SLICES, undefined);
  await assertServerStarts(made);
  const { varnish } = YAML.parse(made.read('compose.yaml')).services;
  const storages = '-s "malloc,$${VARNISH_SIZE:-256M}" -s "slices=malloc,$${VARNISH_SLICES_SIZE}" &';
  assert.ok(varnish.command.at(-1).includes(storages), 'the storage of the pages stays the first');
  assert.equal(varnish.environment.VARNISH_SLICES_SIZE, '${VARNISH_SLICES_SIZE}');
  const said = made.out.join('\n');
  assert.match(said, /storage of their own: up to 256M of memory, besides the pages/);
  assert.match(said, /cache is empty now/);
  assert.match(made.err.at(-1), /live sites do not answer for 10 to 20 seconds/);
  assert.match(said, /Nothing is offered to readers yet\. Next: .*configure foliwake --offer-slices/);
  const status = await made.status();
  assert.match(status, /^ {2}Cache memory\s+pages 256M, slices 256M$/m);
  assert.match(status, /^ {2}Slices\s+not offered to readers; Varnish keeps them apart from pages$/m);
});

test('the rules of an earlier activation are removed before Varnish gets the storage, and only then', T, async () => {
  const made = await installed();
  const removals = () => made.docker.calls.filter(({ args }) => args[0] === 'run' && args.includes('rm'));
  await made.configure({ cacheSlices: '256M' });
  const [removal] = removals();
  const volume = ['-v', 'foliwake_vcl:/varnish', '--entrypoint', 'rm', IMAGE, '-f', '/varnish/slices.vcl'];
  assert.deepEqual(removal.args, ['run', '--rm', '--network', 'none', ...volume]);
  const lastUp = made.docker.calls.findLast(({ args }) => args.includes('up'));
  assert.ok(made.docker.calls.indexOf(removal) < made.docker.calls.indexOf(lastUp));
  await made.configure({ offerSlices: true });
  await made.configure({ cacheSlices: '512M' });
  await made.configure({ cacheSlices: 'none' });
  assert.equal(removals().length, 1, 'the rules in use are never removed');
  await made.configure({ cacheSlices: '256M' });
  assert.equal(removals().length, 2);
  await assertServerStarts(made);
  const bare = await installed({ cache: 'none' });
  await bare.configure({ cache: 'varnish', cacheSlices: '256M' });
  const runs = bare.docker.calls.filter(({ args }) => args[0] === 'run');
  assert.ok(!runs.some(({ args }) => args.includes('rm')), 'a volume that is not there is not made');
});

test('--cache-slices: sizes, and what is refused before anything changes', T, async () => {
  for (const [typed, size] of [
    ['256M', '256M'],
    ['1g', '1G'],
    ['none', null],
  ])
    assert.equal(sliceSizeOf(typed), size);
  for (const typed of ['', '0M', '256', '256MB', '1.5G', '-1M', '12k', '1M,x', '$(id)M'])
    assert.throws(() => sliceSizeOf(typed), DockerUsageError, typed);
  const made = await installed();
  await assertRefused(made, () => made.configure({ cacheSlices: 'lots' }), /must be a size such as 256M or 1G/);
  const bare = await installed({ cache: 'none' });
  await assertRefused(bare, () => bare.configure({ cacheSlices: '256M' }), /needs a Varnish.*--cache varnish/);
  await assertRefused(
    made,
    () => made.configure({ cache: 'none', cacheSlices: '256M' }),
    /needs a Varnish, and foliwake has none/,
  );
  assert.equal(await bare.configure({ cache: 'varnish', cacheSlices: '64M' }), 0, 'both in one command');
  await assertServerStarts(bare);
});

test('an engine image that does not know slices is refused before anything changes', T, async () => {
  const made = await installed();
  made.docker.knowSlices.clear();
  await assertRefused(made, () => made.configure({ cacheSlices: '256M' }), /too old for slices.*Nothing was changed/);
  await assertRefused(made, () => made.configure({ offerSlices: true }), /too old for slices/);
  const asked = made.docker.calls.filter((call) => call.args[0] === 'run');
  assert.ok(asked.every(({ args }) => args.includes('--rm') && args.includes('none') && args.at(-2) === IMAGE));
  made.docker.knowSlices.add('sha256:aaaa1111');
  await assertRefused(made, () => made.configure({ cacheSlices: '256M', image: OLD }), /foliwake:old\) is too old/);
  assert.equal(made.env().FOLIWAKE_IMAGE, IMAGE);
});

test('an image that gives no clear answer stops the command: slices are neither switched on nor off', T, async () => {
  const unclear = [
    { code: 125, stdout: '', stderr: 'docker: SECRET=of-the-daemon' },
    { code: 137, stdout: '', stderr: '' },
    { code: 2, stdout: '', stderr: 'SECRET=value: something else is wrong' },
    { code: 1, stdout: '', stderr: 'FOLIWAKE_STORAGE_ENDPOINT' },
    { code: 0, stdout: 'FOLIWAKE_CACHE_SLICE_STORAGE', stderr: '' },
  ];
  const off = await installed();
  const on = await installed();
  await on.configure({ cacheSlices: '256M' });
  await on.configure({ offerSlices: true });
  const attempts = [
    [off, () => off.configure({ cacheSlices: '256M' })],
    [on, () => on.configure({ traces: 'jaeger' })],
    [on, () => on.update()],
  ];
  for (const imageAnswers of unclear) {
    for (const [made, run] of attempts) {
      made.docker.imageAnswers = imageAnswers;
      const [before, ups] = [both(made), made.ups()];
      await assert.rejects(run, (error) => {
        assert.ok(error instanceof DockerFailure);
        assert.match(error.message, /cannot be told whether .* knows slices.*code \d+.*Nothing was changed/);
        assert.doesNotMatch(error.message, /SECRET/);
        return true;
      });
      assert.deepEqual(both(made), before);
      assert.equal(made.ups(), ups);
    }
  }
});

test('a Varnish that does not show the mark: the command says why and fails, and nothing is offered', T, async () => {
  const answered = (answer) => ({ code: 0, stdout: JSON.stringify(answer), stderr: '' });
  const cases = [
    [answered({ mark: null }), /answers, but not with the rules for slices/],
    [answered({ refused: 'ECONNREFUSED' }), /does not answer \(ECONNREFUSED\)/],
    [answered({ refused: 'SECRET=value\n' }), /does not answer \(no readable answer\)/],
    [answered({ mark: 'SECRET' }), /runs rules for another storage/],
    [answered({ mark: '1' }), /runs rules for another storage/],
    [answered({ mark: 'storage=pages; feature=slices' }), /runs rules for another storage/],
    [answered(null), /no readable answer/],
    [{ code: 0, stdout: 'SECRET', stderr: '' }, /no readable answer/],
    [{ code: 1, stdout: '', stderr: 'SECRET=value' }, /could not ask it, code 1/],
  ];
  for (const [answer, pattern] of cases) {
    const made = await installed();
    made.docker.varnishAnswers = answer;
    await assert.rejects(made.configure({ cacheSlices: '256M' }), (error) => {
      assert.ok(error instanceof DockerFailure);
      assert.match(error.message, pattern);
      assert.match(error.message, /settings of foliwake were applied.*Nothing is offered.*foliwake-varnish-1/s);
      assert.match(error.message, /To go back: .*--cache-slices none/);
      assert.doesNotMatch(error.message, /SECRET/);
      return true;
    });
    assert.equal(made.env().FOLIWAKE_SLICES, undefined);
    await assertRefused(made, () => made.configure({ offerSlices: true }), pattern);
    const status = JSON.stringify(await instanceStatus(made.ctx, await made.instance()));
    assert.match(status, pattern);
    assert.doesNotMatch(status, /SECRET/);
    const shown = await made.status();
    assert.match(shown, /^ {2}Slices\s+not offered to readers; not kept apart: /m);
    assert.match(shown, pattern);
    assert.doesNotMatch(shown, /SECRET/);
  }
});

test('--offer-slices: refused without the storage; then on, and Varnish is left as it runs', T, async () => {
  const made = await installed();
  await assertRefused(
    made,
    () => made.configure({ offerSlices: true }),
    /no storage for slices.*Nothing was changed.*--cache-slices 256M/,
  );
  await made.configure({ cacheSlices: '256M' });
  const [server, cache] = [await made.containerId('server'), await made.containerId('cache')];
  assert.equal(await made.configure({ offerSlices: true }), 0);
  assert.equal(made.env().FOLIWAKE_SLICES, '16k');
  assert.equal(await made.containerId('cache'), cache, 'Varnish runs on, with what it has cached');
  assert.notEqual(await made.containerId('server'), server);
  assert.match(made.out.join('\n'), /Slices are offered for every site of this server/);
  assert.match(await made.status(), /^ {2}Slices\s+offered to readers; Varnish keeps them apart from pages$/m);
  await assertServerStarts(made);
});

test('--offer-slices is a step of its own: not together with any other setting', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  const others = [
    { cacheSlices: '512M' },
    { cache: 'varnish' },
    { cachePort: '8095' },
    { image: OLD },
    { bind: '0.0.0.0' },
    { traces: 'jaeger' },
    { port: '8099' },
    { domain: 'example.com' },
  ];
  for (const other of others) {
    await assertRefused(made, () => made.configure({ ...other, offerSlices: true }), /a step of its own/);
  }
});

test('another size, another port and other settings keep the storage and the offer', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  await made.configure({ offerSlices: true });
  await made.configure({ cacheSlices: '1G' });
  await made.configure({ cachePort: '8095' });
  await made.configure({ traces: 'jaeger' });
  const env = made.env();
  assert.equal(env.VARNISH_SLICES_SIZE, '1G');
  assert.equal(env.VARNISH_PORT, '8095');
  assert.equal(env.FOLIWAKE_SLICES, '16k');
  await assertServerStarts(made);
});

test('switching off works in one step from any state, and leaves the files as they were', T, async () => {
  const steps = [
    [{ cacheSlices: 'none' }],
    [{ offerSlices: false }, { cacheSlices: 'none' }],
    [{ offerSlices: false, cacheSlices: 'none' }],
    [{ cacheSlices: 'none' }, { offerSlices: false }],
    [{ cache: 'none' }, { cache: 'varnish' }],
  ];
  for (const order of steps) {
    const made = await installed();
    const before = both(made);
    await made.configure({ cacheSlices: '256M' });
    await made.configure({ offerSlices: true });
    for (const step of order) {
      assert.equal(await made.configure(step), 0);
      await assertServerStarts(made);
      assert.equal(made.env().FOLIWAKE_SLICES, undefined, JSON.stringify(step));
    }
    assert.deepEqual(both(made), before, JSON.stringify(order));
    assert.match(made.out.join('\n'), /no longer offered: readers use ranges/);
  }
});

test('an instance without Varnish: the offer is allowed and says what it means; a Varnish is added after ' +
  'it is withdrawn', T, async () => {
  const made = await installed({ cache: 'none' });
  assert.equal(await made.configure({ offerSlices: true }), 0);
  assert.match(made.out.join('\n'), /no Varnish: only browsers keep slices/);
  assert.match(await made.status(), /^ {2}Slices\s+offered to readers; no Varnish keeps them$/m);
  assert.equal(await made.configure({ cache: 'none' }), 0);
  assert.equal(made.env().FOLIWAKE_SLICES, undefined, '--cache none takes this offer away too');
  assert.equal(await made.configure({ offerSlices: true }), 0);
  await assertRefused(made, () => made.configure({ cache: 'varnish' }), /offers slices without a Varnish/);
  await assertRefused(made, () => made.configure({ cache: 'varnish', cacheSlices: '64M' }), /--no-offer-slices/);
  assert.equal(await made.configure({ cache: 'varnish', cacheSlices: '64M', offerSlices: false }), 0);
  await assertServerStarts(made);
  assert.equal(await made.configure({ offerSlices: true }), 0);
});

test('update to an image that does not know slices takes the storage and the offer away in the same step, and ' +
  'says how to get them back', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  await made.configure({ offerSlices: true });
  const ups = made.ups();
  assert.equal(await made.update(OLD, 'missing'), 0);
  assert.equal(made.ups(), ups + 1);
  for (const key of SLICE_KEYS) assert.equal(made.env()[key], undefined, key);
  await assertServerStarts(made);
  const again = /foliwake:old is too old for slices.*--cache-slices 256M`, then `.*--offer-slices`/;
  assert.match(made.err.join('\n'), again);
  assert.equal(await made.update(IMAGE), 0);
  assert.equal(await made.configure({ cacheSlices: '256M' }), 0);
  assert.equal(await made.configure({ offerSlices: true }), 0);
});

test('configure --image does the same; an update to an image that knows slices keeps them', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  made.docker.pullTo = 'sha256:cccc2222';
  made.docker.knowSlices.add('sha256:cccc2222');
  assert.equal(await made.update(), 0);
  assert.equal(made.env().VARNISH_SLICES_SIZE, '256M');
  assert.equal(await made.configure({ image: OLD }), 0);
  assert.equal(made.env().VARNISH_SLICES_SIZE, undefined);
  await assertServerStarts(made);
});

test('an update that fails at the pull, the question to the image or the backup changes no file', T, async () => {
  const failures = [
    (docker) => (docker.pullFails = 'denied'),
    (docker) => (docker.imageAnswers = { code: 137, stdout: '', stderr: '' }),
    (docker) => (docker.helperFails = 'no space left'),
  ];
  for (const breakIt of failures) {
    const made = await installed();
    await made.configure({ cacheSlices: '256M' });
    await made.configure({ offerSlices: true });
    const [before, ups, said] = [both(made), made.ups(), made.err.length];
    breakIt(made.docker);
    const pull = made.docker.pullFails ? 'always' : 'missing';
    await assert.rejects(runUpdate(made.ctx, await made.instance(), OLD, pull), DockerFailure);
    assert.deepEqual(both(made), before);
    assert.equal(made.ups(), ups);
    assert.doesNotMatch(made.err.slice(said).join('\n'), /switched off/);
    assert.equal(made.mark(), 'slices');
  }
});

test('an update on the same image name that fails after the pull: the name stands for the image it had, and the ' +
  'instance starts as it was', T, async () => {
  const failures = [
    (docker) => (docker.imageAnswers = { code: 137, stdout: '', stderr: '' }),
    (docker) => (docker.helperFails = 'no space left'),
  ];
  for (const breakIt of failures) {
    const made = await installed();
    await made.configure({ cacheSlices: '256M' });
    await made.configure({ offerSlices: true });
    const before = both(made);
    // The registry moved the name back to an engine that does not know slices.
    made.docker.pullTo = 'sha256:0000dddd';
    breakIt(made.docker);
    await assert.rejects(runUpdate(made.ctx, await made.instance(), undefined), DockerFailure);
    assert.deepEqual(both(made), before);
    assert.equal(made.docker.images[IMAGE], 'sha256:aaaa1111');
    const files = ['-f', made.file('compose.yaml'), '--env-file', made.file('.env')];
    await runRemoveContainers(made);
    await made.ctx.docker.run(['compose', '-p', 'foliwake', ...files, 'up', '-d']);
    await assertServerStarts(made);
    assert.equal(made.mark(), 'slices');
  }
});

/** As `docker compose down` by hand: the next `up` makes every container anew. */
const runRemoveContainers = (made) => made.ctx.docker.run(['compose', '-p', 'foliwake', 'down']);

test('an update on the same image name switches it in the end, with the backup by the new image', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  made.docker.pullTo = 'sha256:0000dddd';
  assert.equal(await runUpdate(made.ctx, await made.instance(), undefined), 0);
  assert.equal(made.docker.images[IMAGE], 'sha256:0000dddd');
  assert.equal(containerOf(await made.instance(), 'server').imageId, 'sha256:0000dddd');
  const [[, helper]] = [...made.docker.helpers];
  assert.ok(helper.args.includes('sha256:0000dddd'));
  await assertServerStarts(made);
});

/** Runs `asked` while Compose stops before any service, or after `service`; the settings are written by then. */
async function interrupted(made, asked, service) {
  if (service === null) made.docker.upFails = 'interrupted';
  else made.docker.upStopsAfter = service;
  await assert.rejects(made.configure(asked), DockerFailure);
  made.docker.upFails = null;
  made.docker.upStopsAfter = null;
}

test('switching off or on that was interrupted can be done again or taken back, at every point', T, async () => {
  const size = { cacheSlices: '256M' };
  const none = { cacheSlices: 'none' };
  for (const service of [null, 'foliwake']) {
    for (const next of [size, none]) {
      const off = await installed();
      await off.configure(size);
      await interrupted(off, none, service);
      assert.equal(await off.configure(next), 0, `off, interrupted after ${service}, then ${next.cacheSlices}`);
      await assertServerStarts(off);

      const on = await installed();
      await on.configure(size);
      await on.configure(none);
      await interrupted(on, size, service);
      assert.equal(await on.configure(next), 0, `on, interrupted after ${service}, then ${next.cacheSlices}`);
      await assertServerStarts(on);
    }
  }
});

test('the offer is refused while the settings ask for another Varnish than the one that runs', T, async () => {
  const pending = {
    'another size, interrupted': (made) => interrupted(made, { cacheSlices: '512M' }, null),
    'another size, interrupted after the server': (made) => interrupted(made, { cacheSlices: '512M' }, 'foliwake'),
    'another port, interrupted': (made) => interrupted(made, { cachePort: '8095' }, null),
    'the memory of the pages, in .env': (made) =>
      writeFileSync(made.file('.env'), `VARNISH_SIZE=64M\n${made.read('.env')}`),
    'another version of the CLI': (made) => (made.ctx.cliVersion = '9.9.9'),
  };
  for (const [what, change] of Object.entries(pending)) {
    const made = await installed();
    await made.configure({ cacheSlices: '256M' });
    const cache = await made.containerId('cache');
    await change(made);
    const refusal = /not started with the settings it has now.*Finish that change first: .*--cache-slices (256|512)M/;
    await assertRefused(made, () => made.configure({ offerSlices: true }), refusal);
    assert.equal(await made.containerId('cache'), cache, what);
    assert.equal(await made.configure({ cacheSlices: made.env().VARNISH_SLICES_SIZE }), 0, 'the command it names');
    const settled = await made.containerId('cache');
    assert.equal(await made.configure({ offerSlices: true }), 0, what);
    assert.equal(await made.containerId('cache'), settled, 'Varnish stays through the offer');
    await assertServerStarts(made);
  }
});

test('a failed pull of an update puts the files back, the settings of slices too', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  const before = both(made);
  made.docker.pullFails = 'denied';
  await assert.rejects(made.update('ghcr.io/foliwake/foliwake:sha-1'), DockerFailure);
  assert.deepEqual(both(made), before);
});

test('backup and restore hold the data only: the settings of slices stay with the instance', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  await made.configure({ offerSlices: true });
  const before = both(made);
  const archive = path.join(made.dir, 'data.tar.gz');
  assert.equal(await runBackup(made.ctx, await made.instance(), archive), 0);
  await runLifecycle(made.ctx, await made.instance(), 'stop');
  assert.match(await made.status(), /^ {2}Slices\s+offered to readers; Varnish was not asked \(not running\)$/m);
  assert.equal(await runRestore(made.ctx, await made.instance(), { from: archive, replace: true }), 0);
  await runLifecycle(made.ctx, await made.instance(), 'start');
  assert.deepEqual(both(made), before);
  assert.match(await made.status(), /^ {2}Slices\s+offered to readers; Varnish keeps them apart from pages$/m);
});

test('remove and a new install on the kept data start without slices', T, async () => {
  const made = await installed();
  await made.configure({ cacheSlices: '256M' });
  await runRemove(made.ctx, await made.instance(), { yes: true });
  assert.equal(await runInstall(made.ctx, { cache: 'varnish' }), 0);
  for (const key of SLICE_KEYS) assert.equal(made.env()[key], undefined, key);
  await assertServerStarts(made);
});

test('a compose.yaml edited by hand is written anew, as by every configure; lines of .env set by hand are ' +
  'refused', T, async () => {
  const made = await installed();
  const byHand = made.read('compose.yaml').replace(' &\n', ' -s "slices=malloc,64M" &\n');
  assert.match(byHand, /slices=malloc,64M/);
  writeFileSync(made.file('compose.yaml'), byHand);
  assert.equal(await made.configure({ cacheSlices: '256M' }), 0);
  const compose = made.read('compose.yaml');
  assert.equal(compose.split('slices=malloc,').length, 2, 'one storage for slices');
  assert.doesNotMatch(compose, /64M/);
  writeFileSync(made.file('.env'), `FOLIWAKE_SLICES=16k\n${made.read('.env')}`);
  await assertRefused(made, () => made.configure({ offerSlices: true }), /line 1: FOLIWAKE_SLICES is set outside/);
});
