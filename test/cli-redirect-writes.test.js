import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, before, beforeEach, after } from 'node:test';
import { typeInto } from './helpers/batch-project.js';
import { BIN, cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';
import { SR, SR_OLD, siteStatus, operation, releaseResult } from './fixtures/cli-answers.js';
import { createRemoteCaller } from '../packages/cli/dist/remote/remote-caller.js';
import { publishProject } from '../packages/cli/dist/project-publish.js';

const site = 'my-site';
const expect = { live: SR, preview: SR_OLD };
const omitted = {
  change: 'omitted',
  at: { source: 'content', path: 'moves.csv', row: 41, tab: null },
  code: 'REDIRECT_TARGET_MISSING',
};
const removed = { change: 'removed', withheld: true, removedIfPagesOnly: true };
const review = { ...expect, redirectReview: 'proof', omitted: 1, total: 2, rows: [omitted, removed], cursor: null };
const status = {
  ...siteStatus,
  preview: { site_release: SR_OLD },
  previewVersion: { site_release: SR_OLD, inputs: { content: { snapshot: 'snap1' } } },
};
const report = { accepted: true, errors: 0, rows: 12, notes: 0, omitted: 1, examples: [] };
const changes = { live: SR, preview: SR_OLD, pages: [{ id: 'news', path: '/news', change: 'new' }] };
let home, fake, env, finished;
const run = (...args) => runCli(args, { env, cwd: home.cwd });
const writes = () =>
  fake.requests.filter((r) => ['/api/rpc/channels.publish', '/api/rpc/channels.unpublish'].includes(r.path));
const publish = ['publish', '--redirects'];
const unpublish = ['page', 'unpublish', 'news', '--redirects', '--latest-live'];
const yes = ['--yes', '--accept-omissions'];

before(async () => {
  home = await cliHome();
  fake = await startFakeCoreServer();
  env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  const folder = path.join(home.cwd, '.foliwake');
  await mkdir(folder);
  const link = { site, server: fake.origin, org: 'acme-org' };
  await writeFile(path.join(folder, 'connection.json'), JSON.stringify(link));
  await writeFile(path.join(folder, 'last-preview.json'), JSON.stringify({ ...link, siteRelease: SR_OLD }));
});
after(async () => {
  await fake.close();
  await home.cleanup();
});
beforeEach(() => {
  fake.requests.length = 0;
  finished = operation('publish', { ...releaseResult, accepted: { pages: false, redirects: true }, redirects: report });
  Object.assign(fake.handlers, {
    'sites.status': () => status,
    'channels.changes': () => changes,
    'redirects.list': () => ({ ...expect, total: 0, rows: [], cursor: null }),
    'redirects.review': ({ cursor }) =>
      cursor ? { ...review, rows: [removed] } : { ...review, rows: [omitted], cursor: 'more' },
    'channels.publish': () => finished,
    'channels.unpublish': () => finished,
    'channels.preview': () => finished,
    'operations.wait': () => finished,
  });
});

test('refresh uses selected server sources alone or with page IDs, and names the recorded snapshot', async () => {
  finished = operation('preview', { ...releaseResult, siteRelease: SR_OLD, redirects: report });
  const text = await run('preview', '--redirects');
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /snapshot snap1/);
  assert.deepEqual(fake.rpcCalls('channels.preview')[0].input, {
    site,
    pages: [],
    expect: { preview: SR_OLD },
    includeRedirects: true,
  });
  const json = await run('preview', '--redirects', '--page', 'news', '--json');
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(json.json, { operation: finished, inputs: status.previewVersion.inputs, siteRelease: SR_OLD });
  assert.deepEqual(fake.rpcCalls('channels.preview')[1].input.pages, ['news']);
  assert.equal(fake.rpcCalls('sources.push').length, 0);
});

for (const command of [publish, unpublish]) {
  test(command.join(' ') + ' requires both consents and shows every omitted row', async () => {
    for (const flags of [
      [],
      ['--accept-omissions'],
      ['--yes'],
      ['--yes=false', '--accept-omissions'],
      ['--yes', '--accept-omissions=false'],
    ]) {
      const result = await run(...command, ...flags, '--json');
      assert.equal(result.code, 2, JSON.stringify(result));
      if (!flags.join('').includes('=')) assert.deepEqual(result.json.review, review);
    }
    const text = await run(...command, '--all');
    assert.equal(text.code, 2, text.stderr);
    assert.match(text.stdout, /moves.csv row 41/);
    assert.match(text.stdout, /restricted address/);
    assert.equal(writes().length, 0);
  });

  test(
    command.join(' ') + ' sends exactly the reviewed page set and proof, and reports partial acceptance',
    async () => {
      const takingOff = command === unpublish;
      finished = operation(takingOff ? 'unpublish' : 'publish', {
        ...releaseResult,
        accepted: { pages: true, redirects: false },
      });
      const args = takingOff ? command : [...command, '--page', '/news'];
      const result = await run(...args, ...yes, '--json');
      assert.equal(result.code, 1, JSON.stringify(result));
      assert.deepEqual(result.json.review, review);
      assert.deepEqual(result.json.operation, finished);
      assert.deepEqual(fake.rpcCalls('redirects.review')[0].input, {
        site,
        expect,
        pages: ['news'],
        ...(takingOff ? { unpublish: true } : {}),
      });
      assert.deepEqual(writes()[0].input, {
        site,
        expect,
        pages: ['news'],
        includeRedirects: true,
        redirectReview: 'proof',
        acceptRedirectOmissions: true,
      });
      if (!takingOff) assert.equal(result.json.outcome, 'partial');
      const text = await run(...args, ...yes);
      assert.match(text.stderr + text.stdout, /requested redirects were not accepted/);
    },
  );
}

