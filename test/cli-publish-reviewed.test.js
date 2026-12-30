// `foliwake publish --with-code`: the release takes the versions of Media that are current when the server makes it.
// What the server tells of the chosen pages is compared with the reviewed preview, and what it does not tell is said
// before the question. Also the redirects that go live with new code.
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
/** A page whose record of places is gone: versions without numbers. */
const uncounted = (version, state = 'record-missing') => {
  const changes =
    version === null
      ? []
      : [itemOf('signs/arm', 'other-versions', { live: [at(1, null)], preview: [at(version, null)] })];
  return shown({ items: { state, details: 'shown', count: changes.length, changes } });
};
const shown = (kinds) => pageOf('home', 'changed', { difference: { ...differenceOf(), ...kinds } });
const hidden = (count) => ({ state: 'compared', details: 'withheld', count, changes: [] });
const damaged = { state: 'unreadable', details: 'shown', count: 0, changes: [] };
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
    ['a version is another, with the places unknown on both sides', [uncounted(2)], [uncounted(3)]],
    ['a version is another, with the places unknown on one side', [uncounted(2)], [shows({ items: [arm(3)] })]],
    [
      'a version is that of live again, with the places unknown',
      [uncounted(2)],
      [uncounted(null, 'record-unreadable')],
    ],
    [
      'a version is another, beside files that nobody can read',
      ...[2, 3].map((version) => [shown({ items: differenceOf({ items: [arm(version)] }).items, files: damaged })]),
    ],
    [
      'a file is another, beside a binding that nobody can read',
      ...['1', '2'].map((sha256) => [
        shown({
          items: { ...damaged, state: 'binding-unreadable' },
          files: differenceOf({ files: [table(sha256)] }).files,
        }),
      ]),
    ],
    [
      'the number of items is another, of which no names are told',
      [shown({ items: hidden(1) })],
      [shown({ items: hidden(2) })],
    ],
    ['the stored picture files are others', [shown({ pictureFiles: 'fewer' })], [shown({ pictureFiles: 'differ' })]],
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
    assert.doesNotMatch(run.err, /does not tell/, 'home and notes were told');
  });

  for (const [what, page] of [
    ['the same versions without places', uncounted(2)],
    ['nothing of its items', shown({ items: { ...damaged, state: 'binding-unreadable' } })],
  ]) {
    test(`${what} on both sides: named as not told, and no reason to stop`, async () => {
      const fake = telling({ pages: [page] });
      const run = await publish(fake);
      assert.equal(run.outcome.exit, 0, run.err);
      assert.match(run.err, /does not tell .*: home\./);
    });
  }

  for (const [what, before, since] of [
    ['fewer stored picture files than on live', false, true],
    ['no longer fewer stored picture files than on live', true, false],
  ]) {
    test(`${what} since: stopped, also when both previews are said to differ`, async () => {
      const page = shown({ pictureFiles: 'differ' });
      const loss = { code: 'PAGE_FEWER_PICTURE_FILES', page: 'home' };
      const told = (isFewer) => ({ pages: [page], warnings: isFewer ? [loss] : [] });
      const fake = telling(told(before), told(since));
      const run = await publish(fake);
      assertLiveUnchanged(fake, run);
      assert.deepEqual(fake.writes(), ['migration.prepare']);
      assert.match(run.err, /are not known to be those of preview sr_\w+ any more: home\./);
      const seen = await publish(telling(told(since)));
      assert.equal(seen.outcome.exit, 0, 'nothing changed since it was looked at');
    });
  }

  test('of two changed pages only the one named with --page is compared', async () => {
    const both = (version) =>
      ['home', 'notes'].map((id) =>
        pageOf(id, 'changed', { difference: differenceOf({ items: [arm(id === 'home' ? 2 : version)] }) }),
      );
    const detailOf = (site) => ({ pages: both(site.preview.id === REVIEWED ? 2 : 3) });
    const sources = { ...LIVE, home: 'new home' }; // the new code alone changes notes
    const run = await publish(fakeReleaseCore({ live: LIVE, sources, detailOf }), { pages: ['home'] });
    assert.equal(run.outcome.exit, 0, run.err);
    assert.deepEqual(run.outcome.pages, ['home']);
    const all = await publish(fakeReleaseCore({ live: LIVE, sources, detailOf }));
    assert.equal(all.outcome.exit, 1, 'notes too');
    assert.match(all.err, /any more: notes\./);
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
      const at = (text) => run.events.findIndex((event) => text.test(event));
      const question = run.events.indexOf('?');
      const texts = at(/^Not compared with .* such as alt texts\./);
      assert.ok(at(said) !== -1 && at(said) < question, run.events.join('\n'));
      assert.ok(texts !== -1 && texts < question, run.events.join('\n'));
      assert.deepEqual(fake.writes(), []);
      const agreed = await publish(fake, { yes: false, answer: true });
      assert.equal(agreed.outcome.exit, 0, agreed.err);
    }
  });
});

