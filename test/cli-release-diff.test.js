// `foliwake release diff` (packages/cli/src/release-diff/, render/release-diff*.ts): what it tells of every kind of
// row, warning and code case, against a fake server. How it reads long and moving lists: cli-release-diff-read.test.js.
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, failure, startFakeCoreServer } from './helpers/fake-core-server.js';
import {
  CODE_WAITS,
  NEW_CODE,
  PAGES_AND_CODE,
  PAGES_ONLY,
  PREVIEW,
  RELEASES,
  SITE,
  at,
  changesOf,
  differenceOf,
  itemOf,
  listOf,
  listedPage,
  pageOf,
  statusWith,
} from './helpers/release-diff-answers.js';

/** The id of an item, as a server writes it. */
const SONG_ID = 'as_s0ng0000000000000000';

const PREVIEW_HOST = 'https://my-site.preview.example.com';
const LIVE_HOST = 'https://www.example.com';
const PLAIN = `foliwake publish --expect ${PREVIEW}`;
const WITH_CODE = `foliwake publish --with-code --expect ${PREVIEW}`;

let fake;
let home;
let env;
const linkFile = () => path.join(home.cwd, '.foliwake', 'connection.json');

async function link(site = SITE) {
  await mkdir(path.dirname(linkFile()), { recursive: true });
  await writeFile(linkFile(), JSON.stringify({ server: fake.origin, site, org: 'acme-org' }));
}

before(async () => {
  fake = await startFakeCoreServer();
  home = await cliHome();
  env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
});
beforeEach(async () => {
  Object.assign(fake.handlers, {
    'sites.list': () => answers.sitesList,
    'sites.status': () => statusWith(PREVIEW),
    'pages.list': () => listOf([listedPage('same')]),
  });
  await link();
});
after(async () => {
  await fake.close();
  await home.cleanup();
});

const diff = (...args) => runCli(['release', 'diff', ...args], { env, cwd: home.cwd });

/** Runs the command over one answer. */
function diffOf(pages, detail = {}, args = []) {
  fake.handlers['channels.changes'] = () => changesOf(pages, detail);
  return diff(...args);
}

const linesOf = ({ stdout }) => stdout.split('\n').map((line) => line.trim());

function assertLines(run, expected) {
  const lines = linesOf(run);
  for (const line of expected) assert.ok(lines.includes(line), `missing: ${line}\n${run.stdout}`);
}

/** The row of one page with everything of its difference. */
const changedWith = (difference, rest = {}) => pageOf('page', 'changed', { difference, ...rest });