test('redirects alone never include default pages, stale or incomplete reviews never write', async () => {
  const result = await run(...publish, ...yes, '--json');
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes()[0].input.pages, []);
  for (const changed of [{ redirectReview: 'other' }, { live: 'moved' }, { omitted: 0 }]) {
    fake.handlers['redirects.review'] = ({ cursor }) =>
      cursor ? { ...review, rows: [removed], ...changed } : { ...review, rows: [omitted], cursor: 'next' };
    assert.equal((await run(...publish, ...yes)).code, 1);
  }
  assert.equal(writes().length, 1);
});

test('a terminal sees omissions before deciding, and a no or a hidden raw request never publishes', async () => {
  const lines = [];
  const io = {
    callerFor: (origin) => createRemoteCaller({ origin, token: FAKE_TOKEN }),
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
  };
  const request = { cwd: home.cwd, env, paths: [], yes: false, redirects: true };
  const confirm = async (question) => {
    assert.match(lines.join(' '), /moves.csv row 41/);
    assert.match(question, /leave out 1 row\?/);
    return false;
  };
  const result = await publishProject({ ...request, confirm }, io);
  assert.equal(result.outcome, 'nothing');
  const raw = JSON.stringify({ site, pages: ['news'], includeRedirects: true, acceptRedirectOmissions: true, expect });
  assert.equal((await run('page', 'unpublish', 'news', '--input', raw, '--yes')).code, 2);
  assert.equal(writes().length, 0);
});

test('an older server cannot trigger a legacy write or a fallback to single GETs', async () => {
  const message = 'This server does not support the redirects commands.';
  const unknown = () => {
    throw {
      status: 404,
      coreError: { code: 'PROCEDURE_UNKNOWN', category: 'not_found', retryable: false, message: 'unknown' },
    };
  };
  Object.assign(fake.handlers, {
    'redirects.check': () => ({ accepted: true, examples: [] }),
    'redirects.list': unknown,
    'redirects.testBatch': unknown,
    'redirects.review': unknown,
  });
  const commands = [
    ['redirects', 'check'],
    ['redirects', 'list'],
    ['redirects', 'test', '/old'],
    ['preview', '--redirects'],
    [...publish, ...yes],
    [...unpublish, ...yes],
  ];
  for (const args of commands) {
    const result = await run(...args);
    assert.equal(result.code, 1, JSON.stringify(result));
    assert.ok(result.stderr.includes(message), result.stderr);
    assert.doesNotMatch(result.stderr, /PROCEDURE_UNKNOWN|--debug/);
  }
  assert.equal(writes().length, 0);
  assert.equal(fake.rpcCalls('channels.preview').length, 0);
  assert.equal(fake.rpcCalls('redirects.test').length, 0);
});

test('a clean review needs only --yes and never sends permission to omit rows', async () => {
  const clean = { ...review, omitted: 0, total: 1, rows: [removed] };
  fake.handlers['redirects.review'] = () => clean;
  const refused = await run(...publish, '--json');
  assert.equal(refused.code, 2);
  assert.deepEqual(refused.json.review, clean);
  assert.equal(writes().length, 0);
  const result = await run(...publish, '--yes', '--json');
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes()[0].input, { site, expect, pages: [], includeRedirects: true, redirectReview: 'proof' });
});

test('all omissions are available before any write while normal output remains short', async () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ ...omitted, at: { ...omitted.at, row: i + 2 } }));
  const many = { ...review, rows, total: 120, omitted: 120 };
  fake.handlers['redirects.review'] = ({ cursor }) =>
    cursor ? { ...many, rows: rows.slice(100) } : { ...many, rows: rows.slice(0, 100), cursor: 'next' };
  const text = await run(...publish);
  assert.equal(text.code, 2);
  assert.match(text.stdout, /105 more/);
  assert.ok(text.stdout.split('\n').length < 24);
  const full = await run(...publish, '--all');
  assert.match(full.stdout, /row 121/);
  assert.deepEqual((await run(...publish, '--json')).json.review, many);
  assert.equal(writes().length, 0);
});

test('terminal agreement covers exactly the review shown for taking a page off live', async () => {
  const options = { cwd: home.cwd, env };
  finished = operation('unpublish', { ...releaseResult, accepted: { pages: true, redirects: true } });
  const decline = await typeInto(unpublish, options, 'n', 'leave out 1 row', BIN);
  assert.equal(decline.code, 0, decline.stderr);
  assert.match(decline.stdout, /moves.csv row 41/);
  assert.equal(writes().length, 0);
  const accept = await typeInto(unpublish, options, 'y', 'leave out 1 row', BIN);
  assert.equal(accept.code, 0, accept.stderr);
  assert.match(accept.stdout, /moves.csv row 41/);
  assert.deepEqual(
    writes().map((call) => call.input),
    [{ site, expect, pages: ['news'], includeRedirects: true, redirectReview: 'proof', acceptRedirectOmissions: true }],
  );
});
