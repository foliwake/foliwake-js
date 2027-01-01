// The pages that `languages` of the site code leaves out of the links between languages, as the command line prints
// them from the result of the server; nothing for a result without the field.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { leftOutIn, leftOutLines } from '../packages/cli/dist/render/left-out-languages.js';
import { operationResultLines } from '../packages/cli/dist/render/operation-result.js';
import { answerOf } from '../packages/cli/dist/step-answer.js';

const ADVICE =
  'No page in another language links these pages. ' +
  'Write `lang` in the front matter, or in a path mapping rule of the source.';
const COUNTED =
  'Counted among the pages that this operation changed, or among all pages when it brought other site code; ' +
  '`foliwake preview` counts all pages.';
const group = (more) => ({
  where: 'folder',
  place: '/de',
  tag: 'de',
  reason: 'no-lang',
  pages: 1,
  paths: ['/de/odd'],
  ...more,
});
const report = (groups, more = {}) => {
  const pages = groups.reduce((sum, each) => sum + each.pages, 0);
  return { leftOutLanguages: { pages, groups, omitted: 0, ...more } };
};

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

test('one line for each group, by its place and its reason, then once what to write', () => {
  const groups = [
    group(),
    group({ place: '/fr', tag: 'fr', reason: 'other-lang', pages: 4, paths: ['/fr/a', '/fr/b', '/fr/c'] }),
    group({ where: 'ending', place: '/ru', tag: 'ru', pages: 1, paths: ['/lessons/signs/ru'] }),
    group({ where: 'ending', place: '/en', tag: 'en-GB', reason: 'other-lang', pages: 2, paths: ['/a/en', '/b/en'] }),
  ];
  assert.deepEqual(leftOutLines(report(groups)), [
    '1 page in /de (/de/odd): no `lang`; write `lang: de`.',
    '4 pages in /fr (/fr/a, /fr/b, /fr/c): its `lang` does not fit `lang: fr`.',
    '1 page that ends in /ru (/lessons/signs/ru): no `lang`; write `lang: ru`.',
    '2 pages that end in /en (/a/en, /b/en): its `lang` does not fit `lang: en-GB`.',
    ADVICE,
    COUNTED,
  ]);
});

test('a result that looked at every page does not say which pages were counted; any other does', () => {
  const lines = ['1 page in /de (/de/odd): no `lang`; write `lang: de`.', ADVICE];
  assert.deepEqual(leftOutLines(report([group()]), 'all'), lines);
  assert.deepEqual(leftOutLines(report([group()]), 'operation'), [...lines, COUNTED]);
  assert.deepEqual(leftOutLines(report([group()])), [...lines, COUNTED]);
});

test('pages in groups that the server does not list are counted, before the advice', () => {
  const lines = leftOutLines(
    report([group(), group({ place: '/fr', tag: 'fr', pages: 2 })], { pages: 10, omitted: 3 }),
  );
  assert.deepEqual(lines.slice(2), ['And 7 more pages elsewhere, not listed.', ADVICE, COUNTED]);
  const one = leftOutLines(report([group()], { pages: 2, omitted: 1 }));
  assert.deepEqual(one.slice(1), ['And 1 more page elsewhere, not listed.', ADVICE, COUNTED]);
});

test('a result without the field, with no pages or in another form says nothing', () => {
  const none = [undefined, null, {}, result(), { leftOutLanguages: null }, { leftOutLanguages: 'some' }];
  const other = [
    report([], { pages: 0 }),
    { leftOutLanguages: { pages: 2 } },
    report([{ place: '/de' }], { pages: 1 }),
  ];
  for (const each of [...none, ...other]) assert.deepEqual(leftOutLines(each), [], JSON.stringify(each));
  assert.equal(leftOutIn(result()), null);
});

test('a code release and a rollback print the lines after their own, and a failed one prints none', () => {
  const done = operationResultLines(result(report([group()])), 'Released cd_1');
  assert.deepEqual(done, [
    'Released cd_1 (sr_1, generation 8).',
    '1 page in /de (/de/odd): no `lang`; write `lang: de`.',
    ADVICE,
    COUNTED,
  ]);
  const failed = result({ state: 'failed', code: 'PUBLISH_CONFLICT', message: 'Live moved.', ...report([group()]) });
  assert.deepEqual(operationResultLines(failed, 'Rolled back to sr_0'), ['failed (PUBLISH_CONFLICT): Live moved.']);
  assert.deepEqual(operationResultLines(result(), 'Rolled back to sr_0'), [
    'Rolled back to sr_0 (sr_1, generation 8).',
  ]);
});

test('one release of code and pages keeps the report for its lines and for --json', async () => {
  const sent = report([group()]);
  const taken = await answerOf(async () => result(sent));
  assert.deepEqual(taken.leftOutLanguages, sent.leftOutLanguages);
  assert.equal((await answerOf(async () => result())).leftOutLanguages, null);
  const refused = await answerOf(async () => result({ state: 'conflict', ...sent }));
  assert.equal(refused.leftOutLanguages, null);
});
