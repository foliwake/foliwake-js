// `foliwake asset export` against a fake server: a whole copy in a new folder or none, one state of the catalog, and
// nothing that was there before is written to.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, before, beforeEach, describe, test } from 'node:test';

import { DatabaseSync } from 'node:sqlite';

import { StalledDownload, UnfinishedExport } from '../packages/cli/dist/media/export-folder.js';
import { fileFor } from '../packages/cli/dist/media/export-list.js';
import { SITE, sha256Of } from './helpers/fake-files-api.js';
import { filesIn, holdAfter, listOf, picture, twoSites } from './helpers/media-copy.js';

const [ONE, TWO, THREE] = [picture(1), picture(2), picture(3)];
const ignore = () => undefined;

/** Leaves the table as a process does that is killed when a part of its change is in the file. */
function killWhileWriting(table) {
  const code = `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA cache_size = 1; BEGIN EXCLUSIVE');
    const put = db.prepare('INSERT INTO entry VALUES (?, ?)');
    for (let i = 0; i < 2000; i += 1) put.run('half:' + i, 'x'.repeat(500));
    process.kill(process.pid, 'SIGKILL');`;
  const { signal } = spawnSync(process.execPath, ['--input-type=module', '-e', code, table]);
  assert.equal(signal, 'SIGKILL');
}

