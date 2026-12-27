// `foliwake asset export` against a fake server: what it writes and lists, that a stopped run goes on, that a file it
// did not write is never replaced, and what it makes of a damaged picture, a catalog that changes and names that are
// no files.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { fileFor, refuseUnfitNames } from '../packages/cli/dist/media/export-list.js';
import { sha256Of } from './helpers/fake-files-api.js';
import { filesIn, holdAfter, listOf, picture, twoSites } from './helpers/media-copy.js';

const [ONE, TWO, THREE] = [picture(1), picture(2), picture(3)];

describe('the names of files', () => {
  const versionOf = (n) => ({ n, ext: 'png' });

  test('a picture, an earlier version, and a name Windows keeps for itself', () => {
    assert.equal(fileFor('photos/bread', versionOf(2), true), 'photos/bread.png');
    assert.equal(fileFor('photos/bread', versionOf(1), false), '_versions/photos/bread/v1.png');
    assert.equal(fileFor('aux/con', versionOf(1), true), '_aux/_con.png');
    assert.equal(fileFor('com1/console', versionOf(1), true), '_com1/console.png');
  });

  const named = (...names) => names.map((name) => ({ name, file: fileFor(name, versionOf(1), true), ext: 'png' }));
  test('two names that are one file on some file system', () => {
    assert.throws(() => refuseUnfitNames(named('photos/bread', 'photos/Bread')), /would be one file/);
    assert.throws(() => refuseUnfitNames(named('caf\u00e9', 'cafe\u0301')), /would be one file/);
    refuseUnfitNames(named('photos/bread', 'photos/bread-2', 'photos/bread/slice'));
  });
  for (const name of ['../out', '/etc/x', 'a//b', 'a\\b', '_media', '.hidden', 'C:/x']) {
    test(`${name} is no name of an item`, () => assert.throws(() => refuseUnfitNames(named(name)), /no name of an/));
  }
});

