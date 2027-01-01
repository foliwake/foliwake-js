// `foliwake site reset-storage` on a site with a media catalog: the plan says that the reset is refused, not that the
// storage is deleted, and nobody is asked to confirm it.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const CATALOG = {
  code: 'RESET_STORAGE_CATALOG',
  category: 'refused',
  retryable: false,
  message: 'The storage of this site holds a media catalog.',
};
const PLAN = {
  site: 'my-site',
  confirm: 'my-site',
  live: null,
  preview: null,
  history: null,
  storage: { kind: 's3', objects: 12, bytes: 2048, truncated: false, prefix: '' },
  storageProblem: null,
  unfinishedOperations: 0,
  code: { rev: null, from: 'head' },
  sources: [],
  steps: ['archive-state', 'clear-storage'],
  resume: null,
};

let plan = PLAN;
let server;
let home;
before(async () => {
  server = await startFakeCoreServer({ handlers: { 'sites.resetStoragePlan': () => plan } });
  home = await cliHome();
});
after(async () => {
  await server?.close();
  await home?.cleanup();
});

const reset = (...args) => {
  const env = { ...home.env, FOLIWAKE_SERVER: server.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  return runCli(['site', 'reset-storage', '--site', 'my-site', ...args], { cwd: home.cwd, env });
};
const asked = () => server.requests.some(({ url, path }) => /resetStorage$/.test(url ?? path ?? ''));

test('a site with a catalog: the plan says so, and nothing is asked or sent', async () => {
  plan = { ...PLAN, storageProblem: CATALOG };
  const planned = await reset('--dry-run');
  assert.equal(planned.code, 0, planned.stderr);
  assert.match(planned.stdout, /12 object\(s\).*; the reset is refused, see below\./);
  assert.match(planned.stdout, /This reset is refused \(RESET_STORAGE_CATALOG\): .* media catalog/);
  assert.doesNotMatch(planned.stdout, /DELETED/);
  for (const more of [[], ['--confirm', 'my-site']]) {
    const run = await reset(...more);
    assert.equal(run.code, 1, run.stdout);
    assert.match(run.stderr, /RESET_STORAGE_CATALOG/);
  }
  assert.equal(asked(), false);
});

test('a site without one: the plan says what is deleted', async () => {
  plan = PLAN;
  assert.match((await reset('--dry-run')).stdout, /12 object\(s\), 2 KiB, the whole bucket of this site: DELETED\./);
});