test('a name Windows keeps for itself is no file name', () => {
  assert.equal(fileFor('photos/bread', 'png'), 'photos/bread.png');
  assert.equal(fileFor('aux/con', 'png'), '_aux/_con.png');
  assert.equal(fileFor('com1/console', 'png'), '_com1/console.png');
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

  const unfinished = () => `${folder}.unfinished`;
  const originals = () => site.asked('GET /api/sites/docs/media/items/');
  const exported = (...more) => site.run(['export', folder, ...more]);
  const isThere = (place) =>
    readdir(place).then(
      () => true,
      () => false,
    );
  async function done(...more) {
    const run = await exported('--json', ...more);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(await isThere(unfinished()), false);
    return run.json;
  }
  async function refused(reason, ...more) {
    const run = await exported('--json', ...more);
    assert.equal(run.code, 1);
    assert.match(run.stderr, reason);
    assert.equal(run.json.finished, false);
    return run;
  }

  function fill() {
    const words = { title: 'Bread', alt: { en: 'A loaf' }, tags: ['food', 'food'], aliases: ['bread'] };
    site.put('photos/bread', [ONE, TWO], words);
    site.put('line', [THREE], { alt: '' });
  }
  const WHOLE = ['_media.json', 'line.png', 'photos/bread.png'];

  test('the current pictures, and a list that says all of them', async () => {
    fill();
    const report = await done();
    assert.deepEqual(await filesIn(folder), WHOLE);
    assert.deepEqual(await readFile(path.join(folder, 'photos/bread.png')), TWO);
    assert.deepEqual([report.finished, report.pictures, report.fetched, report.missing], [true, 2, 2, []]);
    const { items, takenAt, ...list } = await listOf(folder);
    assert.equal(takenAt, report.takenAt);
    assert.deepEqual(list, { schema: 'foliwake-media-export/2', server: site.api.origin, site: SITE });
    assert.deepEqual([items[0].name, items[0].alt], ['line', '']);
    const { id, ...bread } = items[1];
    assert.match(id, /^as_/);
    const words = { title: 'Bread', alt: { en: 'A loaf' }, tags: ['food', 'food'], formerNames: ['bread'] };
    const file = 'photos/bread.png';
    const facts = { version: 2, sha256: sha256Of(TWO), bytes: TWO.length, ext: 'png', original: null, file };
    assert.deepEqual(bread, { name: 'photos/bread', kind: 'image', ...words, ...facts });
  });

  describe('what is there already', () => {
    test('a folder of that name, a finished export too, is not touched and nothing is asked', async () => {
      fill();
      await done();
      const before = await readFile(path.join(folder, '_media.json'));
      site.catalog.items[0].rev += 1;
      const run = await exported();
      assert.equal(run.code, 1);
      assert.match(run.stderr, /exists\. An export is a new folder/);
      assert.deepEqual(await readFile(path.join(folder, '_media.json')), before);
      assert.equal(originals(), 2);
    });

    test('a folder that appears while the export runs is not replaced', async () => {
      fill();
      site.api.state.intercept = async (request) => {
        if (/media\/items/.test(request)) await mkdir(folder, { recursive: true });
      };
      await refused(/exists\. An export is a new folder/);
      assert.deepEqual(await filesIn(folder), []);
    });

    test('an unfinished folder that somebody else made is refused as it is', async () => {
      fill();
      await mkdir(unfinished());
      await writeFile(path.join(unfinished(), 'line.png'), 'my own');
      await refused(/nothing in it says that this command made it/);
      assert.deepEqual(await filesIn(unfinished()), ['line.png']);
      await rm(unfinished(), { recursive: true });
      const outside = await sites.newFolder();
      await mkdir(outside);
      await symlink(outside, unfinished());
      await refused(/nothing in it says that this command made it/);
      assert.deepEqual(await readdir(outside), []);
    });

    test('an unfinished folder without a mark of this command is refused: empty, or with a file of that name', async () => {
      fill();
      await mkdir(unfinished());
      await refused(/nothing in it says that this command made it/);
      assert.deepEqual(await readdir(unfinished()), []);
      const mark = path.join(unfinished(), '_unfinished.sqlite');
      await writeFile(mark, '');
      await refused(/nothing in it says that this command made it/);
      assert.equal((await readFile(mark)).length, 0);
      const other = new DatabaseSync(mark);
      other.exec('CREATE TABLE entry (key TEXT PRIMARY KEY, value TEXT)');
      other.close();
      await refused(/nothing in it says that this command made it/);
      assert.deepEqual(await readdir(unfinished()), ['_unfinished.sqlite']);
    });

    test('a file of somebody in the unfinished folder is not removed, and the export does not end with it', async () => {
      fill();
      site.api.state.intercept = async (request) => {
        if (/media\/items/.test(request)) await writeFile(path.join(unfinished(), 'notes.txt'), 'mine');
      };
      await refused(/notes\.txt in .* is not as this command wrote it/);
      assert.equal(await readFile(path.join(unfinished(), 'notes.txt'), 'utf8'), 'mine');
    });
  });

  test('stopped at any request, the next run goes on, and there is no folder before it is whole', async () => {
    fill();
    await done();
    const steps = site.api.state.requests.length;
    assert.ok(steps >= 6);
    for (let step = 0; step < steps; step += 1) {
      folder = await sites.newFolder();
      const { signal } = await site.interrupt(['export', folder], holdAfter(site, step));
      assert.equal(signal, 'SIGINT');
      assert.equal(await isThere(folder), false);
      site.api.state.intercept = ignore;
      const there = (await filesIn(unfinished()).catch(() => [])).filter((file) => /^(line|photos)/.test(file));
      site.api.state.requests.length = 0;
      await done();
      assert.equal(originals(), 2 - there.length, `after ${step} requests`);
      assert.deepEqual(await filesIn(folder), WHOLE, `after ${step} requests`);
    }
  });

  describe('an unfinished folder', () => {
    /** An export that stopped at its last request. */
    async function stopped() {
      fill();
      const lists = () => site.asked('GET /api/rpc/media.list');
      let reach;
      const reached = new Promise((resolve) => (reach = resolve));
      site.api.state.intercept = (request) => {
        if (!/media\.list$/.test(request) || lists() < 2) return undefined;
        reach();
        return 'hold';
      };
      await site.interrupt(['export', folder], reached);
      site.api.state.intercept = ignore;
    }

    test('a file that somebody changed in it is not replaced', async () => {
      await stopped();
      const line = path.join(unfinished(), 'line.png');
      await writeFile(line, picture(9));
      await refused(/line\.png in .* is not as this command wrote it/);
      assert.deepEqual(await readFile(line), picture(9));
      await rm(line);
      assert.equal((await done()).fetched, 1);
    });

    test('a picture somebody changed at the last moment is found: all is read again before the end', async () => {
      fill();
      site.api.state.intercept = async (request) => {
        if (/media\.list$/.test(request) && site.asked('GET /api/rpc/media.list') === 2) {
          await writeFile(path.join(unfinished(), 'line.png'), picture(9));
        }
      };
      await refused(/line\.png in .* is not the file of the catalog/);
      assert.equal(await isThere(folder), false);
    });

    test('what the catalog names otherwise now does not stay in the export', async () => {
      await stopped();
      Object.assign(site.catalog.find('line'), { path: 'lines/thin', aliases: ['line'], rev: 2 });
      await done();
      assert.deepEqual(await filesIn(folder), ['_media.json', 'lines/thin.png', 'photos/bread.png']);
    });

    test('goes on after a kill in the middle of a write to its table', async () => {
      await stopped();
      const table = path.join(unfinished(), '_unfinished.sqlite');
      killWhileWriting(table);
      assert.ok((await stat(`${table}-journal`)).size > 0);
      assert.equal((await done()).fetched, 0);
      assert.deepEqual(await filesIn(folder), WHOLE);
    });

    test('of another site is refused', async () => {
      await stopped();
      sites.to.put('other', [ONE]);
      const run = await sites.to.run(['export', folder]);
      assert.equal(run.code, 1);
      assert.match(run.stderr, /is the unfinished export of another site or server/);
    });

    test('belongs to one process at a time', async () => {
      fill();
      let second;
      site.api.state.intercept = async (request) => {
        if (/media\/items/.test(request)) second ??= exported();
        await second;
      };
      await done();
      const run = await second;
      assert.equal(run.code, 1);
      assert.match(run.stderr, /Another export is working in/);
    });
  });

  describe('a picture the server cannot give', () => {
    const cases = [
      ['gone', (key) => site.api.state.stored.delete(key), 1],
      ['damaged', (key) => site.api.state.originals.set(key, ONE), 3],
    ];
    for (const [title, damage, tries] of cases) {
      test(`${title}: not finished, exit 1; the next run gets it`, async () => {
        fill();
        const key = `${sha256Of(THREE)}.png`;
        damage(key);
        const run = await refused(/line: the server does not have this file[^]*Not finished: 1 file of 2 missing/);
        assert.deepEqual(run.json.missing, ['line']);
        assert.equal(originals(), 1 + tries);
        assert.equal(await isThere(folder), false);
        site.api.state.originals.clear();
        site.api.state.stored.set(key, THREE);
        assert.equal((await done()).fetched, 1);
      });
    }

    test('--accept-missing finishes without it, and the list says so', async () => {
      fill();
      site.api.state.stored.delete(`${sha256Of(THREE)}.png`);
      const report = await done('--accept-missing');
      assert.deepEqual([report.finished, report.missing], [true, ['line']]);
      assert.deepEqual(await filesIn(folder), ['_media.json', 'photos/bread.png']);
      assert.deepEqual((await listOf(folder)).items[0].file, null);
    });
  });

  describe('a catalog that changes', () => {
    /** Runs `change` once, when the request comes for the `nth` time. */
    function changeAt(pattern, nth, change) {
      let seen = 0;
      site.api.state.intercept = (request) => {
        if (pattern.test(request) && (seen += 1) === nth) change();
      };
    }

    test('while pictures are fetched: the export has the change', async () => {
      fill();
      changeAt(/media\/items/, 1, () => {
        site.put('new', [picture(4)]);
        Object.assign(site.catalog.find('line'), { title: 'Later', rev: 2 });
      });
      await done();
      const { items } = await listOf(folder);
      assert.deepEqual(
        items.map(({ name, title }) => [name, title]),
        [
          ['line', 'Later'],
          ['new', 'new'],
          ['photos/bread', 'Bread'],
        ],
      );
      assert.deepEqual(await filesIn(folder), ['_media.json', 'line.png', 'new.png', 'photos/bread.png']);
    });

    test('a picture that goes from one to another and back: the file is the one of the list', async () => {
      const item = site.put('line', [ONE, TWO]);
      item.current = 1;
      const currents = [undefined, 2, 1]; // at each list
      site.api.state.intercept = (request) => {
        const current = /media\.list$/.test(request) ? currents.shift() : undefined;
        if (current !== undefined) Object.assign(item, { current, rev: item.rev + 1 });
      };
      await done();
      const [line] = (await listOf(folder)).items;
      const bytes = await readFile(path.join(folder, 'line.png'));
      assert.deepEqual([line.version, sha256Of(bytes)], [1, line.sha256]);
    });

    test('an item that every list misses, since it is renamed to a place passed already, is not lost', async () => {
      site.catalog.pageMax = 1;
      for (const [at, name] of ['b', 'c', 'z'].entries()) site.put(name, [picture(at)]);
      const item = site.catalog.find('z');
      const paths = [undefined, 'a', 'z', 'a']; // at each request for a page: two lists of two pages miss it
      site.api.state.intercept = (request) => {
        const to = /media\.list$/.test(request) ? paths.shift() : undefined;
        if (to !== undefined) Object.assign(item, { path: to, rev: item.rev + 1 });
      };
      await done();
      assert.deepEqual(
        (await listOf(folder)).items.map(({ name }) => name),
        ['a', 'b', 'c'],
      );
    });

    test('all the time: it says so, and nothing is finished', async () => {
      fill();
      site.api.state.intercept = (request) => {
        if (/media\.list$/.test(request)) site.catalog.items[0].rev += 1;
      };
      await refused(/The catalog keeps changing/);
      assert.equal(await isThere(folder), false);
    });
  });

  for (const [when, trashAt] of [
    ['after it was read', /items\/|originals|versions/],
    ['between the list and its reading', /media\.get/],
  ]) {
    test(`a picture put in the trash ${when} is left out, and the export is finished`, async () => {
      site.put('a', [ONE]);
      const gone = site.put('b', [TWO]);
      site.api.state.intercept = (request) => {
        if (!trashAt.test(request) || gone.state === 'trashed') return;
        Object.assign(gone, { state: 'trashed', trashed: { at: '2026-01-06T09:00:00Z', by: 'x' }, rev: gone.rev + 1 });
      };
      const { json } = await exported('--json');
      assert.equal(gone.state, 'trashed', 'it happened while the export ran');
      assert.deepEqual([json.finished, json.pictures], [true, 1]);
      assert.deepEqual(await filesIn(folder), ['_media.json', 'a.png']);
    });
  }

  test('a list whose pages count differently proves nothing: an item came and went meanwhile', async () => {
    site.catalog.pageMax = 1;
    const kept = site.put('a', [ONE]);
    site.put('b', [TWO]);
    const passing = () => site.put('z', [THREE]);
    const [LISTS, PAGES] = [[], 2];
    // The second list: its first page is asked with z there and `a` as it was read, its second one with z gone and `a`
    // changed again.
    site.api.state.intercept = (request) => {
      if (!/media\.list$/.test(request)) return;
      LISTS.push(request);
      if (LISTS.length === PAGES + 1) passing();
      if (LISTS.length !== PAGES + 2) return;
      Object.assign(site.catalog.find('z'), { state: 'trashed' });
      Object.assign(kept, { title: 'Later', rev: kept.rev + 1 });
    };
    await done();
    const [first] = (await listOf(folder)).items;
    assert.equal(first.title, 'Later', 'the catalog is read until it stands still');
  });

  test('a name that is no name of an item is refused before a picture is asked for', async () => {
    for (const name of ['../../out', 'photos/Bread', '_media', 'a//b']) {
      sites.reset();
      folder = await sites.newFolder();
      site.put(name, [ONE]);
      await refused(/an item of the media catalog that has no usable "path"/);
      assert.equal(originals(), 0);
    }
  });

  test('a download that stops halfway is given up', async () => {
    const copy = await UnfinishedExport.open(folder, { server: 'https://a.example', site: 'a' });
    const file = { file: 'line.png', sha256: sha256Of(ONE), bytes: ONE.length };
    const half = new Readable({ read: ignore });
    half.push(ONE.subarray(0, 100));
    await assert.rejects(copy.put(file, half, 50, ignore), StalledDownload);
    assert.equal(await copy.has(file), false);
    await copy.put(file, Readable.from([ONE]), 50, ignore);
    assert.equal(await copy.has(file), true);
    copy.close();
  });

  test('a list that an import would not read does not finish an export', async () => {
    const scope = { server: 'https://a.example', site: 'a' };
    const copy = await UnfinishedExport.open(folder, scope);
    const file = { version: 1, sha256: sha256Of(ONE), bytes: ONE.length, ext: 'png', file: null };
    const item = {
      name: 'line',
      id: 'as_1',
      title: 'x'.repeat(33 << 20),
      alt: null,
      tags: [],
      formerNames: [],
      ...file,
    };
    const list = { schema: 'foliwake-media-export/2', ...scope, takenAt: new Date().toISOString(), items: [item] };
    await assert.rejects(copy.finish(list), /an import reads at most 33554432/);
    copy.close();
    assert.equal(await isThere(folder), false);
  });

  test('without the right to read pictures it ends with the reason of the server', async () => {
    fill();
    const message = 'You may not \x1b[2J\x9b2Jread.';
    site.catalog.intercept = () => ({ code: 'ROLE_FORBIDS', category: 'forbidden', retryable: false, message });
    const run = await refused(/ROLE_FORBIDS: You may not/);
    assert.doesNotMatch(run.stderr, /[\x1b\x9b]/);
  });

  test('many items: one request for each and its picture, and a few for the lists', async () => {
    const count = 450;
    for (let at = 0; at < count; at += 1) site.put(`many/p${at}`, [picture(`many ${at}`, 20)]);
    assert.equal((await done()).fetched, count);
    assert.equal(site.asked('GET /api/rpc/media.get'), count);
    assert.equal(originals(), count);
    assert.equal(site.asked('GET /api/rpc/media.list'), 6); // three pages, twice
  });
});