test('that texts of Media are not compared is said before the question, also when all else is told', async () => {
  const { events, err } = await publish(telling({ pages: [shows({})] }), { yes: false, answer: false });
  assert.doesNotMatch(err, /does not tell/);
  const line = events.findIndex((event) => /^Not compared with .* such as alt texts\./.test(event));
  assert.ok(line !== -1 && line < events.indexOf('?'), events.join('\n'));
});

describe('publish --with-code: redirects', () => {
  const redirects = { live: 4, preview: 5, added: 2, removed: 1, changed: 0 };

  test('are listed and named in the question; none changed: nothing is said', async () => {
    const run = await publish(telling({ pages: [], redirects }), { yes: false, answer: false });
    assert.match(run.out, /redirects of the whole site: 2 added, 1 removed/);
    assert.match(
      run.questions[0],
      /Redirects of the site go live with it when the server accepts them then: 2 added, 1 removed\.$/,
    );
    const none = { live: 4, preview: 4, added: 0, removed: 0, changed: 0 };
    const same = await publish(telling({ pages: [], redirects: none }), { yes: false, answer: false });
    assert.doesNotMatch(same.out + same.questions[0], /redirects/i);
  });

  const found = () => telling({ pages: [] }, { pages: [], redirects });

  test('that only the prepared preview shows: a second question before the commit', async () => {
    const no = found();
    const declined = await publish(no, { yes: false, answer: [true, false] });
    assert.match(
      declined.questions[1],
      /did not show these redirects\. .*: 2 added, 1 removed\. Release all the same\?$/,
    );
    assert.deepEqual([declined.outcome.exit, declined.outcome.outcome], [0, 'nothing']);
    assert.deepEqual(no.writes(), ['migration.prepare']);
    assert.match(declined.out, /Nothing was published\. Neither the code nor the pages went live\./);

    const yes = found();
    const agreed = await publish(yes, { yes: false, answer: [true, true] });
    assert.deepEqual([agreed.outcome.exit, agreed.questions.length], [0, 2]);
    assert.equal(yes.site.live.code, NEW_CODE);
  });

  test('that only the prepared preview shows: with --yes it goes on and says so', async () => {
    const run = await publish(found());
    assert.equal(run.outcome.exit, 0, run.err);
    assert.match(run.err, /did not show go live when the server accepts them: 2 added, 1 removed\./);
  });

  test('that were shown before are asked about once', async () => {
    const run = await publish(telling({ pages: [], redirects }), { yes: false, answer: true });
    assert.deepEqual([run.outcome.exit, run.questions.length], [0, 1]);
  });

  test('that the server did not take as they are: what it says is printed, and no more', async () => {
    const message = 'Kept live redirects. Review the omitted rows and confirm their omission.';
    const detailOf = () => ({ pages: [], redirects });
    const release = (redirectReport) =>
      publish(fakeReleaseCore({ live: LIVE, sources: SOURCES, detailOf, redirectReport }));
    const kept = await release({ accepted: false, message });
    assert.equal(kept.outcome.exit, 0, kept.err);
    assert.ok(kept.err.includes(`The new redirects were not taken as they are: ${message}`), kept.err);
    assert.doesNotMatch((await release({ accepted: true })).err, /redirects were not taken/);
  });
});
