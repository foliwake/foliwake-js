// How `foliwake release diff` reads its answer (packages/cli/src/release-diff/read-diff.ts): a long list in parts,
// releases that move meanwhile, a server that is older, a site without a preview.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, failure, startFakeCoreServer } from './helpers/fake-core-server.js';
import {
  LIVE,
  NEXT_PREVIEW,
  PREVIEW,
  SITE,
  changesOf,
  listOf,
  listedPage,
  pageOf,
  statusWith,
} from './helpers/release-diff-answers.js';

let fake;
let home;
let env;
before(async () => {
  fake = await startFakeCoreServer();
  home = await cliHome();
  env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
});
beforeEach(() => {
  fake.requests.length = 0;
  Object.assign(fake.handlers, {
    'sites.list': () => answers.sitesList,
    'sites.status': () => statusWith(PREVIEW),
  });
});
after(async () => {
  await fake.close();
  await home.cleanup();
});

const diff = (...args) => runCli(['release', 'diff', '--json', ...args], { env, cwd: home.cwd });
const asked = () => fake.rpcCalls('channels.changes').map(({ input }) => input);

const PAGES = ['a', 'b', 'c'].map((id) => pageOf(id, 'changed'));
const GENERAL = { code: 'PAGES_ONLY_ON_LIVE', page: null };
const lostBy = (page) => ({ code: 'PAGE_LOST_PICTURES', page });

/** The answers of a list in three parts, by cursor; `over`: what a part says otherwise. */
function parts(over = {}) {
  const partAt = (at) => {
    const cursor = at === 2 ? null : `after-${at}`;
    const warnings = [lostBy(PAGES[at].id), GENERAL];
    return changesOf(PAGES, { total: PAGES.length, pages: [PAGES[at]], cursor, warnings, ...over[at] });
  };
  return ({ cursor }) => partAt(cursor === undefined ? 0 : Number(cursor.slice(-1)) + 1);
}

const moved = (code) => failure(code, 'conflict', 'Another release.');

test('a list in parts: every page once, warnings once, those about pages first', async () => {
  fake.handlers['channels.changes'] = parts();
  const { code, json, stderr } = await diff();
  assert.equal(code, 0, stderr);
  assert.deepEqual(json.detail.pages, PAGES);
  assert.deepEqual(json.detail.warnings, [lostBy('a'), lostBy('b'), lostBy('c'), GENERAL]);
  assert.equal(json.detail.cursor, null);
  assert.equal(json.pages.length, 3);
  assert.deepEqual(
    asked().map(({ cursor }) => cursor),
    [undefined, 'after-0', 'after-1'],
  );
});

test('one part that is not complete, or has no names, says so for the whole', async () => {
  fake.handlers['channels.changes'] = parts({ 0: { complete: false }, 1: { names: 'unread' }, 2: { names: null } });
  const { code, json } = await diff();
  assert.equal(code, 1);
  assert.equal(json.detail.complete, false);
  assert.equal(json.detail.names, 'unread');
});

test('the preview moves between two parts: the new one is read from the start', async () => {
  let current = PREVIEW;
  fake.handlers['sites.status'] = () => statusWith(current);
  const answer = parts();
  fake.handlers['channels.changes'] = (input) => {
    if (input.cursor === 'after-0' && current === PREVIEW) {
      current = NEXT_PREVIEW;
      throw moved('PREVIEW_CHANGED');
    }
    return { ...answer(input), preview: input.preview };
  };
  const { code, json, stderr } = await diff();
  assert.equal(code, 0, stderr);
  assert.equal(json.preview, NEXT_PREVIEW);
  assert.deepEqual(json.detail.pages, PAGES);
  assert.deepEqual(
    asked().map(({ preview }) => preview),
    [PREVIEW, PREVIEW, NEXT_PREVIEW, NEXT_PREVIEW, NEXT_PREVIEW],
  );
});

test('releases that move every time: given up after three tries, exit 1', async () => {
  const answer = parts();
  fake.handlers['channels.changes'] = (input) => {
    if (input.cursor !== undefined) throw moved('CURSOR_STALE');
    return answer(input);
  };
  const { code, json } = await diff();
  assert.equal(code, 1);
  assert.equal(json.error.code, 'RELEASES_MOVED');
  assert.equal(asked().length, 6);
});

