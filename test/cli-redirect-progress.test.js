import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';
import { collect } from '../packages/cli/dist/redirects/read.js';
import { reviewOf } from '../packages/cli/dist/redirects/review.js';
import { rollbackComparison } from '../packages/cli/dist/rollback-step.js';

let home, fake;
before(async () => {
  home = await cliHome();
  fake = await startFakeCoreServer();
});
after(async () => {
  await fake.close();
  await home.cleanup();
});
const run = (...args) =>
  runCli(['redirects', ...args, '--site', 'docs'], {
    cwd: home.cwd,
    env: { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN },
  });

const SLOW_MS = 2_200;
const at = { source: 'content', path: 'moves.csv', tab: null, row: 3 };
const problem = { kind: 'omitted', at, column: null, code: 'MISSING', fix: 'Choose a page.' };
const summary = { accepted: true, rows: 3, omitted: 3, errors: 0, notes: 0, examples: [] };
const check = { ...summary, release: 'sr_preview', configured: true, fingerprint: 'one', skipped: [], total: 3 };
const progress = /^Reading .+, [\d,]+ of [\d,]+ rows$/gm;

// Three pages of one row. A slow server takes its time before the second page, as one that computes for each page.
function pagesOfCheck(delay) {
  return async ({ cursor }) => {
    const start = Number(cursor ?? 0);
    if (start === 1) await wait(delay);
    return { ...check, problems: [problem], cursor: start < 2 ? String(start + 1) : null };
  };
}

test('a slow check says once on stderr what it reads and how far it is, as text and with --json', async () => {
  fake.handlers['redirects.check'] = pagesOfCheck(SLOW_MS);
  const text = await run('check', '--all');
  assert.equal(text.code, 0, text.stderr);
  assert.deepEqual(text.stderr.match(progress), ['Reading the check of the redirects, 2 of 3 rows']);
  assert.doesNotMatch(text.stdout, /Reading/);
  const json = await run('check', '--json');
  assert.equal(json.code, 0, json.stderr);
  assert.equal(json.json.problems.length, 3);
  assert.deepEqual(json.stderr.match(progress), ['Reading the check of the redirects, 2 of 3 rows']);
});

test('a quick check and a check of one page say nothing', async () => {
  fake.handlers['redirects.check'] = pagesOfCheck(0);
  const quick = await run('check', '--all');
  assert.equal(quick.code, 0, quick.stderr);
  assert.doesNotMatch(quick.stderr + quick.stdout, /Reading/);
  fake.handlers['redirects.check'] = async () => {
    await wait(SLOW_MS);
    return { ...check, problems: [problem], cursor: 'more' };
  };
  const first = await run('check');
  assert.equal(first.code, 0, first.stderr);
  assert.doesNotMatch(first.stderr + first.stdout, /Reading/);
});

async function stderrOf(t, read) {
  const lines = [];
  t.mock.method(process.stderr, 'write', (text) => lines.push(text));
  try {
    await read();
  } finally {
    t.mock.restoreAll();
  }
  return lines.join('');
}

test('the line counts the rows read, in thousands, and is not repeated for each page', async (t) => {
  const total = 2_500;
  const read = async (cursor) => {
    const start = Number(cursor ?? 0);
    if (start === 1_200) await wait(SLOW_MS);
    const rows = Array.from({ length: 100 }, (_, i) => start + i);
    return { total, rows, cursor: start + 100 < total ? String(start + 100) : null };
  };
  const said = await stderrOf(t, () =>
    collect(
      read,
      (page) => page.rows,
      () => [],
      true,
      'the list of redirects',
    ),
  );
  assert.equal(said, 'Reading the list of redirects, 1,300 of 2,500 rows\n');
});

test('a slow review and a slow comparison for a rollback each say what they read', async (t) => {
  const expect = { live: 'sr_live', preview: 'sr_preview' };
  const change = { change: 'removed', withheld: true };
  const slowly = async (cursor, page) => {
    if (cursor === 'next') await wait(SLOW_MS);
    return { ...page, rows: [change], total: 3, cursor: cursor === 'last' ? null : cursor ? 'last' : 'next' };
  };
  const review = ({ cursor }) => slowly(cursor, { ...expect, redirectReview: 'proof', omitted: 0 });
  const plan = { live: 'sr_live', to: 'sr_old' };
  const table = { changes: true, complete: true };
  const compare = async ({ cursor }) => ({ ...plan, redirects: await slowly(cursor, table) });
  const core = { redirects: { review }, channels: { rollbackChanges: compare } };
  const reviewed = await stderrOf(t, () => reviewOf(core, { site: 'docs', expect, pages: [] }));
  assert.equal(reviewed, 'Reading the review of the redirects, 2 of 3 rows\n');
  const compared = await stderrOf(t, () => rollbackComparison(core, { site: 'docs', to: 'sr_old' }));
  assert.equal(compared, 'Reading the redirects this rollback changes, 2 of 3 rows\n');
});
