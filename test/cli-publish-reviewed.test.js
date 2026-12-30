// `foliwake publish --with-code`: the release takes the versions of Media that are current when the server makes it. What
// the server tells of the chosen pages is compared with the reviewed preview, and what it does not tell is said before
// the question. Also the redirects that go live with new code.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { NEW_CODE, REVIEWED, fakeReleaseCore } from './helpers/fake-release-core.js';
import { LIVE, assertLiveUnchanged, publish } from './helpers/publishing.js';
import { at, differenceOf, itemOf, pageOf } from './helpers/release-diff-answers.js';

const SOURCES = { home: 'new home', notes: 'new notes' };
const arm = (version, places = 1) => itemOf('signs/arm', 'replaced', { live: [at(1)], preview: [at(version, places)] });
const table = (sha256) => ({
  name: 'a.csv',
  companionOf: null,
  change: 'changed',
  live: { sha256: '0', bytes: 1 },
  preview: { sha256, bytes: 1 },
});
const shows = (difference) => pageOf('home', 'changed', { difference: differenceOf(difference) });
const withheld = { state: 'compared', details: 'withheld', count: 1, changes: [] };

/** A server that tells `reviewed` of the reviewed preview and `prepared` of the one it prepares for the release. */
function telling(reviewed, prepared = reviewed) {
  const detailOf = (site) => (site.preview.id === REVIEWED ? reviewed : prepared);
  return fakeReleaseCore({ live: LIVE, sources: SOURCES, detailOf });
}

describe('publish --with-code: what was looked at', () => {
  for (const [what, reviewed, prepared] of [
    ['a picture was replaced', [shows({ items: [arm(2)] })], [shows({ items: [arm(3)] })]],
    ['a picture is new on the page', [shows({})], [shows({ items: [arm(2)] })]],
    ['a picture is as on live again', [shows({ items: [arm(2)] })], []],
    ['a data file has other bytes', [shows({ files: [table('1')] })], [shows({ files: [table('2')] })]],
    ['the second one is not told', [shows({})], [pageOf('home', 'new')]],
  ]) {
    test(`${what} since: stopped before the commit, with what to do`, async () => {
      const fake = telling({ pages: reviewed }, { pages: prepared });
      const run = await publish(fake);
      assertLiveUnchanged(fake, run);
      assert.deepEqual(fake.writes(), ['migration.prepare']);
      assert.match(
        run.err,
        /Pictures or files of these pages are not known to be those of preview sr_\w+ any more: home\./,
      );
      assert.match(run.err, /Run `foliwake preview`, review it, then run `foliwake publish --with-code`/);
    });
  }

  test('the same items and files, told in another order or with another text around them, go live', async () => {
    const other = itemOf('signs/leg', 'added', { preview: [at(1)], item: 'it_2' });
    const before = shows({ items: [arm(2), other], files: [table('1')], other: 'none' });
    const after = shows({ items: [other, arm(2)], files: [table('1')], other: 'differs' });
    const fake = telling({ pages: [before] }, { pages: [after] });
    const run = await publish(fake);
    assert.equal(run.outcome.exit, 0, run.err);
    assert.equal(fake.site.live.code, NEW_CODE);
    assert.equal(run.err, '', 'home and notes were told');
  });

  test('a page that was not chosen is not looked at', async () => {
    const fake = telling({ pages: [shows({})] }, { pages: [shows({}), pageOf('other', 'changed')] });
    assert.equal((await publish(fake)).outcome.exit, 0);
  });

  test('what the server does not tell is said before the question', async () => {
    const said =
      /does not tell which pictures and files of Media these pages have in the preview: (.*)\. The release takes/;
    const cases = [
      [telling({ pages: [pageOf('home', 'new')] }), 'home'],
      [telling({ pages: [pageOf('home', 'changed', { difference: { ...differenceOf(), items: withheld } })] }), 'home'],
      [fakeReleaseCore({ live: LIVE, sources: SOURCES }), 'home, notes'],
    ];
    for (const [fake, pages] of cases) {
      const run = await publish(fake, { yes: false, answer: false });
      assert.equal(run.err.match(said)?.[1], pages, run.err);
      assert.equal(run.questions.length, 1);
      assert.deepEqual(fake.writes(), []);
      const agreed = await publish(fake, { yes: false, answer: true });
      assert.equal(agreed.outcome.exit, 0, agreed.err);
    }
  });
});

describe('publish --with-code: redirects', () => {
  const redirects = { live: 4, preview: 5, added: 2, removed: 1, changed: 0 };

  test('are listed and named in the question; none changed: nothing is said', async () => {
    const run = await publish(telling({ pages: [], redirects }), { yes: false, answer: false });
    assert.match(run.out, /redirects of the whole site: 2 added, 1 removed/);
    assert.match(run.questions[0], /Redirects of the site change with it: 2 added, 1 removed\.$/);
    const none = { live: 4, preview: 4, added: 0, removed: 0, changed: 0 };
    const same = await publish(telling({ pages: [], redirects: none }), { yes: false, answer: false });
    assert.doesNotMatch(same.out + same.questions[0], /redirects/i);
  });

  test('that the new code brings and the reviewed preview did not have: said', async () => {
    const run = await publish(telling({ pages: [] }, { pages: [], redirects }));
    assert.equal(run.outcome.exit, 0, run.err);
    assert.match(run.err, /Redirects of the site that change with this release: 2 added, 1 removed, not none\./);
  });
});
