// The first step of `foliwake asset send`, and the file it makes: which drafts are listed, what the list says of them,
// that nothing is sent; and a list from anywhere, which is refused unless every part of it is what it may be.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { BATCH_SCHEMA, parseBatch } from '../packages/cli/dist/media/batch-list.js';
import { LIST, batchSite, fileOf } from './helpers/batch-project.js';
import { sha256Of } from './helpers/fake-files-api.js';
import { png } from './helpers/pictures.js';

const [ONE, TWO, THREE, FOUR] = [1, 2, 3, 4].map(png);

describe('the parser of a list', () => {
  const NEW = {
    name: 'signs/new',
    sha256: sha256Of(ONE),
    bytes: 67,
    ext: 'png',
    replaces: null,
    title: null,
    alt: null,
    tags: [],
  };
  const PAGE = { id: 'a', path: '/a', channels: [{ channel: 'live', path: '/a', shared: null }] };
  const { title: _title, alt: _alt, tags: _tags, ...listed } = NEW;
  const REPLACING = {
    ...listed,
    name: 'signs/arm',
    replaces: { item: 'as_1', rev: 3, version: 2 },
    pages: { complete: true, site: [PAGE], working: [{ file: 'content/a.md', id: null, path: null }] },
  };
  const listOf = (...pictures) => ({
    schema: BATCH_SCHEMA,
    server: 'https://cms.example.com',
    site: 'docs',
    takenAt: '2026-01-05T10:00:00.000Z',
    pictures,
  });
  const parse = (value) => parseBatch(Buffer.from(JSON.stringify(value)), LIST);

  test('takes what is written, with words of every kind on a new picture', () => {
    const words = [
      { title: 'Arm', alt: 'An arm', tags: ['a b'] },
      { alt: { en: 'An arm', de: 'Ein Arm' } },
      { alt: '' },
    ];
    for (const more of words) {
      const list = listOf({ ...NEW, ...more }, REPLACING);
      assert.deepEqual(parse(list), list);
    }
  });

  const pages = (more) => ({ ...REPLACING, pages: { ...REPLACING.pages, ...more } });
  const replaces = (more) => ({ ...REPLACING, replaces: { ...REPLACING.replaces, ...more } });
  // [what, the list, what the message says]
  const REFUSED = [
    ['a name twice', listOf(NEW, { ...REPLACING, name: NEW.name }), /signs\/new is given twice/],
    ['a title on a replacement', listOf({ ...REPLACING, title: 'Arm' }), /words stay: remove "title"/],
    ['no alt text on a replacement', listOf({ ...REPLACING, alt: null }), /words stay: remove "alt"/],
    ['tags on a replacement', listOf({ ...REPLACING, tags: [] }), /words stay: remove "tags"/],
    ['an unknown key of the list', { ...listOf(NEW), force: true }, /"force"/],
    ['an unknown key of a picture', listOf({ ...NEW, file: '../x.png' }), /"file"/],
    ['an unknown key of what is replaced', listOf(replaces({ force: true })), /"replaces"/],
    ['an unknown key of the pages', listOf(pages({ more: 1 })), /"pages"/],
    ['an unknown key of a page', listOf(pages({ site: [{ ...PAGE, title: 'A' }] })), /"pages"/],
    ['pages on a new picture', listOf({ ...NEW, pages: REPLACING.pages }), /"pages"/],
    ['a missing field', listOf({ ...REPLACING, pages: undefined }), /"pages"/],
    ['a name that is a path', listOf({ ...NEW, name: '../signs/new' }), /"name"/],
    ['a name in other letters', listOf({ ...NEW, name: 'Signs/new' }), /"name"/],
    ['a short hash', listOf({ ...NEW, sha256: 'abc' }), /"sha256"/],
    ['a title of nothing', listOf({ ...NEW, title: ' ' }), /"title"/],
    ['an alt text for no language', listOf({ ...NEW, alt: {} }), /"alt"/],
    ['an alt text that is no text', listOf({ ...NEW, alt: { en: 1 } }), /"alt"/],
    ['another format', { ...listOf(NEW), schema: 'foliwake-picture-batch/2' }, /not of the format/],
    ['no picture', listOf(), /lists no picture/],
    ['an address as the server', { ...listOf(NEW), server: 'https://cms.example.com/x' }, /"server"/],
    ['no object', [], /no list of pictures/],
  ];
  for (const [what, value, message] of REFUSED) {
    test(`refuses ${what}`, () => assert.throws(() => parse(value), { message }));
  }

  test('refuses what is not JSON', () => assert.throws(() => parseBatch(Buffer.from('{'), LIST), /is not JSON/));
});