describe('release diff: the pages', () => {
  test('the whole text: warnings first, then releases, code, pages and how to publish', async () => {
    const lost = itemOf('signs/left-arm', 'removed', { live: [at(2)] });
    const pages = [
      pageOf('signs', 'changed', { title: 'Signs', difference: differenceOf({ items: [lost] }) }),
      pageOf('old', 'live-only'),
    ];
    const warnings = [
      { code: 'PAGE_LOST_PICTURES', page: 'signs' },
      { code: 'PAGES_ONLY_ON_LIVE', page: null },
    ];
    const run = await diffOf(pages, { warnings });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(run.stdout.split('\n'), [
      'Warnings',
      '  Pictures of Media at fewer places than on live, or gone (1 page):',
      '    /signs (signs): signs/left-arm',
      '  Live has 1 page that the preview does not have',
      '',
      `Preview  release 9 · 2026-11-18 01:02 UTC · ${PREVIEW}`,
      `         code ${answers.CD}, from git:0123abc`,
      '         source snapshots: content=ss_9 (r7)',
      `Live     release 7 · 2026-11-18 01:02 UTC · ${answers.SR}`,
      `         code ${answers.CD}, from git:0123abc`,
      '         source snapshots: content=ss_7 (r7)',
      'Code     the same on both',
      '',
      'Changed (1 page)',
      '  /signs  Signs  (signs)',
      `      preview: ${PREVIEW_HOST}/signs`,
      `      live:    ${LIVE_HOST}/signs`,
      '      picture signs/left-arm: gone from the page; on live version 2 at 1 place',
      '      Something else differs, such as the text',
      '',
      'Only on live (1 page)',
      '  /old  (old)',
      `      live:    ${LIVE_HOST}/old`,
      '',
      'Publishing',
      'A publication sends pages, and live keeps its code.',
      'The pages only on live stay there.',
      `  ${PLAIN}`,
      '      Sends the pages that are new, changed or moved (1 page). Not sent: 1 page only on live.',
      '',
    ]);
    const { input } = fake.rpcCalls('channels.changes').at(-1);
    assert.deepEqual(input, { site: SITE, preview: PREVIEW, detail: true });
  });

  test('new and moved pages, with the page that takes an address', async () => {
    const moved = { path: '/team', livePath: '/people', livePathTakenBy: 'crew' };
    const run = await diffOf([
      pageOf('fresh', 'new'),
      pageOf('team', 'moved', { ...moved, difference: differenceOf({ other: 'none' }) }),
    ]);
    assertLines(run, [
      'New (1 page)',
      `preview: ${PREVIEW_HOST}/fresh`,
      'Moved (1 page)',
      `live:    ${LIVE_HOST}/people`,
      'Leaves /people',
      'In the preview another page is at /people: crew',
      'The stored page is the same',
    ]);
    assert.doesNotMatch(run.stdout, new RegExp(`${LIVE_HOST}/fresh`));
  });

  test('a header or footer: which pages name it, no public address; a role alone is not sent', async () => {
    const header = (pages) => ({ slots: ['header'], pages, present: true });
    const run = await diffOf(
      [
        pageOf('head', 'changed', { shared: { live: header(12), preview: header(1) } }),
        pageOf('note', 'role', {
          shared: { live: null, preview: { slots: ['header', 'footer'], pages: 3, present: true } },
          difference: differenceOf({ other: 'none' }),
        }),
      ],
      { warnings: [{ code: 'PAGE_BECOMES_PART', page: 'note', when: ['pages'] }] },
    );
    assertLines(run, [
      'Pages of live that become a header or footer: their public address goes (1 page):',
      "/note (note): when the pages are published on live's code",
      'Named as header by 1 page in the preview',
      'Named as header by 12 pages on live',
      'Becomes a header or footer, or stops being one; stored page the same (1 page)',
      'Named as header and footer by 3 pages in the preview',
      `live:    ${LIVE_HOST}/note`,
      'Sends the pages that are new, changed or moved (1 page). Not sent: 1 page whose stored page is the same.',
    ]);
    assert.doesNotMatch(run.stdout, /example\.com\/head/);
    assert.doesNotMatch(run.stdout, new RegExp(`${PREVIEW_HOST}/note`));
  });

  test('a header that the release does not have: nobody shows it', async () => {
    const shared = { live: null, preview: { slots: ['header'], pages: 4, present: false } };
    const run = await diffOf([pageOf('head', 'live-only', { shared })]);
    assertLines(run, ['Named as header by 4 pages in the preview, which has no page there: none shows it']);
  });

  test('what becomes of public addresses, for each way the preview can go live', async () => {
    const addressesGone = [
      { path: '/sitemap.xml', kind: 'sitemap', how: 'removed', when: ['new-code', 'migration'] },
      { path: '/favicon.ico', kind: 'icon', how: 'removed', when: ['pages'] },
      { path: '/query-index.json', kind: 'index', how: 'closed', when: ['pages'] },
      { path: '/later.json', kind: 'index', how: 'paused', when: ['pages'] },
    ];
    const warnings = [
      { code: 'PAGE_BECOMES_PART', page: 'note', when: ['new-code'] },
      { code: 'PART_BECOMES_PAGE', page: 'note', when: ['migration'] },
      { code: 'PUBLIC_ADDRESS_GONE', page: null, when: ['pages', 'new-code', 'migration'] },
      { code: 'ACCESS_RULES_DIFFER', page: null, when: ['new-code'] },
    ];
    const run = await diffOf([pageOf('note', 'role')], { addressesGone, warnings });
    const withCode = 'when they are published together with the new code';
    const alone = "when the pages are published on live's code";
    const migrated = 'when `foliwake migration commit` takes this preview live';
    assertLines(run, [
      `/note (note): ${withCode}`,
      `/note (note): ${migrated}`,
      'Addresses of live, besides its pages, that would go or close:',
      `/sitemap.xml (sitemap): live has it, and the result would not, ${withCode}, and ${migrated}`,
      `/favicon.ico (site icon): live has it, and the result would not, ${alone}`,
      `/query-index.json (query index): would ask for a token where the site applies access rules, ${alone}`,
      `/later.json (query index): paused (this command does not know it: update the CLI), ${alone}`,
      `The access rules are not those of live, so pages may close or open; which ones is not told: ${withCode}`,
    ]);
  });

  test('public addresses that are not known: said, and exit 1', async () => {
    const warnings = [{ code: 'ADDRESSES_NOT_KNOWN', page: null }];
    const run = await diffOf([], { addressesGone: null, complete: false, warnings });
    assert.equal(run.code, 1);
    assertLines(run, [
      'Not known: which public addresses go, and which pages become a header or footer or stop being one',
    ]);
  });

  test('long lists are cut and say so; --json has all', async () => {
    const pages = Array.from({ length: 23 }, (_, n) => pageOf(`p${String(n).padStart(2, '0')}`, 'changed'));
    const warnings = pages.map(({ id }) => ({ code: 'PAGE_LOST_PICTURES', page: id }));
    const run = await diffOf(pages, { warnings });
    assertLines(run, ['… and 13 more (--json has all)', '… and 3 more (--json has all)', '/p19  (p19)']);
    assert.doesNotMatch(run.stdout, /p20/);
    const json = await diffOf(pages, { warnings }, ['--json']);
    assert.equal(json.json.detail.pages.length, 23);
    assert.equal(json.json.detail.warnings.length, 23);
  });

  test('a title cannot break the line or steer the terminal', async () => {
    const run = await diffOf([pageOf('page', 'changed', { title: 'One\nNo warnings.\u001b[2J' })]);
    assert.match(run.stdout, /^ {2}\/page {2}One No warnings\.\ufffd\[2J {2}\(page\)$/m);
  });

  test('redirects that differ, as a newer server tells them: how many, and with what they go live', async () => {
    const redirects = { live: 4, preview: 5, added: 2, removed: 0, changed: 1 };
    const run = await diffOf([pageOf('page', 'changed')], { redirects });
    assertLines(run, [
      'Redirects of the whole site differ from live: 2 added, 1 changed. ' +
        'They go live with new code or a migration when the server accepts them then, not with pages alone.',
    ]);
    const same = await diffOf([], { redirects: { live: 4, preview: 4, added: 0, removed: 0, changed: 0 } });
    assert.doesNotMatch(same.stdout, /Redirects/);
  });

  test('nothing differs: said, and no command', async () => {
    const run = await diffOf([]);
    assert.equal(run.code, 0);
    assertLines(run, [
      'No warnings.',
      'No page differs.',
      'No command to publish: the preview changes no page on live and has no new code.',
    ]);
  });
});

describe('release diff: pictures and files of a page', () => {
  test('every kind of change of an item, losses first', async () => {
    const items = [
      itemOf('a/added', 'added', { preview: [at(1, 2)] }),
      itemOf('a/more', 'more', { live: [at(1)], preview: [at(1, 2)] }),
      itemOf('a/other', 'other-versions', { live: [at(1)], preview: [at(2, null)] }),
      itemOf('a/replaced', 'replaced', { live: [at(2, 3)], preview: [at(3, 3)], replaced: 3 }),
      itemOf('a/swapped', 'replaced', { live: [at(1), at(2)], preview: [at(1), at(2)], replaced: 2 }),
      itemOf('a/fewer', 'fewer', { live: [at(1, 2)], preview: [at(1)] }),
      itemOf('a/song', 'removed', { live: [at(4)], kind: 'audio' }),
      itemOf('a/turn', 'removed', { live: [at(1)], kind: 'video' }),
      itemOf(null, 'removed', { live: [at(1)], item: 'it_gone' }),
    ];
    const run = await diffOf([changedWith(differenceOf({ items }))]);
    const shown = linesOf(run).filter((line) => /^(picture|recording|video) /.test(line));
    assert.deepEqual(shown, [
      'recording a/song: gone from the page; on live version 4 at 1 place',
      'video a/turn: gone from the page; on live version 1 at 1 place',
      'picture it_gone (not in Media any more, or not open to you): gone from the page; on live version 1 at 1 place',
      'picture a/fewer: at fewer places: on live version 1 at 2 places, in the preview version 1 at 1 place',
      'picture a/replaced: replaced, version 2 → 3 at 3 places',
      'picture a/swapped: another version at 2 places: on live version 1 at 1 place and version 2 at 1 place, ' +
        'in the preview version 1 at 1 place and version 2 at 1 place',
      'picture a/other: other versions, and which place has which is not certain: on live version 1 at 1 place, ' +
        'in the preview version 2 number of places not known',
      'picture a/more: at more places: on live version 1 at 1 place, in the preview version 1 at 2 places',
      'picture a/added: added, version 1 at 2 places',
    ]);
  });

  test('names that Media could not tell are not told as items that are gone', async () => {
    const items = [itemOf(null, 'removed', { live: [at(1)] })];
    const run = await diffOf([changedWith(differenceOf({ items }))], { names: 'unread' });
    assert.match(run.stdout, /picture it_1 \(its name is not known\): gone from the page/);
    assert.doesNotMatch(run.stdout, /not in Media/);
  });

  describe('a data file that is in Media now', () => {
    const [SONG, OTHER] = ['a'.repeat(64), 'b'.repeat(64)];
    const gone = (name, sha256 = SONG) => ({
      name,
      companionOf: null,
      change: 'removed',
      live: { sha256, bytes: 900 },
      preview: null,
    });
    const song = itemOf('voice/song', 'added', { preview: [at(2)], kind: 'audio', item: SONG_ID });
    const warnings = [{ code: 'PAGE_LOST_FILES', page: 'page' }];
    const toldBy = (versions) => () => ({
      names: [{ name: 'voice/song', item: { id: SONG_ID, path: 'voice/song', kind: 'audio', versions } }],
      maxBytes: 1,
    });
    const versions = [
      { n: 1, sha256: OTHER, ext: 'mp3' },
      { n: 2, sha256: SONG, ext: 'mp3' },
    ];
    const run = (files, resolve = toldBy(versions), args = []) => {
      fake.handlers['media.resolve'] = resolve;
      return diffOf([changedWith(differenceOf({ items: [song], files }))], { warnings }, args);
    };
    const MOVED = 'data file song.mp3: moved into Media with the same content, as voice/song, version 2';

    test('is told as moved, and no warning calls it lost', async () => {
      const told = await run([gone('song.mp3')], undefined, ['--exit-code']);
      assert.equal(told.code, 0, told.stderr);
      assertLines(told, ['No warnings.', MOVED, 'recording voice/song: added, version 2 at 1 place']);
    });

    test('stands apart from another one that is lost', async () => {
      const told = await run([gone('song.mp3'), gone('talk.mp3', 'c'.repeat(64))], undefined, ['--exit-code']);
      assert.equal(told.code, 2, told.stderr);
      assertLines(told, ['/page (page): talk.mp3', MOVED, 'data file talk.mp3: gone from the page (900 B)']);
    });

    test('is lost when the version of the page has other content, or Media does not answer', async () => {
      const swapped = versions.map(({ n, sha256, ext }) => ({ n, sha256: sha256 === SONG ? OTHER : SONG, ext }));
      const forbidden = () => {
        throw failure('ROLE_FORBIDS', 'forbidden', 'You may not read Media.', 403);
      };
      for (const resolve of [toldBy(swapped), forbidden]) {
        const told = await run([gone('song.mp3')], resolve, ['--exit-code']);
        assert.equal(told.code, 2, told.stderr);
        assertLines(told, ['/page (page): song.mp3', 'data file song.mp3: gone from the page (900 B)']);
      }
    });

    const answerFor = (difference) => {
      fake.handlers['media.resolve'] = toldBy(versions);
      return diffOf([changedWith(difference)], { warnings }, ['--exit-code']);
    };

    test('stands for one file: a second one with the same content is lost', async () => {
      const told = await run([gone('song.mp3'), gone('copy.mp3')], undefined, ['--exit-code']);
      assert.equal(told.code, 2, told.stderr);
      assertLines(told, ['/page (page): copy.mp3', MOVED, 'data file copy.mp3: gone from the page (900 B)']);
      const twice = itemOf('voice/song', 'added', { preview: [at(2, 2)], kind: 'audio', item: SONG_ID });
      const both = await answerFor(differenceOf({ items: [twice], files: [gone('song.mp3'), gone('copy.mp3')] }));
      assert.equal(both.code, 0, both.stderr);
    });

    test('clears nothing when a list is not whole, or its record is damaged', async () => {
      const whole = differenceOf({ items: [song], files: [gone('song.mp3')] });
      const unclear = [
        { ...whole, files: { ...whole.files, count: 1, changes: [] } },
        { ...whole, files: { ...whole.files, count: 2 } },
        { ...whole, items: { ...whole.items, state: 'record-missing' } },
        { ...whole, files: { ...whole.files, changes: [{ ...gone('song.mp3'), live: { bytes: 900 } }] } },
      ];
      for (const difference of unclear) {
        const told = await answerFor(difference);
        assert.equal(told.code, 2, told.stdout);
        assert.doesNotMatch(told.stdout, /moved into Media/);
      }
    });

    test('is no companion and no picture', async () => {
      const companion = { ...gone('song.mp3'), companionOf: 'album.csv' };
      const picture = itemOf('voice/song', 'added', { preview: [at(2)], item: SONG_ID });
      for (const difference of [
        differenceOf({ items: [song], files: [companion] }),
        differenceOf({ items: [picture], files: [gone('song.mp3')] }),
      ]) {
        const told = await answerFor(difference);
        assert.equal(told.code, 2, told.stdout);
        assert.doesNotMatch(told.stdout, /moved into Media/);
      }
    });

    test('is in the JSON', async () => {
      const { stdout } = await run([gone('song.mp3')], undefined, ['--json']);
      const { movedToMedia, detail } = JSON.parse(stdout);
      const moved = { page: 'page', file: 'song.mp3', item: SONG_ID, path: 'voice/song', version: 2 };
      assert.deepEqual(movedToMedia, [moved]);
      assert.deepEqual(detail.warnings, []);
    });
  });

  test('data files of the source, with those prepared beside them; the warning names what is lost', async () => {
    const file = (name, change, live, preview, companionOf = null) => ({ name, companionOf, change, live, preview });
    const bytes = (count) => ({ sha256: 'a'.repeat(64), bytes: count });
    const files = [
      file('new.csv', 'added', null, bytes(10)),
      file('map.geojson', 'changed', bytes(1500), bytes(2500)),
      file('track.fwix', 'removed', bytes(900), null, 'track.shp'),
    ];
    const items = [itemOf('guides/engine', 'fewer', { live: [at(1, 2)], preview: [at(1)], kind: 'file' })];
    const difference = differenceOf({ items, files });
    const run = await diffOf([changedWith(difference)], { warnings: [{ code: 'PAGE_LOST_FILES', page: 'page' }] });
    assertLines(run, [
      'Files at fewer places than on live, or gone (1 page):',
      '/page (page): guides/engine, track.fwix',
      'data file track.fwix, prepared for track.shp: gone from the page (900 B)',
      'data file map.geojson: other content (1.5 kB → 2.5 kB)',
      'data file new.csv: added (10 B)',
    ]);
  });

  test('withheld details: the numbers and the warning, no names', async () => {
    const withheld = (count) => ({ state: 'compared', details: 'withheld', count, changes: [] });
    const difference = differenceOf({ items: withheld(2), files: withheld(1) });
    const page = changedWith({ ...difference, items: withheld(2), files: withheld(1) });
    const run = await diffOf([page], { names: null, warnings: [{ code: 'PAGE_LOST_PICTURES', page: 'page' }] });
    assert.equal(run.code, 0);
    assertLines(run, [
      '/page (page)',
      '2 items of Media differ; you may not read which',
      '1 data file differs; you may not read which',
    ]);
  });

  for (const [state, why] of [
    ['record-missing', 'the record of their places is gone'],
    ['record-unreadable', 'the record of their places is damaged'],
    ['binding-unreadable', 'what the page records of them is damaged'],
  ]) {
    test(`${state}: compared in part, said as not known, exit 1`, async () => {
      const items = { state, details: 'shown', count: 0, changes: [] };
      const page = changedWith({ ...differenceOf({ other: 'not-known' }), items });
      const warnings = [{ code: 'PAGE_NOT_COMPARED', page: 'page' }];
      const run = await diffOf([page], { complete: false, warnings }, ['--exit-code']);
      assert.equal(run.code, 1);
      assertLines(run, [
        'Not compared in full: more may differ than is listed (1 page):',
        'This comparison is not complete: what is marked as not known or not compared may hide a loss.',
        `Not known: other changes of pictures and files of Media (${why})`,
        'Not known: whether something else differs, such as the text',
      ]);
    });
  }

  test('a damaged record of a data file, and what is told of pictures without names', async () => {
    const unreadable = { state: 'unreadable', details: 'shown', count: 0, changes: [] };
    const lines = {
      fewer: 'Fewer stored picture files than on live: a picture may be gone',
      differ: 'Other stored picture files than on live (pictures of the source have no names)',
      'not-known': 'Not known: whether pictures of the source differ',
    };
    const pages = Object.keys(lines).map((pictureFiles) =>
      pageOf(pictureFiles, 'changed', { difference: { ...differenceOf({ pictureFiles }), files: unreadable } }),
    );
    const warnings = [
      { code: 'PAGE_FEWER_PICTURE_FILES', page: 'fewer' },
      { code: 'PART_BECOMES_PAGE', page: 'differ' },
    ];
    const run = await diffOf(pages, { complete: false, warnings });
    assertLines(run, [
      ...Object.values(lines),
      `${lines.fewer} (1 page):`,
      'Headers and footers of live that become pages of their own: they get a public address (1 page):',
      'Not known: changes of data files (their list or the record of one is damaged)',
    ]);
  });

  test('losses come first across items and files; --page cuts neither changes nor names', async () => {
    const added = Array.from({ length: 12 }, (_, n) => itemOf(`a/${n}`, 'added', { preview: [at(1)] }));
    const lost = Array.from({ length: 7 }, (_, n) => itemOf(`lost/${n}`, 'removed', { live: [at(1)] }));
    const gone = { name: 'map.geojson', companionOf: null, change: 'removed', live: null, preview: null };
    const warnings = [{ code: 'PAGE_LOST_PICTURES', page: 'page' }];
    const page = changedWith(differenceOf({ items: [...added, ...lost], files: [gone] }));
    const cut = await diffOf([page], { warnings });
    assertLines(cut, [
      '/page (page): lost/0, lost/1, lost/2, lost/3, lost/4 and 2 more',
      'data file map.geojson: gone from the page (size not known)',
      '… and 10 more (--json has all)',
    ]);
    const whole = await diffOf([page], { warnings }, ['--page', '/page']);
    assertLines(whole, [
      '/page (page): lost/0, lost/1, lost/2, lost/3, lost/4, lost/5, lost/6',
      'picture a/11: added, version 1 at 1 place',
    ]);
    assert.doesNotMatch(whole.stdout, / more/);
  });

  test('the same stored page with another HTML contract, and the same inputs', async () => {
    const same = pageOf('same', 'changed', { difference: differenceOf({ other: 'none', sameInputs: true }) });
    const built = pageOf('built', 'changed', { difference: differenceOf({ sameInputs: true }) });
    const made = 'Made from the same source and the same versions of data and items';
    const plain = await diffOf([same, built]);
    assertLines(plain, ['The stored page is the same', 'Only the HTML contract of the release is another', made]);
    const waits = await diffOf([built], { publication: CODE_WAITS });
    assertLines(waits, [`${made}: the new code alone makes the difference`]);
  });
});

describe('release diff: code and how to publish', () => {
  const pages = [pageOf('page', 'changed')];

  const rebuilt = `Builds every live page again on code ${NEW_CODE}`;
  const together = 'All of it goes live as one release.';

  test('pages and code together: one command, with code', async () => {
    const run = await diffOf(pages, { publication: PAGES_AND_CODE, sameCode: false });
    assertLines(run, ['Code     not the same on both', WITH_CODE, `${rebuilt}. ${together}`]);
    assert.match(run.stdout, /every live page is built again on that code: what goes live may then differ byte/);
    assert.ok(!run.stdout.includes(PLAIN));
    const json = await diffOf(pages, { publication: PAGES_AND_CODE }, ['--json']);
    assert.deepEqual(json.json.publish, { commands: [{ command: WITH_CODE, code: NEW_CODE }], reason: null });
  });

  test('code that waits: pages alone on live’s code, or both, each with what it sends', async () => {
    const run = await diffOf([...pages, pageOf('fresh', 'new')], { publication: CODE_WAITS, sameCode: false });
    const lines = linesOf(run);
    assert.deepEqual(lines.slice(lines.indexOf(PLAIN), -1), [
      PLAIN,
      'Sends the pages that are new, changed or moved (2 pages).',
      WITH_CODE,
      `${rebuilt}, and adds the pages that are new in the preview (1 page). ${together}`,
    ]);
    assert.match(run.stdout, /waits in the preview\. Pages may go live before it: they are built again on live's code/);
    assertLines(await diffOf([], { publication: CODE_WAITS }), ['No page differs.', `${rebuilt}. ${together}`]);
    const codeAlone = await diffOf([], { publication: CODE_WAITS }, ['--json']);
    assert.deepEqual(
      codeAlone.json.publish.commands.map(({ command }) => command),
      [WITH_CODE],
    );
  });

  test('pages that a migration removes: who takes them off live, and who leaves them', async () => {
    const publication = { ...CODE_WAITS, onlyLive: 'removed-by-migration' };
    const run = await diffOf([pageOf('old', 'live-only')], { publication });
    assert.match(run.stdout, /`foliwake publish` leaves the pages only on live, also with --with-code/);
    assert.match(run.stdout, new RegExp(`migration commit\` of ${PREVIEW} itself takes them off live`));
    assert.doesNotMatch(run.stdout, /stay there/);
    const onLiveCode = { ...PAGES_ONLY, onlyLive: 'removed-by-migration' };
    const same = await diffOf([pageOf('old', 'live-only')], { publication: onLiveCode });
    assert.match(same.stdout, /`foliwake publish` leaves the pages only on live\. `foliwake migration commit`/);
    assert.doesNotMatch(same.stdout, /--with-code/);
  });

  test('what is known against a publication: said as advice, and no command', async () => {
    const blocked = [
      { code: 'SNAPSHOT_CHANGED', source: 'content' },
      { code: 'CODE_CHANGED', source: null },
      { code: 'PREVIEW_UNVERIFIED', source: null },
    ];
    const run = await diffOf(pages, { publication: { ...PAGES_ONLY, blocked } });
    assertLines(run, [
      'Known now against a publication (this may be overstated): source content has another snapshot now; ' +
        'the code changed after the preview was made; the source snapshots of the preview are not recorded.',
    ]);
    assert.match(run.stdout, /No command to publish/);
    const json = await diffOf(pages, { publication: { ...PAGES_ONLY, blocked } }, ['--json']);
    assert.deepEqual(json.json.publish, { commands: [], reason: 'BLOCKED' });
  });

  test('blockers that could not be told: not known, and the command is given', async () => {
    const run = await diffOf(pages, { publication: { ...PAGES_ONLY, blocked: null } });
    assertLines(run, ['Not known: whether something stands against a publication now.', PLAIN]);
  });

  test('nothing is live: nothing is said of a publication', async () => {
    const releases = { preview: RELEASES.preview, live: null };
    const run = await diffOf([pageOf('page', 'new')], { releases, sameCode: null, publication: null });
    assertLines(run, [
      'Live     nothing yet',
      'No command to publish: nothing is live yet, and what a publication would do then is not told.',
    ]);
    assert.doesNotMatch(run.stdout, /^Code /m);
  });

  test('facts that are not recorded are said as such', async () => {
    const bare = { ...RELEASES.live, codeRevisions: [], sources: null };
    const run = await diffOf(pages, { releases: { ...RELEASES, live: bare } });
    assertLines(run, [`code ${answers.CD}, revision not recorded`, 'source snapshots: not recorded']);
  });

  for (const [code, text] of [
    ['PREVIEW_MOVED', 'The preview is another release now than the one compared here'],
    ['LIVE_MOVED', 'Live is another release now than the one compared here'],
  ]) {
    test(`${code}: a warning, and no command`, async () => {
      const detail = { warnings: [{ code, page: null }] };
      const run = await diffOf(pages, detail);
      assert.equal(run.code, 0);
      assertLines(run, [text]);
      assert.match(run.stdout, /No command to publish: .* Run `foliwake release diff` again\./);
      assert.equal((await diffOf(pages, detail, ['--json'])).json.publish.reason, code);
    });
  }

  test('headers and footers that could not be read: in part, and no address that may be none', async () => {
    const detail = { partsKnown: false, complete: false, warnings: [{ code: 'PARTS_NOT_KNOWN', page: null }] };
    const run = await diffOf(pages, detail);
    assert.equal(run.code, 1);
    assert.match(run.stdout, /Which pages are headers and footers could not be read/);
    assert.doesNotMatch(run.stdout, /example\.com/);
  });

  test('a folder without a link, or linked to another site: no command', async () => {
    await link('other-site');
    const other = await diffOf(pages, {}, ['--site', SITE, '--json']);
    assert.deepEqual(other.json.publish, { commands: [], reason: 'FOLDER_NOT_LINKED' });
    await rm(linkFile());
    const none = await diffOf(pages);
    assert.match(none.stdout, /works in the folder that is linked to the site, and this one is not/);
  });

  test('a caller who may not list the sites gets the comparison without public addresses', async () => {
    fake.handlers['sites.list'] = () => {
      throw failure('FORBIDDEN', 'forbidden', 'Not yours.', 403);
    };
    const run = await diffOf(pages, {}, ['--json']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(run.json.addresses, { preview: null, live: null });
  });
});

describe('release diff: codes of a newer server', () => {
  const UNKNOWN = '(this command does not know it: update the CLI)';
  const page = [pageOf('page', 'changed')];

  for (const [field, value, text] of [
    ['code', 'code-later', 'What a publication does about code'],
    ['onlyLive', 'archived', 'What becomes of pages only on live'],
  ]) {
    test(`publication.${field}: shown as it is, with no other meaning and no command`, async () => {
      const publication = { ...CODE_WAITS, [field]: value };
      const run = await diffOf(page, { publication });
      assertLines(run, [`${text}: ${value} ${UNKNOWN}.`]);
      assert.match(run.stdout, /No command to publish: .* Update the CLI\./);
      assert.doesNotMatch(run.stdout, /foliwake publish|A migration made/);
      const { json } = await diffOf(page, { publication }, ['--json']);
      assert.deepEqual(json.publish, { commands: [], reason: 'UNKNOWN_CODE' });
      assert.equal(json.detail.publication[field], value);
    });
  }

  test('a warning, a change of a page, a blocker and a result', async () => {
    const warnings = [
      { code: 'PAGE_SHRANK', page: 'odd', when: ['later'] },
      { code: 'toString', page: null },
    ];
    const publication = { ...PAGES_ONLY, blocked: [{ code: 'FROZEN', source: null }] };
    const run = await diffOf([pageOf('odd', 'merged')], { warnings, publication });
    assertLines(run, [
      `PAGE_SHRANK ${UNKNOWN}: page odd: later ${UNKNOWN}`,
      `toString ${UNKNOWN}`,
      `merged ${UNKNOWN} (1 page)`,
      '/odd  (odd)',
      `Known now against a publication (this may be overstated): FROZEN ${UNKNOWN}.`,
    ]);
  });

  test('changes and states of items and files, and what is told of the rest', async () => {
    const items = [itemOf('a/pic', 'cropped', { live: [at(1)], preview: [at(1)] })];
    const files = [{ name: 'a.csv', companionOf: null, change: 'renamed', live: null, preview: null }];
    const told = differenceOf({ items, files, pictureFiles: 'reordered', other: 'layout' });
    const hidden = { state: 'sampled', details: 'summarised', count: 2, changes: [] };
    const run = await diffOf([
      changedWith(told),
      pageOf('hidden', 'changed', { difference: { ...differenceOf(), items: hidden, files: hidden } }),
    ]);
    assertLines(run, [
      `picture a/pic: cropped ${UNKNOWN}: on live version 1 at 1 place, in the preview version 1 at 1 place`,
      `data file a.csv: renamed ${UNKNOWN}`,
      `Stored picture files: reordered ${UNKNOWN}`,
      `The rest of the page: layout ${UNKNOWN}`,
      `2 items of Media differ; summarised ${UNKNOWN}`,
      `2 data files differ; summarised ${UNKNOWN}`,
      `Not known: other changes of pictures and files of Media (sampled ${UNKNOWN})`,
      `Not known: changes of data files (sampled ${UNKNOWN})`,
    ]);
  });
});

describe('release diff: --page and exit codes', () => {
  const broken = { state: 'record-missing', details: 'shown', count: 0, changes: [] };
  const pages = [
    pageOf('lost', 'changed'),
    pageOf('part', 'changed', { difference: { ...differenceOf(), items: broken } }),
    pageOf('team', 'moved', { path: '/team', livePath: '/people' }),
    pageOf('old', 'live-only'),
  ];
  const detail = {
    complete: false,
    warnings: [
      { code: 'PAGE_LOST_PICTURES', page: 'lost' },
      { code: 'PAGE_NOT_COMPARED', page: 'part' },
      { code: 'PAGES_ONLY_ON_LIVE', page: null },
    ],
  };
  const one = (page, ...args) => diffOf(pages, detail, ['--page', page, '--json', ...args]);

  test('by id, by address and by the address on live: that page and its warnings alone', async () => {
    for (const asked of ['team', '/team', '/people']) {
      const { code, json } = await one(asked, '--exit-code');
      assert.equal(code, 0);
      assert.deepEqual(json.page, { asked, ids: ['team'] });
      assert.deepEqual(json.detail.pages, [pages[2]]);
      assert.deepEqual(json.detail.warnings, []);
      assert.equal(json.pages.length, 3);
    }
    const text = await diffOf(pages, detail, ['--page', '/team']);
    assertLines(text, [
      `foliwake publish --page team --expect ${PREVIEW}`,
      'Sends team alone. Not sent: 2 other pages that the preview changes.',
    ]);
    assert.doesNotMatch(text.stdout, /\/lost/);
  });

  test('the exit code is about the page asked for', async () => {
    assert.equal((await one('lost', '--exit-code')).code, 2);
    assert.equal((await one('lost')).code, 0);
    assert.equal((await one('part')).code, 1);
    const live = await one('/old', '--exit-code');
    assert.deepEqual(live.json.detail.warnings, [{ code: 'PAGES_ONLY_ON_LIVE', page: null }]);
    assert.equal(live.code, 2);
  });

  test('warnings about the whole preview stay beside a page, told apart, and count', async () => {
    const plain = { path: '/index.plain.html', kind: 'plain', how: 'removed', when: ['pages'] };
    const gone = {
      addressesGone: [plain],
      warnings: [
        { code: 'PAGE_LOST_PICTURES', page: 'lost' },
        { code: 'PUBLIC_ADDRESS_GONE', page: null, when: ['pages'] },
        { code: 'LATER', page: null },
      ],
    };
    const run = await diffOf(pages, gone, ['--page', '/team', '--exit-code']);
    assert.equal(run.code, 2);
    assert.deepEqual(run.stdout.split('\n').slice(0, 6), [
      'Warnings',
      '  About the whole preview:',
      '    Addresses of live, besides its pages, that would go or close:',
      '      /index.plain.html (plain HTML of the home page): live has it, and the result would not, ' +
        "when the pages are published on live's code",
      '    LATER (this command does not know it: update the CLI)',
      '',
    ]);
    const whole = await diffOf(pages, gone);
    assert.doesNotMatch(whole.stdout, /About the whole preview/);
  });

  test('every command to publish names the page asked for, and none is given when nothing of it is sent', async () => {
    const changed = [pageOf('page', 'changed'), pageOf('other', 'new'), pageOf('old', 'live-only')];
    const swapped = [
      pageOf('one', 'moved', { path: '/new', livePath: '/here' }),
      pageOf('two', 'moved', { path: '/here', livePath: '/was' }),
    ];
    const alone = (flags) => `foliwake publish ${flags} --expect ${PREVIEW}`;
    for (const [pages, asked, publication, commands] of [
      [changed, 'page', PAGES_ONLY, [alone('--page page')]],
      [changed, '/page', PAGES_AND_CODE, [alone('--page page --with-code')]],
      [changed, '/other', CODE_WAITS, [alone('--page other'), alone('--page other --with-code')]],
      [swapped, '/here', PAGES_ONLY, [alone('--page one --page two')]],
      [changed, 'old', PAGES_ONLY, []],
      [changed, 'old', CODE_WAITS, []],
      [changed, '/same', PAGES_AND_CODE, []],
    ]) {
      const { json } = await diffOf(pages, { publication }, ['--page', asked, '--json']);
      const printed = json.publish.commands.map(({ command }) => command);
      assert.deepEqual(printed, commands, `${asked}, ${publication.code}`);
      assert.equal(json.publish.reason, commands.length === 0 ? 'NOTHING_TO_PUBLISH' : null);
    }
    const text = await diffOf(changed, {}, ['--page', 'old']);
    assertLines(text, [
      'No command to publish: a publication sends nothing of old. `foliwake release diff` shows all that it sends.',
    ]);
  });

  test('under a command stands what it sends of the page and what it leaves', async () => {
    const single = [pageOf('page', 'changed')];
    const publication = CODE_WAITS;
    const alone = await diffOf(single, { publication }, ['--page', 'page']);
    assertLines(alone, [
      'Sends page alone.',
      `Builds every live page again on code ${NEW_CODE}. All of it goes live as one release.`,
    ]);
    assert.doesNotMatch(alone.stdout, /not shown here/);
    const more = await diffOf([...single, pageOf('other', 'live-only')], { publication }, ['--page', 'page']);
    assertLines(more, [
      'Sends page alone.',
      `Builds every live page again on code ${NEW_CODE}. All of it goes live as one release. ` +
        '1 page that differs is not shown here. ' +
        'It is refused when a live page that is not named has edits too: they cannot wait for later.',
    ]);
  });

  test('--page is complete only when every gap is about other pages', async () => {
    const lostOnly = { code: 'PAGE_LOST_PICTURES', page: 'lost' };
    const elsewhere = { code: 'PAGE_NOT_COMPARED', page: 'part' };
    const exitOf = async (over) => (await diffOf(pages, { ...detail, ...over }, ['--page', 'lost'])).code;
    assert.equal(await exitOf({ warnings: [lostOnly, elsewhere] }), 0);
    assert.equal(await exitOf({ warnings: [lostOnly] }), 1, 'a gap without a reason');
    assert.equal(await exitOf({ warnings: [elsewhere, { code: 'LATER', page: null }] }), 1, 'an unknown reason');
    assert.equal(await exitOf({ warnings: [elsewhere, { code: 'LATER', page: 'lost' }] }), 1, 'one about the page');
    assert.equal(await exitOf({ warnings: [elsewhere], partsKnown: false }), 1);
    assert.equal(await exitOf({ warnings: [elsewhere], addressesGone: null }), 1);
  });

  test('a page that is the same on both: said, exit 0; one the site does not have: refused', async () => {
    const same = await diffOf(pages, detail, ['--page', '/same']);
    assert.equal(same.code, 0, same.stderr);
    assertLines(same, ['No warnings.', '/same does not differ: the preview has it as live does.']);
    const unknown = await one('/typo');
    assert.equal(unknown.code, 1);
    assert.equal(unknown.json.error.code, 'PAGE_UNKNOWN');
  });

  test('--exit-code: 0 without warnings, 2 with; 1 when it is compared in part', async () => {
    const page = [pageOf('page', 'changed')];
    const warnings = [{ code: 'PAGE_LOST_PICTURES', page: 'page' }];
    assert.equal((await diffOf(page, {}, ['--exit-code'])).code, 0);
    assert.equal((await diffOf(page, { warnings }, ['--exit-code'])).code, 2);
    assert.equal((await diffOf(page, { warnings })).code, 0);
    assert.equal((await diffOf(page, { warnings, complete: false }, ['--exit-code'])).code, 1);
  });
});
