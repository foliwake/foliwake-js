// What the command line says of the sitemap that a server reports, and that it says nothing to a server that reports
// none: results of live changes and previews, recovery, `site status`.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { operationResultLines } from '../packages/cli/dist/render/operation-result.js';
import { recoveryLines } from '../packages/cli/dist/render/recovery.js';
import { siteStatusLines } from '../packages/cli/dist/render/site-status.js';
import { sitemapLine } from '../packages/cli/dist/render/sitemap.js';
import { answerOf } from '../packages/cli/dist/step-answer.js';
import * as answers from './fixtures/cli-answers.js';

const TARGET = '/sitemap.xml';
const listed = (urls, more = {}) => ({ target: TARGET, urls, none: null, why: null, ...more });
const none = (code, why, more = {}) => ({ target: TARGET, urls: 0, none: code, why, ...more });
const DENY = 'a deny of access.yaml matches /sitemap.xml';

const result = (more = {}) => ({
  operationId: 'op_1',
  state: 'committed',
  code: null,
  message: null,
  siteRelease: 'sr_1',
  generation: 8,
  codeRelease: null,
  sourceRevision: null,
  previousSiteRelease: null,
  diagnostics: [],
  warnings: [],
  delivery: null,
  ...more,
});

test('a result with a sitemap says how many addresses it has; one address is one address', () => {
  assert.equal(sitemapLine({ sitemap: listed(12) }), 'Sitemap /sitemap.xml: 12 addresses.');
  assert.equal(
    sitemapLine({ sitemap: listed(1, { target: '/news/sitemap.xml' }) }),
    'Sitemap /news/sitemap.xml: 1 address.',
  );
  const lines = operationResultLines(result({ sitemap: listed(3) }), 'Unpublished a');
  assert.deepEqual(lines, ['Unpublished a (sr_1, generation 8).', 'Sitemap /sitemap.xml: 3 addresses.']);
});

test('a result without a sitemap says why, once: not again where the message of the server is shown', () => {
  const sitemap = none('closed', DENY);
  assert.equal(sitemapLine({ sitemap }), `No sitemap: ${DENY}.`);
  assert.equal(sitemapLine({ sitemap }, `No sitemap: ${DENY}.`), null);
  const lines = operationResultLines(result({ sitemap, message: `No sitemap: ${DENY}.` }), 'Released cd_1');
  assert.deepEqual(lines, [`Released cd_1 (sr_1, generation 8). No sitemap: ${DENY}.`]);
  const off = none('off', 'The access rules of the code were lost.');
  assert.equal(sitemapLine({ sitemap: off }), 'No sitemap: The access rules of the code were lost.');
  assert.equal(sitemapLine({ sitemap: none('no-pages', null) }), 'No sitemap: no-pages.');
});

test('a preview also says what would come and go against live', () => {
  const sitemap = listed(4, { changes: { added: 1, removed: 2 } });
  assert.equal(sitemapLine({ sitemap }), 'Sitemap /sitemap.xml: 4 addresses. Against live: 1 would come, 2 would go.');
  const closed = none('closed', DENY, { changes: { added: 0, removed: 3 } });
  assert.equal(sitemapLine({ sitemap: closed }), `No sitemap: ${DENY}. Against live: 0 would come, 3 would go.`);
  assert.equal(sitemapLine({ sitemap: closed }, `No sitemap: ${DENY}.`), 'Against live: 0 would come, 3 would go.');
});

test('a server that sends nothing of a sitemap is told of nothing; nor is a result that did not succeed', () => {
  for (const older of [undefined, null, {}, { sitemap: null }, { sitemap: 'yes' }, { sitemap: { urls: 2 } }]) {
    assert.equal(sitemapLine(older), null, JSON.stringify(older));
  }
  assert.deepEqual(operationResultLines(result(), 'Unpublished a'), ['Unpublished a (sr_1, generation 8).']);
  const failed = result({ state: 'failed', code: 'PUBLISH_CONFLICT', message: 'Live moved.', sitemap: listed(3) });
  assert.deepEqual(operationResultLines(failed, 'Unpublished a'), ['failed (PUBLISH_CONFLICT): Live moved.']);
});

test('one release of code and pages keeps the line of the sitemap for its report', async () => {
  const taken = await answerOf(async () => result({ sitemap: listed(5) }));
  assert.equal(taken.sitemapNote, 'Sitemap /sitemap.xml: 5 addresses.');
  assert.equal((await answerOf(async () => result())).sitemapNote, null);
  const refused = await answerOf(async () => result({ state: 'conflict', sitemap: listed(5) }));
  assert.equal(refused.sitemapNote, null);
});

test('recovery says it under each change that it settled', () => {
  const operation = (id, stored) => ({ id, kind: 'publish', state: 'succeeded', startedAt: 'T', result: stored });
  const cacheRefresh = { state: 'done', processed: 0, notRequired: 0, pending: 0, held: 0, reason: null, timeoutMs: 0 };
  const engine = { interrupted: 2, branches: 0, blockWarnings: [], live: null, pendingInvalidations: 0, cacheRefresh };
  const operations = [operation('co_1', result({ sitemap: listed(7) })), operation('co_2', result())];
  const lines = recoveryLines({ site: 'my-site', operations, engine });
  assert.deepEqual(lines.slice(1), [
    '  co_1  publish    succeeded  T',
    '    Sitemap /sitemap.xml: 7 addresses.',
    '  co_2  publish    succeeded  T',
  ]);
});

const statusWith = (sitemap, notes) => ({
  ...answers.siteStatus,
  live: { ...answers.siteStatus.live, sitemap },
  ...(notes ? { notes } : {}),
});
const rowsOf = (status, label) => siteStatusLines(status).filter((line) => line.startsWith(label));

test('`site status` has a row for the sitemap of live, with the reason when there is none', () => {
  const row = (sitemap) => rowsOf(statusWith(sitemap), 'Sitemap');
  assert.deepEqual(row({ target: TARGET, urls: 3, none: null }), ['Sitemap    /sitemap.xml · 3 addresses']);
  const reasons = {
    'no-address': /none at \/sitemap\.xml: the site has no live address \(liveUrl\)/,
    closed: /none at \/sitemap\.xml: the site code closes it/,
    'no-pages': /none at \/sitemap\.xml: no page may be listed/,
    off: /the last rollback went on without it; publish any page again/,
    'address-changed': /the live address changed since the last release; publish any page again/,
    'of-a-newer-server': /none at \/sitemap\.xml: of-a-newer-server$/,
  };
  for (const [code, expected] of Object.entries(reasons)) {
    const [line, ...more] = row({ target: TARGET, urls: 0, none: code });
    assert.match(line, expected);
    assert.deepEqual(more, []);
  }
  assert.deepEqual(row(null), [], 'the code of live asks for none');
});

test('`site status` shows the notes of the server, and nothing for a server without them or without a live release', () => {
  const note = 'The setting "sitemap" of this site is not used any more.';
  assert.deepEqual(rowsOf(statusWith(null, [note, 'Another.']), 'Note'), [`Note       ${note}`, 'Note       Another.']);
  const older = siteStatusLines(answers.siteStatus);
  assert.deepEqual(
    older.filter((line) => /^(Sitemap|Note)/.test(line)),
    [],
  );
  assert.deepEqual(rowsOf({ ...answers.siteStatus, live: null, notes: [] }, 'Sitemap'), []);
});
