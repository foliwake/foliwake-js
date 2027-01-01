import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { SR, SR_OLD, operation, releaseResult, siteStatus } from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const heads = { live: SR, preview: SR_OLD };
const at = { source: 'content', path: 'moves.csv', row: 7, tab: null };
const coverage = {
  pages: 18,
  pagesAtLeast: true,
  candidatesChecked: 32,
  examples: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ source: '/old/' + name, destination: '/new/' + name })),
  pagesStaying: 2,
  staying: ['/old/home', '/old/maps'],
  exactWins: 1,
  exceptions: ['/old/info'],
  omitted: 3,
  suppressed: ['/old/lost', '/old/next', '/old/last'],
};
const rule = {
  source: '/old/*',
  pattern: '/old/*',
  destination: '/new/*',
  exactOnly: false,
  status: 301,
  at,
  coverage,
};
const beforeRule = {
  ...rule,
  coverage: { ...coverage, pages: 5, pagesAtLeast: undefined, candidatesChecked: undefined },
};
const replacement = { change: 'replaced', before: beforeRule, after: rule, withheld: false };
const rows = [replacement, { change: 'removed', withheld: true }];
const comparison = { rows, total: rows.length, cursor: null };
let fake, home, env;

before(async () => {
  fake = await startFakeCoreServer();
  home = await cliHome();
  env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  const folder = path.join(home.cwd, '.foliwake');
  const link = { site: 'my-site', server: fake.origin, org: 'acme-org' };
  await mkdir(folder);
  await writeFile(path.join(folder, 'connection.json'), JSON.stringify(link));
  await writeFile(path.join(folder, 'last-preview.json'), JSON.stringify({ ...link, siteRelease: SR_OLD }));
  fake.handlers['sites.status'] = () => ({ ...siteStatus, preview: { site_release: SR_OLD } });
});

after(async () => {
  await fake.close();
  await home.cleanup();
});

const run = (...args) => runCli(args, { cwd: home.cwd, env });

function shown(text) {
  assert.match(text, /at least 18 pages \(32 candidates checked\)/);
  assert.match(text, /\/old\/a → \/new\/a/);
  assert.match(text, /\/old\/b → \/new\/b/);
  assert.doesNotMatch(text, /\/old\/e/);
  assert.match(text, /2 pages stay \(\/old\/home\)/);
  assert.match(text, /1 exact row wins \(\/old\/info\)/);
  assert.match(text, /3 left out \(\/old\/lost\)/);
}

function compared(text) {
  shown(text);
  assert.match(text, /Before — 5 pages/);
  assert.match(text, /After — at least 18 pages/);
  assert.match(text, /removed restricted address/);
}

test('a check shows coverage once for several notes on a row and keeps every sample in JSON', async () => {
  const note = { at, column: 'Source', kind: 'note', coverage };
  const problems = [
    { ...note, code: 'REDIRECT_PREFIX_PARTIAL', fix: 'Check the remaining pages.' },
    { ...note, code: 'REDIRECT_PREFIX_PAGES_STAY', fix: 'Existing pages keep their addresses.' },
  ];
  const result = {
    configured: true,
    accepted: true,
    errors: 0,
    notes: 2,
    omitted: 0,
    rows: 1,
    release: SR_OLD,
    fingerprint: 'one',
    examples: [],
    skipped: [],
    problems,
    total: 2,
    cursor: null,
  };
  fake.handlers['redirects.check'] = () => result;
  const check = await run('redirects', 'check', '--all');
  assert.equal(check.code, 0, check.stderr);
  shown(check.stdout);
  assert.equal(check.stdout.match(/candidates checked/g).length, 1);
  assert.match(check.stdout, /Existing pages/);
  assert.deepEqual((await run('redirects', 'check', '--json')).json, result);
});

test('list bounds many folders and long paths, including a partial zero and a gone example', async () => {
  const gone = { ...coverage, pages: 0, examples: [{ source: '/old/gone', destination: null }] };
  const many = Array.from({ length: 40 }, (_, i) => {
    const pattern = '/area-' + i + '/*';
    return { ...rule, source: pattern, pattern, destination: '/' + 'x'.repeat(2000) + '/*' };
  });
  many[0] = { ...many[0], coverage: gone, status: 410, destination: null };
  const result = { ...heads, rows: many, total: many.length, cursor: null };
  fake.handlers['redirects.list'] = () => result;
  const list = await run('redirects', 'list');
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /40 folder rules.*Showing 2/);
  assert.match(list.stdout, /at least 0 pages/);
  assert.match(list.stdout, /\/old\/gone → 410 Gone/);
  assert.match(list.stdout, /38 more.*--all.*--json/);
  assert.ok(list.stdout.length < 1000);
  assert.match((await run('redirects', 'list', '--all')).stdout, /\/area-39\/\*/);
  assert.deepEqual((await run('redirects', 'list', '--json')).json, result);
});

test('a single test names the matched pattern and the concrete move without claiming coverage', async () => {
  const source = '/old/A';
  const match = { source, at, pattern: rule.pattern };
  const answer = { status: 301, release: SR_OLD, source, destination: '/new/a', reason: 'redirect', match };
  fake.handlers['redirects.testBatch'] = () => ({ release: SR_OLD, answers: [answer] });
  const text = await run('redirects', 'test', source);
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /301 \/old\/A → \/new\/a \(\/old\/\*, content\/moves.csv row 7\)/);
  assert.deepEqual((await run('redirects', 'test', source, '--json')).json, answer);
});