describe('foliwake asset export', { timeout: 280_000 }, () => {
  let sites;
  let site;
  let folder;
  before(async () => {
    sites = await twoSites();
    site = sites.from;
  });
  after(() => sites?.close());
  beforeEach(async () => {
    sites.reset();
    folder = await sites.newFolder();
  });

  const inFolder = (file) => path.join(folder, file);
  const originals = () => site.asked('GET /api/sites/docs/media/items/');
  const exported = (...more) => site.run(['export', folder, ...more]);
  async function done(...more) {
    const run = await exported(...more, '--json');
    assert.equal(run.code, 0, run.stderr);
    return run.json;
  }

  /** Two items, one with a history, a former name and all the words. */
  function fill() {
    site.put('photos/bread', [ONE, TWO], {
      title: 'Bread',
      alt: { en: 'A loaf', de: 'Ein Brot' },
      tags: ['food', 'food', 'warm'],
      aliases: ['bread'],
    });
    site.put('line', [THREE], { alt: '' });
  }

  test('the current versions, and a list that says all of them', async () => {
    fill();
    const report = await done();
    assert.deepEqual(await filesIn(folder), ['_media.json', 'line.png', 'photos/bread.png']);
    assert.deepEqual(await readFile(inFolder('photos/bread.png')), TWO);
    assert.deepEqual([report.files, report.fetched, report.here, report.earlierVersions], [2, 2, 0, 1]);
    const list = await listOf(folder);
    assert.deepEqual([list.schema, list.site, list.under], ['foliwake-media-export/1', 'docs', null]);
    const [line, bread] = list.items;
    assert.deepEqual([line.name, line.alt], ['line', '']);
    const { id, versions, ...words } = bread;
    assert.match(id, /^as_/);
    assert.deepEqual(words, {
      name: 'photos/bread',
      title: 'Bread',
      alt: { en: 'A loaf', de: 'Ein Brot' },
      tags: ['food', 'food', 'warm'],
      formerNames: ['bread'],
      current: 2,
    });
    const { at, ...version } = versions[0];
    assert.equal(at, '2026-01-05T09:00:00Z');
    const facts = { n: 2, sha256: sha256Of(TWO), bytes: TWO.length, ext: 'png' };
    assert.deepEqual([versions.length, version], [1, { ...facts, file: 'photos/bread.png' }]);
  });

  test('all versions; then a run without them is refused, since its list would say less', async () => {
    fill();
    await done('--all-versions');
    const files = ['_media.json', '_versions/photos/bread/v1.png', 'line.png', 'photos/bread.png'];
    assert.deepEqual(await filesIn(folder), files);
    const less = await exported();
    assert.equal(less.code, 1);
    assert.match(less.stderr, /has an export of site docs .* with all versions, not of site docs/);
  });

  test('--under takes one folder of the catalog, and a folder without items is an error', async () => {
    fill();
    await done('--under', 'photos/');
    assert.deepEqual(await filesIn(folder), ['_media.json', 'photos/bread.png']);
    assert.match((await exported()).stderr, /Name another folder/);
    folder = await sites.newFolder();
    assert.match((await exported('--under', 'foto')).stderr, /has no items below foto/);
    assert.equal((await exported('--under', '../x')).code, 2);
  });

  test('a second run fetches nothing; a new version and a new name are followed', async () => {
    fill();
    await done();
    const again = await done();
    assert.deepEqual([again.fetched, again.here, originals()], [0, 2, 2]);
    const [bread, line] = site.catalog.items;
    site.api.state.stored.set(`${sha256Of(ONE)}.png`, ONE);
    bread.versions.push({ ...bread.versions[0], n: 3 });
    Object.assign(bread, { current: 3, rev: 2 });
    Object.assign(line, { path: 'lines/thin', aliases: ['line'], rev: 2 });
    const third = await done();
    assert.deepEqual([third.fetched, third.leftOver], [2, ['line.png']]);
    assert.deepEqual(await readFile(inFolder('photos/bread.png')), ONE);
    assert.deepEqual(await filesIn(folder), ['_media.json', 'line.png', 'lines/thin.png', 'photos/bread.png']);
  });

  describe('files it did not write', () => {
    test('one that differs is in the way: nothing at all is written', async () => {
      fill();
      await mkdir(inFolder('photos'), { recursive: true });
      await writeFile(inFolder('photos/bread.png'), ONE); // an earlier version, but nobody says from where
      const run = await exported();
      assert.equal(run.code, 1);
      assert.match(run.stderr, /in the way: photos\/bread\.png/);
      assert.deepEqual(await filesIn(folder), ['photos/bread.png']);
      assert.equal(originals(), 0);
    });

    test('one that is the picture already is taken as it is', async () => {
      fill();
      await mkdir(folder);
      await writeFile(inFolder('line.png'), THREE);
      assert.deepEqual((await done()).here, 1);
    });

    test('one the export wrote and somebody changed is left', async () => {
      fill();
      await done();
      await writeFile(inFolder('line.png'), 'my own work');
      assert.match((await exported()).stderr, /in the way: line\.png/);
      assert.equal(await readFile(inFolder('line.png'), 'utf8'), 'my own work');
    });

    test('a list that is not of an export is left', async () => {
      fill();
      await mkdir(folder);
      await writeFile(inFolder('_media.json'), '{"schema":"other"}');
      assert.match((await exported()).stderr, /is of the format "other"/);
      assert.deepEqual(await filesIn(folder), ['_media.json']);
    });

    test('a link in the folder is not followed out of it', async () => {
      fill();
      const outside = await sites.newFolder();
      await mkdir(outside);
      await mkdir(folder);
      await symlink(outside, inFolder('photos'));
      assert.match((await exported()).stderr, /not a folder of its own/);
      assert.deepEqual(await readdir(outside), []);
    });
  });

  test('names that are no files or one file are found before anything is written', async () => {
    fill();
    site.put('photos/Bread', [ONE]);
    assert.match((await exported()).stderr, /would be one file/);
    site.catalog.items.pop();
    site.put('../../out', [ONE]);
    assert.match((await exported()).stderr, /which is no name of an item/);
    assert.deepEqual(await filesIn(folder), []);
  });

  describe('a picture the server cannot give', () => {
    const cases = [
      ['gone', (key) => site.api.state.stored.delete(key), 'MEDIA_ORIGINAL_MISSING', 1],
      ['damaged', (key) => site.api.state.originals.set(key, ONE), undefined, 3],
    ];
    for (const [title, damage, code, tries] of cases) {
      test(`${title}: named, the others are exported, exit 1; the next run gets it`, async () => {
        fill();
        const key = `${sha256Of(THREE)}.png`;
        damage(key);
        const run = await exported('--json');
        assert.equal(run.code, 1);
        assert.match(run.stderr, /line, version 1: not exported/);
        assert.deepEqual(
          run.json.missing.map((each) => [each.name, each.code]),
          [['line', code]],
        );
        assert.equal(originals(), 1 + tries);
        const [version] = (await listOf(folder)).items[0].versions;
        assert.equal(version.file, null);
        assert.ok(version.problem);
        site.api.state.originals.clear();
        site.api.state.stored.set(key, THREE);
        assert.equal((await done()).fetched, 1);
        assert.deepEqual(await filesIn(folder), ['_media.json', 'line.png', 'photos/bread.png']);
      });
    }

    test('the file it would replace stays, and is still known as the export’s own', async () => {
      const item = site.put('line', [ONE]);
      await done();
      site.api.state.stored.set(`${sha256Of(THREE)}.png`, ONE);
      item.versions.push({ ...item.versions[0], n: 2, sha256: sha256Of(THREE), bytes: THREE.length });
      Object.assign(item, { current: 2, rev: 2 });
      assert.equal((await exported()).code, 1);
      assert.deepEqual(await readFile(inFolder('line.png')), ONE);
      site.api.state.stored.set(`${sha256Of(THREE)}.png`, THREE);
      await done();
      assert.deepEqual(await readFile(inFolder('line.png')), THREE);
    });
  });

  describe('a catalog that changes', () => {
    /** Runs `change` once, when the request comes for the `nth` time. */
    function changeAt(pattern, nth, change) {
      let seen = 0;
      site.api.state.intercept = (request) => {
        if (!pattern.test(request)) return;
        seen += 1;
        if (seen === nth) change();
      };
    }

    test('while it is read: the list is one state, with the change', async () => {
      fill();
      const line = site.catalog.items[1];
      changeAt(/media\.list$/, 2, () => Object.assign(line, { path: 'thin', aliases: ['line'], title: 'New', rev: 2 }));
      const report = await done();
      const [bread, thin] = (await listOf(folder)).items;
      assert.deepEqual([bread.name, thin.name, thin.title, report.changedSince], ['photos/bread', 'thin', 'New', 0]);
    });

    test('while pictures are fetched: the earlier state, whole, and it is said', async () => {
      fill();
      const [bread] = site.catalog.items;
      changeAt(/media\/items/, 1, () => {
        site.put('new', [picture(4)]);
        Object.assign(bread, { title: 'Later', rev: 2 });
      });
      const run = await exported();
      assert.equal(run.code, 0, run.stderr);
      assert.match(run.stdout, /The catalog changed during the export \(2 items\)/);
      assert.deepEqual(
        (await listOf(folder)).items.map(({ title }) => title),
        ['line', 'Bread'],
      );
    });

    test('all the time: it says so and writes nothing', async () => {
      fill();
      site.api.state.intercept = (request) => {
        if (/media\.list$/.test(request)) site.catalog.items[0].rev += 1;
      };
      assert.match((await exported()).stderr, /changes all the time/);
      assert.deepEqual(await filesIn(folder), []);
    });
  });

  test('stopped at any request, the next run goes on: no file is there in part, none is fetched twice', async () => {
    fill();
    await done('--all-versions');
    const steps = site.api.state.requests.length;
    assert.ok(steps >= 8);
    for (let step = 0; step < steps; step += 1) {
      folder = await sites.newFolder();
      const { signal } = await site.interrupt(['export', folder, '--all-versions'], holdAfter(site, step));
      assert.equal(signal, 'SIGINT');
      site.api.state.intercept = () => undefined;
      const there = (await filesIn(folder)).filter((file) => file.endsWith('.png'));
      for (const file of there) assert.equal((await readFile(inFolder(file))).length, ONE.length, file);
      site.api.state.requests.length = 0;
      await done('--all-versions');
      assert.equal(originals(), 3 - there.length, `after ${step} requests`);
      const files = ['_media.json', '_versions/photos/bread/v1.png', 'line.png', 'photos/bread.png'];
      assert.deepEqual(await filesIn(folder), files, `after ${step} requests`);
    }
  });

  test('without the right to read pictures it ends with the reason of the server', async () => {
    fill();
    const refused = { code: 'ROLE_FORBIDS', category: 'forbidden', retryable: false, message: 'You may not.' };
    site.catalog.intercept = () => refused;
    const run = await exported();
    assert.equal(run.code, 1);
    assert.match(run.stderr, /ROLE_FORBIDS: You may not/);
  });

  test('a lost connection ends it; what is there stays for the next run', async () => {
    fill();
    site.api.state.intercept = (request) => (/media\/items/.test(request) ? 'destroy' : undefined);
    const run = await exported('--json');
    assert.equal(run.code, 1);
    assert.match(run.stderr, /cannot be reached, or the connection broke/);
    assert.equal(run.json.fetched, 0);
    await rm(folder, { recursive: true });
  });

  test('many items: one request for each and its picture, and a few for the lists', async () => {
    const count = 450;
    for (let at = 0; at < count; at += 1) site.put(`many/p${at}`, [picture(`many ${at}`, 20)]);
    const report = await done();
    assert.equal(report.fetched, count);
    assert.equal(site.asked('GET /api/rpc/media.get'), count);
    assert.equal(originals(), count);
    assert.equal(site.asked('GET /api/rpc/media.list'), 9); // three pages, three times
  });
});
