import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, before, beforeEach, after } from 'node:test';
import { typeInto } from './helpers/batch-project.js';
import { BIN, cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, failure, startFakeCoreServer } from './helpers/fake-core-server.js';
import { listOf, listedPage } from './helpers/release-diff-answers.js';
import { SR, SR_OLD, siteStatus, sitesList, operation, releaseResult } from './fixtures/cli-answers.js';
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
    'pages.list': () => listOf([listedPage('later')], expect),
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

test('plain preview warns about refusals and omissions while keeping the server report in JSON', async (t) => {
  const folder = await cliHome();
  t.after(folder.cleanup);
  const cwd = folder.cwd;
  await mkdir(path.join(cwd, '.foliwake'));
  const link = { site, server: fake.origin, org: 'acme-org' };
  await writeFile(path.join(cwd, '.foliwake', 'connection.json'), JSON.stringify(link));
  await mkdir(path.join(cwd, 'content'));
  await writeFile(path.join(cwd, 'content', 'news.md'), '---\nid: news\n---\n# News\n');
  const git = `#!/bin/sh
case "$*" in
  "rev-parse --show-toplevel") pwd ;;
  "rev-parse --verify HEAD^{commit}") echo revision ;;
  "status "*|"ls-tree "*) exit 0 ;;
  "bundle create --quiet "*) echo bundle > "$4" ;;
  *) exit 1 ;;
esac
`;
  await writeFile(path.join(cwd, 'git'), git, { mode: 0o700 });
  const options = { cwd, env: { ...env, ...folder.env, PATH: cwd + path.delimiter + process.env.PATH } };
  const sync = { ...operation('sync', {}), id: 'sync' };
  Object.assign(fake.handlers, {
    'sources.list': () => ({ sources: [{ id: 'content', plugin: 'cli-push' }] }),
    'sources.push': () => sync,
    'sites.list': () => sitesList,
    'operations.wait': ({ id }) => (id === 'sync' ? sync : finished),
  });
  const refused = { ...report, accepted: false, errors: 1, omitted: 0 };
  for (const redirects of [refused, report]) {
    finished = operation('preview', { ...releaseResult, siteRelease: SR_OLD, redirects });
    const result = await runCli(['preview', '--json'], options);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.json.redirects, redirects);
    assert.match(result.stderr, redirects.accepted ? /left out 1 redirect row/ : /table was refused/);
    assert.match(result.stderr, /foliwake redirects check/);
  }
});

test('a refused table names the next step and remembers the preview the server actually built', async (t) => {
  const saved = path.join(home.cwd, '.foliwake', 'last-preview.json');
  const before = await readFile(saved);
  t.after(() => writeFile(saved, before));
  const redirects = { ...report, accepted: false, errors: 1 };
  finished = operation('preview', { ...releaseResult, redirects });
  const result = await run('preview', '--redirects', '--json');
  assert.equal(result.code, 1);
  assert.equal(result.json.siteRelease, SR);
  assert.deepEqual(result.json.operation.result.redirects, redirects);
  assert.match(result.stderr, /table was refused.*foliwake redirects check.*foliwake preview --redirects/);
  assert.doesNotMatch(result.stderr, /did not confirm/);
  assert.equal(JSON.parse(await readFile(saved, 'utf8')).siteRelease, SR);
  fake.handlers['redirects.review'] = () => {
    throw failure('PUBLISH_BAD_REQUEST', 'refused', 'Preview a valid table.');
  };
  const attempt = await run(...publish, ...yes, '--json');
  assert.equal(attempt.code, 1);
  assert.equal(attempt.json.error.code, 'PUBLISH_BAD_REQUEST');
  assert.equal(fake.rpcCalls('redirects.review')[0].input.expect.preview, SR);
  assert.match(attempt.stderr, /foliwake redirects check/);
  assert.match(attempt.stderr, /foliwake preview --redirects/);
  assert.match(attempt.json.error.message, /foliwake redirects check.*foliwake preview --redirects/);
  assert.equal(writes().length, 0);
});

test('preview and publish keep server error codes and explain how to refresh a stale review', async () => {
  fake.handlers['channels.preview'] = () => {
    throw failure('PREVIEW_BUSY', 'busy', 'Try later.');
  };
  const preview = await run('preview', '--redirects', '--json');
  assert.equal(preview.code, 1);
  assert.equal(preview.json.error.code, 'PREVIEW_BUSY');
  fake.handlers['redirects.review'] = () => {
    throw failure('REDIRECT_REVIEW_STALE', 'conflict', 'The releases changed.');
  };
  const result = await run(...publish, ...yes, '--json');
  assert.equal(result.code, 1);
  assert.equal(result.json.error.code, 'REDIRECT_REVIEW_STALE');
  assert.match(result.json.messages.join(' '), /foliwake preview --redirects/);
  assert.equal(writes().length, 0);
});