describe('foliwake asset send --save', { timeout: 280_000 }, () => {
  let site;
  before(async () => {
    site = await batchSite();
  });
  after(() => site?.close());
  beforeEach(() => site.reset());

  const itemOf = (name) => site.catalog.find(name);

  test('lists every draft that is new or different, and sends nothing', async () => {
    site.catalog.put('signs/arm', [fileOf(ONE), fileOf(THREE)], { aliases: ['signs/old'] });
    site.catalog.put('signs/same', [fileOf(TWO)]);
    site.catalog.shown['signs/arm'] = [{ id: 'a', live: true, preview: true, previewAs: { shared: 'header' } }];
    const folder = await site.project({ 'signs/arm': FOUR, 'signs/new': TWO, 'signs/same': TWO });
    const use = { file: 'content/b.md', line: 4, page: { id: 'b', path: '/b' } };
    folder.work({
      named: [
        { ...use, name: 'signs/old' },
        { ...use, line: 9, name: 'signs/arm' },
      ],
    });
    const run = await folder.save();
    const { pictures, server, ...list } = await folder.list();
    assert.equal(server, site.api.origin);
    assert.deepEqual([list.schema, list.site], [BATCH_SCHEMA, 'docs']);
    const { id, rev } = itemOf('signs/arm');
    const channels = [
      { channel: 'live', path: '/a', shared: null },
      { channel: 'preview', path: '/a', shared: 'header' },
    ];
    const [arm, fresh] = pictures;
    assert.deepEqual(arm, {
      name: 'signs/arm',
      ...fileOf(FOUR),
      bytes: FOUR.length,
      replaces: { item: id, rev, version: 2 },
      pages: {
        complete: true,
        site: [{ id: 'a', path: '/a', channels }],
        working: [{ file: 'content/b.md', id: 'b', path: '/b' }],
      },
    });
    const words = { title: null, alt: null, tags: [] };
    assert.deepEqual(fresh, { name: 'signs/new', ...fileOf(TWO), bytes: TWO.length, replaces: null, ...words });
    assert.equal(pictures.length, 2);
    assert.deepEqual(site.writes(), []);
    // The catalog shows the picture of the new draft as another item: told now, before anybody approves it.
    assert.equal(run.code, 1);
    assert.match(run.stdout, /signs\/new: refused\n {4}the site has this picture as signs\/same/);
    assert.match(run.stdout, /signs\/arm: replaces version 2, 67 B\n {4}used on 2 pages/);
  });

  test('only the drafts that are named; the text says what comes next', async () => {
    const folder = await site.project({ 'signs/a': ONE, 'signs/b': TWO });
    const run = await folder.save('asset:signs/b');
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      (await folder.list()).pictures.map(({ name }) => name),
      ['signs/b'],
    );
    assert.match(run.stdout, /signs\/b: new, 67 B\n {4}warning: no alt text/);
    assert.match(run.stdout, /Nothing was sent\.[^]*Then: foliwake asset send --list batch\.json\n$/);
  });

  test('a name without a draft to send is refused, each of them named, and no list is written', async () => {
    site.catalog.put('signs/same', [fileOf(TWO)]);
    const folder = await site.project({ 'signs/a': ONE, 'signs/same': TWO });
    const run = await folder.save('signs/a', 'signs/none', 'signs/same');
    assert.equal(run.code, 1);
    assert.match(run.stderr, /signs\/none: no draft has this name\nsigns\/same: matches: the current version/);
    assert.equal(await folder.has(LIST), false);
  });

  test('an invalid draft is passed over and named; with nothing to list no file is written', async () => {
    const folder = await site.project({ 'signs/empty': '' });
    const run = await folder.send('--save', LIST, '--json');
    assert.deepEqual([run.code, run.json.list, run.json.passedOver[0].state], [1, null, 'invalid']);
    assert.match(run.stderr, /Not in the list: \S+signs\/empty\.png: invalid: it is empty/);
    assert.equal(await folder.has(LIST), false);
  });

  test('a catalog that gives no answer: no list', async () => {
    const folder = await site.project({ 'signs/a': ONE });
    site.catalog.intercept = () => ({ code: 'ROLE_FORBIDS', category: 'forbidden', message: 'No.', retryable: false });
    const run = await folder.save();
    assert.equal(run.code, 1);
    assert.match(run.stderr, /ROLE_FORBIDS/);
    assert.equal(await folder.has(LIST), false);
  });

  test('a file that is there is not overwritten, and nothing is asked', async () => {
    const folder = await site.project({ 'signs/a': ONE });
    await writeFile(path.join(folder.cwd, LIST), 'mine');
    const run = await folder.save();
    assert.equal(run.code, 1);
    assert.match(run.stderr, /batch\.json exists and is not overwritten/);
    assert.equal(await readFile(path.join(folder.cwd, LIST), 'utf8'), 'mine');
    assert.deepEqual(site.api.state.requests, []);
  });

  test('exactly one of --save and --list; names, --dry-run and --approved have their step', async () => {
    const folder = await site.project({ 'signs/a': ONE });
    const REFUSED = [
      [],
      ['--save', 'a.json', '--list', 'b.json'],
      ['signs/a', '--list', 'b.json', '--dry-run'],
      ['--save', 'a.json', '--dry-run'],
      ['--save', 'a.json', '--approved', 'x'],
      ['--save', 'a.json', '--all-pages'],
      ['--list', 'b.json', '--dry-run', '--approved', 'x'],
    ];
    for (const args of REFUSED) assert.equal((await folder.send(...args)).code, 2, args.join(' '));
    assert.deepEqual(site.api.state.requests, []);
  });

  test('asset drafts names the command when two or more can be sent', async () => {
    const [one, two] = [await site.project({ a: ONE }), await site.project({ a: ONE, b: TWO })];
    assert.doesNotMatch((await one.asset(['drafts'])).stdout, /asset send/);
    const { stdout } = await two.asset(['drafts']);
    assert.match(stdout, /these 2 together and send them:\n {2}foliwake asset send --save batch\.json\n$/);
    const command = stdout.trimEnd().split('\n').at(-1).trim().split(' ');
    assert.equal((await two.asset(command.slice(2))).code, 0);
  });
});
