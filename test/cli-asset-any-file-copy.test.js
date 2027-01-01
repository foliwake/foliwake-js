// `foliwake asset export` and `import` with files of every kind, against fake servers: the second version of the list
// says the kind and the original extension, the first one is still read, a download stays one, and a large file goes
// to the other site in parts.
import assert from 'node:assert/strict';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { parseList } from '../packages/cli/dist/media/export-list.js';
import { LockedFile } from '../packages/cli/dist/media/locked-file.js';
import { PART_BYTES, SITE, sha256Of } from './helpers/fake-files-api.js';
import { contentOf, filesIn, listOf, picture, twoSites } from './helpers/media-copy.js';

const PDF = Buffer.from('%PDF-1.7 the manual');
const PAGE = Buffer.from('<script>alert(1)</script>');
const MP3 = Buffer.from('ID3 a recording');
/** Three parts, the last one short. */
const LARGE = Buffer.alloc(2 * PART_BYTES + 100, 7);
const download = (original) => ({ format: { ext: 'fwdl', original } });

describe('export and import of files of every kind', { timeout: 280_000 }, () => {
  let sites;
  let from;
  let to;
  let folder;
  before(async () => {
    sites = await twoSites();
    ({ from, to } = sites);
  });
  after(() => sites?.close());
  beforeEach(async () => {
    sites.reset();
    folder = await sites.newFolder();
  });

  async function exported() {
    const run = await from.run(['export', folder, '--json']);
    assert.equal(run.code, 0, run.stderr);
    return run.json;
  }
  const imported = () => to.run(['import', folder, '--yes', '--json']);
  async function done() {
    const run = await imported();
    assert.equal(run.code, 0, run.stderr);
    return run.json;
  }
  async function rewriteList(change) {
    const list = await listOf(folder);
    change(list);
    await writeFile(path.join(folder, '_media.json'), JSON.stringify(list));
  }

  function fill() {
    from.put('manuals/engine', [PDF], { ...download('pdf'), title: 'Engine', aliases: ['engine'] });
    from.put('page', [PAGE], download('html'));
    from.put('song', [MP3], { format: { ext: 'mp3' }, tags: ['music'] });
    from.put('song-as-it-is', [MP3], download('mp3'));
    from.put('line', [picture(1)], { alt: 'A line' });
  }

  test('a round trip: every file under its own extension, each item of its kind', async () => {
    fill();
    await exported();
    assert.deepEqual(await filesIn(folder), [
      '_media.json',
      'line.png',
      'manuals/engine.pdf',
      'page.html',
      'song-as-it-is.mp3',
      'song.mp3',
    ]);
    assert.deepEqual(await readFile(path.join(folder, 'manuals/engine.pdf')), PDF);
    const { schema, items } = await listOf(folder);
    assert.equal(schema, 'foliwake-media-export/2');
    assert.deepEqual(
      items.map(({ name, kind, ext, original }) => [name, kind, ext, original]),
      [
        ['line', 'image', 'png', null],
        ['manuals/engine', 'file', 'fwdl', 'pdf'],
        ['page', 'file', 'fwdl', 'html'],
        ['song', 'audio', 'mp3', null],
        ['song-as-it-is', 'file', 'fwdl', 'mp3'],
      ],
    );
    await done();
    assert.deepEqual(contentOf(to), contentOf(from));
    const again = await done();
    assert.ok(again.items.every(({ state }) => state === 'there'));
  });

  test('a list of the first version is still read', async () => {
    from.put('line', [picture(1)], { alt: 'A line' });
    from.put('song', [MP3], { format: { ext: 'mp3' } });
    await exported();
    await rewriteList((list) => {
      list.schema = 'foliwake-media-export/1';
      for (const item of list.items) {
        delete item.kind;
        delete item.original;
      }
    });
    await done();
    assert.deepEqual(contentOf(to), contentOf(from));
  });

  test('a download of a first list is refused by itself: its extension is not known', async () => {
    from.put('engine', [PDF], download('pdf'));
    from.put('line', [picture(1)]);
    await exported();
    await rename(path.join(folder, 'engine.pdf'), path.join(folder, 'engine.fwdl'));
    await rewriteList((list) => {
      list.schema = FIRST;
      list.items[0].file = 'engine.fwdl';
      for (const item of list.items) for (const word of ['kind', 'original']) delete item[word];
    });
    const run = await imported();
    assert.equal(run.code, 1);
    const [engine, line] = run.json.items;
    assert.deepEqual([engine.state, line.outcome], ['refused', 'done']);
    assert.match(engine.why, /the first version, which does not say what extension its file had\. Export it again/);
    assert.deepEqual(Object.keys(contentOf(to)), ['line']);
  });

  test('no kind goes with the file of another one', async () => {
    const EXTENSIONS = {
      ...{ image: 'png', audio: 'mp3', text: 'csv', geojson: 'geojson', indexed: 'fwix' },
      ...{ video: 'mp4', file: 'fwdl' },
    };
    from.put('a', [PDF], { format: { ext: 'png' } });
    await exported();
    const list = await listOf(folder);
    for (const [kind, own] of Object.entries(EXTENSIONS)) {
      for (const ext of [...Object.values(EXTENSIONS), 'xyz']) {
        const original = ext === 'fwdl' ? 'pdf' : null;
        const item = { ...list.items[0], kind, ext, original, file: `a.${original ?? ext}` };
        const read = () => parseList(Buffer.from(JSON.stringify({ ...list, items: [item] })));
        if (ext === own) assert.equal(read().items[0].kind, kind);
        else assert.throws(read, /item 1 has no usable "kind"/, `${kind} with ${ext}`);
      }
    }
  });

  test('a file that is replaced between two parts: none of the new one leaves', async () => {
    from.put('film', [LARGE], download('mp4'));
    await exported();
    const place = path.join(folder, 'film.mp4');
    to.api.state.intercept = async (request) => {
      if (!/\/parts\/1$/.test(request)) return;
      await writeFile(`${place}.new`, Buffer.alloc(LARGE.length, 2));
      await rename(`${place}.new`, place);
    };
    const run = await imported();
    assert.match(run.stderr, /film\.mp4 changed while it was read/);
    const [{ parts }] = [...to.api.state.sessions.values()];
    assert.deepEqual(parts, [LARGE.subarray(0, PART_BYTES)]);
    assert.equal(to.catalog.items.length, 0);
  });

  test('a file that changes while it is sent is not imported', async () => {
    from.put('film', [LARGE], download('mp4'));
    await exported();
    to.api.state.intercept = async (request) => {
      if (request.endsWith('/complete')) await appendFile(path.join(folder, 'film.mp4'), 'more');
    };
    const run = await imported();
    assert.match(run.stderr, /film\.mp4 changed while it was read/);
    assert.equal(to.catalog.items.length, 0);
  });

  const DAMAGED = [
    ['a download without its original extension', (item) => (item.original = null), /item 1 has no usable "original"/],
    ['a kind that is not that of the file', (item) => (item.kind = 'audio'), /item 1 has no usable "kind"/],
    ['an extension that is a path', (item) => (item.original = '../x'), /item 1 has no usable "original"/],
    ['a file elsewhere', (item) => (item.file = 'engine.fwdl'), /item 1 has no usable "file"/],
    ['a list of the first version with a word of the second', (_item, list) => (list.schema = FIRST), /no usable/],
  ];
  const FIRST = 'foliwake-media-export/1';
  for (const [name, change, message] of DAMAGED) {
    test(`refused before anything is asked: ${name}`, async () => {
      from.put('engine', [PDF], download('pdf'));
      await exported();
      await rewriteList((list) => change(list.items[0], list));
      const run = await imported();
      assert.equal(run.code, 1);
      assert.match(run.stderr, message);
      assert.deepEqual(to.api.state.requests, []);
    });
  }

  test('a large file goes in parts, and a stopped import goes on from there', async () => {
    from.put('film', [LARGE], download('mp4'));
    await exported();
    to.api.state.intercept = (request) => (/parts\/3$/.test(request) ? 'destroy' : undefined);
    const cut = await imported();
    assert.equal(cut.code, 1);
    assert.equal(to.catalog.items.length, 0);
    to.api.state.intercept = () => undefined;
    const report = await done();
    assert.equal(report.items[0].sent, 100);
    assert.equal(to.asked('PUT /catalog/uploads/up_1/parts/1'), 1);
    assert.deepEqual(contentOf(to), contentOf(from));
  });

  test('a site on an older server gets its pictures; the other files are refused with the reason', async () => {
    fill();
    await exported();
    to.catalog.takesFiles = false;
    const run = await imported();
    assert.equal(run.code, 1);
    assert.deepEqual(Object.keys(contentOf(to)), ['line']);
    const why = Object.fromEntries(run.json.items.map((item) => [item.name, item.why]));
    assert.match(why.page, /takes only pictures into its media catalog: its Foliwake engine is older/);
    assert.match(why.song, /MEDIA_KIND_UNSUPPORTED/);
  });

  test('an unfinished export of an earlier version of the command goes on', async () => {
    from.put('line', [picture(1)]);
    const root = `${folder}.unfinished`;
    await mkdir(root, { recursive: true });
    const mark = await LockedFile.open(path.join(root, '_unfinished.sqlite'), { make: true });
    mark.put('export', JSON.stringify({ schema: FIRST, server: from.api.origin, site: SITE }));
    mark.close();
    await exported();
    assert.equal((await listOf(folder)).schema, 'foliwake-media-export/2');
  });
});