test('list changes and both publication reviews show each side of a coverage-only change', async () => {
  const review = { ...heads, ...comparison, omitted: 0, redirectReview: 'proof' };
  fake.handlers['redirects.list'] = () => ({ ...heads, ...comparison });
  fake.handlers['redirects.review'] = () => review;
  fake.handlers['channels.changes'] = () => ({ ...heads, pages: [] });
  compared((await run('redirects', 'list', '--changes')).stdout);
  for (const command of [['publish'], ['page', 'unpublish', 'news', '--latest-live']]) {
    const args = [...command, '--redirects'];
    const text = await run(...args);
    assert.equal(text.code, 2, text.stderr);
    compared(text.stdout);
    const json = await run(...args, '--json');
    assert.equal(json.code, 2, json.stderr);
    assert.deepEqual(json.json.review.rows[0].after, rule);
  }
  assert.equal(fake.rpcCalls('channels.publish').length + fake.rpcCalls('channels.unpublish').length, 0);
});

test('rollback retains the redirect comparison before consent and after a confirmed write', async () => {
  const redirects = { ...comparison, changes: true, complete: true };
  const code = { live: 'cd_one', to: 'cd_one', changes: false };
  const plan = { live: SR, to: SR_OLD, code, pages: [], pagesAfter: 1, redirects };
  fake.handlers['channels.rollbackChanges'] = () => plan;
  fake.handlers['sites.access'] = () => ({ actions: { 'release.rollback': true } });
  const complete = () => operation('rollback', releaseResult);
  fake.handlers['channels.rollback'] = complete;
  fake.handlers['operations.wait'] = complete;
  for (const options of [[], [SR_OLD, '--expect', SR]]) {
    const args = ['release', 'rollback', ...options];
    compared((await run(...args)).stdout);
    const pending = await run(...args, '--json');
    assert.equal(pending.code, options.length ? 2 : 0, pending.stderr);
    assert.deepEqual(pending.json.redirects.rows[0].after, rule);
    const done = await run(...args, '--json', '--yes');
    assert.equal(done.code, 0, done.stderr);
    assert.equal(done.json.kind, 'rollback');
    assert.deepEqual(done.json.redirects.rows[0].after, rule);
  }
  assert.equal(fake.rpcCalls('channels.rollback').length, 2);
});

test('a folder change after a full page of omissions stays visible before consent', async () => {
  const omitted = Array.from({ length: 100 }, (_, i) => ({
    change: 'omitted',
    code: 'REDIRECT_TARGET_MISSING',
    at: { ...at, row: i + 8 },
  }));
  const review = { ...heads, omitted: 100, total: 101, redirectReview: 'same' };
  fake.handlers['redirects.review'] = ({ cursor }) =>
    cursor ? { ...review, rows: [replacement], cursor: null } : { ...review, rows: omitted, cursor: 'next' };
  const text = await run('publish', '--redirects');
  assert.equal(text.code, 2, text.stderr);
  assert.match(text.stdout, /100 left out/);
  assert.match(text.stdout, /86 more/);
  shown(text.stdout);
});

test('a mixed list keeps the folder and its short examples safe to print', async () => {
  const exact = Array.from({ length: 30 }, (_, i) => ({
    source: '/a' + i,
    destination: '/new/a',
    status: 301,
    exactOnly: false,
    at: { ...at, row: i + 8 },
  }));
  const staying = ['/old/\nline\u001b[2J'];
  const folder = { ...rule, coverage: { ...coverage, staying } };
  fake.handlers['redirects.list'] = () => ({ ...heads, rows: [...exact, folder], total: 31, cursor: null });
  const list = await run('redirects', 'list');
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /\/old\/\* → \/new\/\*/);
  assert.match(list.stdout, /16 more/);
  assert.doesNotMatch(list.stdout, /\u001b|\/old\/\n/);
  assert.match(list.stdout, /\/old\/ line�\[2J/);
});

test('file output limits examples from one rule and tells how to see every matched pattern', async () => {
  const paths = Array.from({ length: 12 }, (_, i) => `/area-${i % 4}/${i}`);
  await writeFile(path.join(home.cwd, 'paths.txt'), paths.join('\n'));
  const answers = paths.map((source, i) => ({
    release: SR_OLD,
    source,
    status: 410,
    reason: 'gone',
    destination: null,
    match: { source, pattern: `/area-${i % 4}/*`, at: { ...at, row: (i % 4) + 2 } },
  }));
  fake.handlers['redirects.testBatch'] = () => ({ release: SR_OLD, answers });
  const args = ['redirects', 'test', '--file', 'paths.txt'];
  const text = await run(...args);
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /4 folder rules matched.*--json/);
  assert.match(text.stdout, /\/area-0\/\* matched 3 addresses/);
  assert.equal(text.stdout.match(/410 \/area-/g).length, 4);
  assert.deepEqual((await run(...args, '--json')).json.answers, answers);
});