for (const [what, over, requests] of [
  ['a part without pages', { 1: { pages: [] } }, 2],
  ['a list that ends before its total', { 1: { cursor: null } }, 2],
  ['a cursor that repeats', { 1: { pages: [PAGES[0]], cursor: 'after-0' } }, 2],
  ['a page that comes twice in one part', { 0: { pages: [PAGES[0], PAGES[0]] } }, 1],
  ['more pages than its total', { 2: { pages: [PAGES[2], pageOf('d', 'changed')] } }, 3],
  ['no pages at all where the total has some', { 0: { pages: [], cursor: null } }, 1],
]) {
  test(`${what}: the list is not whole, exit 1`, async () => {
    fake.handlers['channels.changes'] = parts(over);
    const { code, json } = await diff();
    assert.equal(code, 1);
    assert.equal(json.error.code, 'ANSWER_INCOMPLETE');
    assert.equal(asked().length, requests);
  });
}

test('an older server is named as such, whether it refuses `detail` or leaves it out', async () => {
  const refusal = failure('INVALID_INPUT', 'invalid', 'The input of this operation is not valid.', 400);
  refusal.coreError.fields = [{ path: '', message: 'holds an unknown key' }];
  const { detail: _detail, ...without } = changesOf(PAGES);
  const older = [
    () => {
      throw refusal;
    },
    () => without,
  ];
  for (const handler of older) {
    fake.handlers['channels.changes'] = handler;
    const { code, json, stderr } = await diff();
    assert.equal(code, 1, stderr);
    assert.equal(json.error.code, 'DETAIL_UNSUPPORTED');
    assert.match(json.error.message, /older than this command/);
  }
});

test('another refusal is told as the server gave it', async () => {
  fake.handlers['channels.changes'] = () => {
    throw failure('KEY_FORBIDS', 'forbidden', 'This key may not.', 403);
  };
  const { code, json } = await diff();
  assert.equal(code, 1);
  assert.equal(json.error.code, 'KEY_FORBIDS');
  assert.equal(asked().length, 1);
});

test('no preview: nothing is asked', async () => {
  fake.handlers['sites.status'] = () => statusWith(null);
  const { code, json } = await diff();
  assert.equal(code, 1);
  assert.equal(json.error.code, 'NO_PREVIEW');
  assert.equal(asked().length, 0);
});

test('--page looks for a page that does not differ through the whole list of pages', async () => {
  fake.handlers['channels.changes'] = parts();
  fake.handlers['pages.list'] = ({ cursor }) =>
    cursor === undefined ? listOf([listedPage('x')], { cursor: 'more' }) : listOf([listedPage('same')]);
  const { code, json, stderr } = await diff('--page', 'same');
  assert.equal(code, 0, stderr);
  assert.deepEqual(json.page, { asked: 'same', ids: [] });
  assert.deepEqual(json.detail.pages, []);
  const lists = fake.rpcCalls('pages.list').map(({ input }) => input);
  assert.deepEqual(lists, [
    { site: SITE, preview: PREVIEW, limit: 200 },
    { site: SITE, preview: PREVIEW, limit: 200, cursor: 'more' },
  ]);
});

test('--page concludes nothing from another live release: the comparison is read again', async () => {
  fake.handlers['channels.changes'] = parts();
  const others = [`sr_${'7'.repeat(32)}`, LIVE];
  let at = 0;
  fake.handlers['pages.list'] = () => listOf([listedPage('same')], { live: others[Math.min(at++, 1)] });
  const once = await diff('--page', 'same');
  assert.equal(once.code, 0, once.stderr);
  assert.equal(fake.rpcCalls('pages.list').length, 2);
  assert.equal(asked().length, 6);
  fake.handlers['pages.list'] = () => listOf([listedPage('same')], { live: others[0] });
  const always = await diff('--page', 'same');
  assert.equal(always.code, 1);
  assert.equal(always.json.error.code, 'RELEASES_MOVED');
});

test('--page: one part without a reason for its gap keeps the page incomplete', async () => {
  const gap = (page) => ({ complete: false, warnings: [{ code: 'PAGE_NOT_COMPARED', page }] });
  fake.handlers['channels.changes'] = parts({ 1: gap('b'), 2: { complete: false, warnings: [] } });
  assert.equal((await diff('--page', 'a')).code, 1);
  fake.handlers['channels.changes'] = parts({ 1: gap('b'), 2: gap('c') });
  assert.equal((await diff('--page', 'a')).code, 0);
});