test('publish --redirects refuses all unknown page names together before review, even with --yes', async () => {
  const moved = { ...listedPage('moved'), livePath: '/before', status: 'moved' };
  fake.handlers['pages.list'] = ({ cursor }) =>
    cursor ? listOf([moved], expect) : listOf([listedPage('later')], { ...expect, cursor: 'more' });
  const names = ['/news', '/typo', 'later', '/before', 'missing-id'];
  const args = names.flatMap((name) => ['--page', name]);
  const result = await run(...publish, ...args, ...yes, '--json');
  assert.equal(result.code, 1, result.stderr);
  assert.equal(result.json.outcome, 'refused');
  assert.equal(result.json.error.code, 'PAGE_UNKNOWN');
  assert.match(result.stderr, /\/typo.*missing-id/);
  assert.match(result.json.error.message, /\/typo.*missing-id/);
  assert.doesNotMatch(result.json.error.message, /\/news|later|\/before/);
  const cursors = fake.rpcCalls('pages.list').map(({ input }) => input.cursor);
  assert.deepEqual(cursors, [undefined, 'more']);
  const single = await run(...publish, '--page', '/typo', '--yes');
  assert.equal(single.code, 1);
  assert.match(single.stderr, /PAGE_UNKNOWN.*\/typo/);
  assert.equal(fake.rpcCalls('redirects.review').length, 0);
  assert.equal(writes().length, 0);
});

test('publish --redirects stops if live changes after checking a page name', async () => {
  fake.handlers['sites.status'] = () => ({ ...status, live: { site_release: SR_OLD } });
  const result = await run(...publish, '--page', 'later', ...yes, '--json');
  assert.equal(result.code, 1);
  assert.equal(result.json.error.code, 'RELEASE_CHANGED');
  assert.equal(fake.rpcCalls('redirects.review').length, 0);
  assert.equal(writes().length, 0);
});

test('a page already live leaves the table to review, never another changed page', async () => {
  const args = [...publish, '--page', '/later'];
  const refused = await run(...args, '--yes', '--json');
  assert.equal(refused.code, 2);
  assert.deepEqual(refused.json.review, review);
  assert.equal(writes().length, 0);
  const result = await run(...args, ...yes, '--json');
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /\/later: nothing to publish/);
  assert.equal(result.json.outcome, 'published');
  assert.equal(result.json.siteRelease, SR);
  assert.deepEqual(result.json.pages, []);
  assert.deepEqual(fake.rpcCalls('redirects.review').at(-1).input.pages, []);
  assert.deepEqual(
    writes().map((call) => call.input),
    [{ site, expect, pages: [], includeRedirects: true, redirectReview: 'proof', acceptRedirectOmissions: true }],
  );
});

test('only an occupied row still left out of the review gets the two-release advice', async () => {
  const occupied = { ...omitted, code: 'REDIRECT_SOURCE_OCCUPIED' };
  fake.handlers['redirects.review'] = () => ({ ...review, rows: [occupied, removed] });
  const old = await run(...unpublish);
  assert.equal(old.code, 2);
  assert.match(old.stdout, /Unpublish the page first.*delete its file.*foliwake preview.*foliwake publish --redirects/);
  fake.handlers['redirects.review'] = () => ({ ...review, rows: [removed], total: 1, omitted: 0 });
  const current = await run(...unpublish);
  assert.equal(current.code, 2);
  assert.doesNotMatch(current.stdout, /delete its file/);
  assert.equal(writes().length, 0);
});

for (const command of [publish, unpublish]) {
  test(command.join(' ') + ' reports a server noop as nothing, keeping the review and operation', async () => {
    const takingOff = command === unpublish;
    const accepted = { pages: takingOff, redirects: true };
    const noop = { ...releaseResult, state: 'noop', siteRelease: null, generation: null, accepted, redirects: report };
    finished = operation(takingOff ? 'unpublish' : 'publish', noop);
    const text = await run(...command, ...yes);
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /Nothing to publish. Live already has these redirects/);
    assert.doesNotMatch(text.stdout, /Published|Unpublished|release \?/);
    const json = await run(...command, ...yes, '--json');
    assert.equal(json.code, 0, json.stderr);
    assert.equal(json.json.outcome, 'nothing');
    assert.deepEqual(json.json.operation, finished);
    assert.deepEqual(json.json.review, review);
    if (!takingOff) {
      assert.equal(json.json.siteRelease, null);
      assert.deepEqual(json.json.pages, []);
    }
  });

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
      assert.match(result.stderr, /foliwake redirects check/);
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
      assert.match(text.stderr + text.stdout, /foliwake redirects check/);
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
  for (const args of [
    ['preview', '--redirects'],
    [...publish, ...yes],
  ]) {
    const result = await run(...args, '--json');
    assert.equal(result.json.error.code, 'PROCEDURE_UNKNOWN');
    assert.equal(result.json.error.message, message);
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
