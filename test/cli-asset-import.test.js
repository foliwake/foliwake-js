// `foliwake asset import` against fake servers: it only adds, it goes on with what its own record says it made and with
// nothing else, and a list from anywhere cannot make it read or print what it should not.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, readdir, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { sha256Of } from './helpers/fake-files-api.js';
import { contentOf, holdAfter, listOf, picture, twoSites } from './helpers/media-copy.js';

const [ONE, TWO, THREE, FOUR] = [picture(1), picture(2), picture(3), picture(4)];

describe('foliwake asset import', { timeout: 280_000 }, () => {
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
    await rm(records(), { recursive: true, force: true });
  });

  const records = () => path.join(to.env.FOLIWAKE_CONFIG_DIR, 'media-imports');
  const inFolder = (file) => path.join(folder, file);
  const imported = (...more) => to.run(['import', folder, ...more]);
  const changes = () => ['create', 'move'].reduce((sum, name) => sum + to.asked(`POST /api/rpc/media.${name}`), 0);
  const writes = () => to.asked('POST ') + to.asked('PUT ');

  async function exportAll() {
    const run = await from.run(['export', folder]);
    assert.equal(run.code, 0, run.stderr);
  }
  async function done(...more) {
    const run = await imported('--yes', '--json', ...more);
    assert.equal(run.code, 0, run.stderr);
    return run.json;
  }
  async function failed(...more) {
    const run = await imported('--yes', '--json', ...more);
    assert.equal(run.code, 1, run.stdout);
    return run;
  }

  /** What a catalog can have: words of every kind, a history, former names, one picture twice. */
  function fill() {
    const words = { title: 'Bread', alt: { en: 'A loaf', de: 'Ein Brot' }, tags: ['food', 'food', 'warm'] };
    from.put('photos/bread', [ONE, TWO], { ...words, aliases: ['bread', 'food/bread'] });
    from.put('line', [THREE], { alt: '' });
    from.put('line-copy', [THREE], { title: 'The same line', alt: 'A line' });
    from.put('signs/stop', [FOUR], { tags: ['signs'] });
  }

  /** The catalog as an import gives it: with the current versions only. */
  function expected() {
    const last = ([name, item]) => [name, { ...item, versions: item.versions.slice(-1) }];
    return Object.fromEntries(Object.entries(contentOf(from)).map(last));
  }

  /** Counts the calls of a procedure and runs `act` at the nth, before it is done. */
  function at(procedure, nth, act) {
    let seen = 0;
    to.catalog.intercept = (name, input) => (name === procedure && (seen += 1) === nth ? act(input) : undefined);
  }

  test('a round trip into an empty site: names, words, tags, pictures and former names', async () => {
    fill();
    await exportAll();
    const report = await done();
    assert.deepEqual(contentOf(to), expected());
    assert.ok(report.items.every(({ state, outcome }) => state === 'new' && outcome === 'done'));
    to.api.state.requests.length = 0;
    const again = await imported('--yes');
    assert.equal(again.code, 0);
    assert.match(again.stdout, /4 {2}there already with the same file\nNothing to import\./);
    assert.equal(writes(), 0);
  });

  describe('the plan', () => {
    test('tells the state of each item and sends nothing; what is there is left', async () => {
      fill();
      await exportAll();
      to.put('line', [THREE], { alt: 'Another text' });
      to.put('signs/stop', [ONE]);
      await rm(inFolder('line-copy.png'));
      const before = contentOf(to);
      const run = await imported('--dry-run', '--json');
      assert.equal(run.code, 1);
      await assert.rejects(readdir(records()), /ENOENT/); // a dry run leaves nothing on this computer either
      const [line, copy, bread, stop] = run.json.items;
      assert.deepEqual([line.state, line.notes], ['there', ['other alt text in the site']]);
      assert.deepEqual([copy.state, copy.why], ['refused', 'line-copy.png is not in the folder']);
      assert.deepEqual([bread.state, stop.state], ['new', 'different']);
      assert.equal(writes(), 0);
      assert.match((await failed()).stderr, /Nothing can be imported: the files of 1 of 4 items are in the way/);
      assert.deepEqual(contentOf(to), before);
      const list = await listOf(folder);
      list.items = list.items.filter(({ name }) => name !== 'line-copy');
      await writeFile(inFolder('_media.json'), JSON.stringify(list));
      await failed(); // another picture is under the name of one of them
      const { 'photos/bread': made, ...others } = contentOf(to);
      assert.ok(made, 'without that item the others are imported');
      assert.deepEqual(others, before);
    });

    test('names the former names that come along, and brings no more than fifty for one picture', async () => {
      from.put('few', [ONE], { aliases: ['b', 'a'] });
      from.put('many', [TWO], { aliases: Array.from({ length: 60 }, (_, n) => `old/${n + 10}`) });
      await exportAll();
      const { stdout } = await imported('--dry-run');
      assert.match(stdout, /few: new\n {4}also found as [ab], [ab]\n/);
      assert.match(stdout, /many: new\n {4}also found as (old\/\d+, ){4}old\/\d+ and 45 more \(all with --json\)\n/);
      assert.match(stdout, /10 of its former names are left out: an import brings 50/);
      const { items } = await done();
      assert.deepEqual([items[0].formerNames.sort(), items[1].formerNames.length], [['a', 'b'], 50]);
      assert.equal(to.catalog.find('many').aliases.length, 50);
    });

    test('what the server would refuse is refused before anything is sent', async () => {
      fill();
      await exportAll();
      to.catalog.refuses = (name) => (name === 'line' ? { code: 'TOO_LARGE', message: 'Too large.' } : undefined);
      const { items } = (await failed()).json;
      assert.deepEqual([items[0].state, items[0].why], ['refused', 'TOO_LARGE: Too large.']);
      assert.deepEqual(Object.keys(contentOf(to)).sort(), ['line-copy', 'photos/bread', 'signs/stop']);
    });

    test('a name of a picture in the trash is refused and stays there; its file is no copy of it', async () => {
      from.put('signs/arm', [ONE]);
      from.put('signs/other', [TWO], { aliases: ['signs/gone'] });
      await exportAll();
      to.put('signs/arm', [ONE]);
      to.put('signs/gone', [TWO]);
      for (const { path } of to.catalog.items) to.catalog.find(path).state = 'trashed';
      const { items } = (await failed()).json;
      assert.deepEqual([items[0].state, items[1].state], ['refused', 'new']);
      assert.match(items[0].why, /belongs to signs\/arm, which is in the trash of the site: `foliwake asset restore/);
      assert.match(items[1].notes[0], /^its former name signs\/gone finds another item/);
      assert.equal(to.catalog.find('signs/arm').state, 'trashed');
    });

    test('without a terminal and without --yes nothing is asked of the server', async () => {
      const run = await imported();
      assert.equal(run.code, 2);
      assert.match(run.stderr, /pass --yes .* or --dry-run/);
      assert.equal(to.api.state.requests.length, 0);
    });

    test('a former name of another item is left out; the same picture under a former name is left alone', async () => {
      from.put('new', [ONE], { aliases: ['older', 'taken'] });
      from.put('second', [THREE], { aliases: ['first'] });
      await exportAll();
      to.put('taken', [TWO]);
      to.put('first', [THREE]);
      const { items } = (await failed()).json;
      assert.match(items[0].notes[0], /^its former name taken finds another item/);
      assert.deepEqual(contentOf(to).new.formerNames, ['older']);
      assert.deepEqual(
        [items[1].state, items[1].why],
        ['refused', 'the site has this file as first; it is left alone'],
      );
      assert.deepEqual([to.catalog.items.length, to.catalog.find('first').rev], [3, 1]);
    });
  });

  describe('an item of somebody else', () => {
    test('that looks like a half-finished import is not touched', async () => {
      from.put('photos/bread', [ONE], { title: 'Bread', aliases: ['bread'] });
      await exportAll();
      to.put('bread', [ONE], { title: 'Bread' }).created.at = new Date().toISOString();
      const { items } = (await failed()).json;
      assert.deepEqual([items[0].state, writes()], ['refused', 0]);
      assert.equal(to.catalog.find('bread').path, 'bread');
    });

    test('made at the same moment: the answer "unchanged" does not make it ours', async () => {
      from.put('photos/bread', [ONE], { aliases: ['bread'] });
      await exportAll();
      at('media.create', 1, () => void to.put('bread', [ONE]));
      const run = await failed();
      assert.match(run.stderr, /the site has this file as bread since, by somebody else or by an earlier run/);
      assert.deepEqual([run.json.items[0].outcome, run.json.items[0].changes], ['failed', 0]);
      assert.deepEqual([to.catalog.items.length, to.catalog.items[0].path, to.catalog.items[0].rev], [1, 'bread', 1]);
      assert.equal((await failed()).json.items[0].state, 'refused');
      assert.equal(to.asked('POST /api/rpc/media.move'), 0);
    });
  });

  describe('a run that does not end well', () => {
    test('stopped at any request, the next run does what is left, and nothing twice', async () => {
      from.put('photos/bread', [ONE], { alt: 'A loaf', aliases: ['bread', 'food/bread'] });
      await exportAll();
      await done();
      const steps = to.api.state.requests.length;
      assert.ok(steps >= 6);
      for (let step = 0; step < steps; step += 1) {
        to.reset();
        await rm(records(), { recursive: true, force: true });
        const { signal } = await to.interrupt(['import', folder, '--yes'], holdAfter(to, step));
        assert.equal(signal, 'SIGINT');
        to.api.state.intercept = () => undefined;
        await done();
        assert.deepEqual(contentOf(to), expected(), `after ${step} requests`);
        assert.deepEqual([to.catalog.items.length, to.catalog.items[0].rev], [1, 4], `after ${step} requests`);
      }
    });

    /** An import that made the item under its former name and could not go on. */
    async function halfDone() {
      from.put('photos/bread', [ONE], { aliases: ['bread'] });
      await exportAll();
      const busy = { code: 'MEDIA_PLAYED', category: 'conflict', retryable: false, message: 'No.' };
      at('media.move', 1, () => busy);
      const run = await failed();
      assert.deepEqual([run.json.items[0].outcome, run.json.items[0].changes], ['failed', 1]);
      assert.match(run.stderr, /photos\/bread: 1 change\(s\) saved, not finished/);
      to.catalog.intercept = () => undefined;
    }

    test('an item of the record is finished', async () => {
      await halfDone();
      assert.equal((await imported('--dry-run', '--json')).json.items[0].state, 'unfinished');
      assert.equal((await done()).items[0].state, 'unfinished');
      assert.deepEqual(contentOf(to), expected());
    });

    test('without the record, or from an edited list, it belongs to somebody else', async () => {
      await halfDone();
      const list = await listOf(folder);
      await writeFile(inFolder('_media.json'), JSON.stringify(list));
      assert.equal((await failed()).json.items[0].state, 'refused');
      assert.equal(to.asked('POST /api/rpc/media.move'), 1);
    });

    test('an item of the record that somebody changed is left as it is', async () => {
      await halfDone();
      Object.assign(to.catalog.find('bread'), { title: 'Theirs', rev: 2 });
      const { items } = (await failed()).json;
      assert.match(items[0].why, /somebody changed it since/);
      assert.deepEqual([to.catalog.find('bread').path, to.catalog.find('bread').rev], ['bread', 2]);
    });

    /** Loses every request for a procedure before the server hears it, and answers the inputs it lost. */
    function loseAll(procedure) {
      const inputs = [];
      to.api.state.intercept = (request, body) => {
        if (!request.endsWith(procedure)) return undefined;
        inputs.push(JSON.parse(body));
        return 'destroy';
      };
      return inputs;
    }

    for (const procedure of ['media.create', 'media.move']) {
      test(`a ${procedure} nobody knows of may be saved late: the next run sends the same request`, async () => {
        from.put('photos/bread', [ONE], { alt: 'A loaf', aliases: ['bread', 'food/bread'] });
        await exportAll();
        to.api.state.stored.set(`${sha256Of(ONE)}.png`, ONE);
        const lost = loseAll(procedure);
        const run = await failed();
        assert.equal(run.json.items[0].error.outcome, 'unknown');
        assert.equal(new Set(lost.map(({ request }) => request)).size, 1);
        to.api.state.intercept = () => undefined;
        at('media.resolve', 1, () => void to.catalog.call(procedure, lost[0])); // it is saved while the next run looks
        assert.equal((await done()).items[0].state, 'unfinished');
        assert.deepEqual(contentOf(to), expected());
        assert.deepEqual([to.catalog.items.length, to.catalog.items[0].rev], [1, 4]);
      });
    }

    test('a resumed import whose request is refused now still does not know the outcome of the first try', async () => {
      from.put('photos/bread', [ONE]);
      await exportAll();
      to.api.state.stored.set(`${sha256Of(ONE)}.png`, ONE);
      const [{ request }] = await (async () => {
        const lost = loseAll('media.create');
        await failed();
        return lost;
      })();
      const tooLarge = { code: 'CONTENT_DATA_TOO_LARGE', category: 'refused', retryable: false, message: 'Too large.' };
      to.catalog.intercept = (name) => (name === 'media.create' ? tooLarge : undefined);
      to.api.state.intercept = () => undefined;
      const { json } = await failed();
      const { error } = json.items[0];
      assert.deepEqual([error.code, error.outcome, error.request], [tooLarge.code, 'unknown', request]);
      to.catalog.intercept = () => undefined;
      assert.equal((await done()).items[0].outcome, 'done', 'and it is gone on with');
      assert.equal(to.catalog.items.length, 1);
    });

    const saved = { code: 'MEDIA_ANSWER_UNAVAILABLE', category: 'unavailable', retryable: false, message: 'Saved.' };
    for (const lost of ['lost', saved]) {
      const how = lost === saved ? 'cannot be made' : 'is lost';
      test(`the answer of every change ${how}: the site is asked, and the work goes on`, async () => {
        from.put('photos/bread', [ONE], { aliases: ['bread'] });
        await exportAll();
        to.api.state.stored.set(`${sha256Of(ONE)}.png`, ONE);
        to.catalog.intercept = (name) => (/create$|move$/.test(name) ? lost : undefined);
        assert.equal((await done()).items[0].changes, 2);
        assert.deepEqual(contentOf(to), expected());
      });
    }

    test('changed by somebody while the answer was lost: saved, and left as they made it', async () => {
      from.put('photos/bread', [ONE], { aliases: ['bread'] });
      await exportAll();
      to.api.state.stored.set(`${sha256Of(ONE)}.png`, ONE);
      to.catalog.intercept = (name) => {
        if (name === 'media.request') Object.assign(to.catalog.find('bread'), { title: 'Theirs', rev: 2 });
        return name === 'media.create' ? saved : undefined;
      };
      const run = await failed();
      assert.match(run.stderr, /it is saved as bread, and somebody changed it since/);
      assert.equal(run.json.items[0].changes, 1);
      assert.equal(to.catalog.find('bread').path, 'bread');
    });

    test('a saved change is told as saved, also when the site cannot be asked about it', async () => {
      from.put('line', [ONE]);
      await exportAll();
      to.api.state.stored.set(`${sha256Of(ONE)}.png`, ONE);
      const down = { code: 'STORE_UNAVAILABLE', category: 'unavailable', retryable: false, message: 'Down.' };
      to.catalog.intercept = (name) => ({ 'media.create': saved, 'media.request': down })[name];
      const run = await failed();
      const [line] = run.json.items;
      assert.deepEqual([line.outcome, line.changes, line.error.outcome], ['failed', 1, 'saved']);
      assert.match(run.stderr, /line: the last change is saved, and no answer said what it left \(request rq_/);
      assert.match(run.stderr, /Import not confirmed complete: line\./);
      assert.doesNotMatch(run.stderr, /Not imported/);
    });

    test('one item that fails does not stop the others; a lost right does', async () => {
      for (let n = 0; n < 9; n += 1) from.put(`p${n}`, [picture(`p${n}`)]);
      await exportAll();
      const count = ({ json }, outcome) => json.items.filter((item) => item.outcome === outcome).length;
      const no = (code, category) => ({ code, category, retryable: false, message: 'No.' });
      at('media.create', 1, () => no('CATALOG_NAME_TAKEN', 'conflict'));
      const run = await failed();
      assert.deepEqual([count(run, 'done'), count(run, 'failed')], [8, 1]);
      assert.match(run.stderr, /Not imported: p\d\./);
      to.reset();
      to.catalog.intercept = (name) => (name === 'media.create' ? no('ROLE_FORBIDS', 'forbidden') : undefined);
      const ended = await failed();
      assert.deepEqual([count(ended, 'failed'), count(ended, 'not-tried')], [3, 6]);
      assert.equal(ended.json.error.code, 'ROLE_FORBIDS');
    });
  });

  describe('a list from anywhere', () => {
    async function edited(edit) {
      from.put('line', [ONE]);
      from.put('two', [TWO]);
      await exportAll();
      const list = await listOf(folder);
      edit(list, list.items[0]);
      await writeFile(inFolder('_media.json'), JSON.stringify(list));
    }

    const edits = [
      ['a file outside the folder', (_, item) => (item.file = '../secret.png'), /item 1 has no usable "file"/],
      ['an extension in a list', (_, item) => (item.ext = ['png']), /item 1 has no usable "ext"/],
      ['a size as a text', (_, item) => (item.bytes = '500'), /item 1 has no usable "bytes"/],
      ['a field nobody knows', (_, item) => (item.more = 1), /item 1 has no usable "more"/],
      ['a name twice', ({ items }) => items[1].formerNames.push('line'), /the name line is given twice/],
      ['a server that steers the terminal', (list) => (list.server = 'https://a\x1b[2J'), /has no usable "server"/],
      ['another format', (list) => (list.schema = 'foliwake-media-export/3'), /is not of the format/],
    ];
    for (const [title, edit, reason] of edits) {
      test(`${title} is refused before the server is asked`, async () => {
        await edited(edit);
        const run = await imported('--yes');
        assert.equal(run.code, 1);
        assert.match(run.stderr, reason);
        assert.equal(to.api.state.requests.length, 0);
      });
    }

    test('a size that is not that of the file is found before the plan', async () => {
      await edited((_, item) => (item.bytes = 1));
      const { items } = (await failed()).json;
      assert.deepEqual([items[0].state, items[0].why], ['refused', 'line.png is not the file of the list']);
      assert.deepEqual(Object.keys(contentOf(to)), [], 'nothing is imported beside it');
    });

    test('links, pipes and a list without an end are not read', async () => {
      await edited(() => undefined);
      const other = await sites.newFolder();
      await cp(folder, other, { recursive: true });
      await rm(inFolder('line.png'));
      await symlink(path.join(other, 'line.png'), inFolder('line.png'));
      assert.equal((await failed()).json.items[0].why, 'line.png is no regular file.');
      to.api.state.requests.length = 0;
      await rename(inFolder('_media.json'), inFolder('list'));
      const refusedAs = async (reason) => assert.match((await imported('--yes')).stderr, reason);
      await refusedAs(/is no finished export/);
      await symlink(inFolder('list'), inFolder('_media.json'));
      await refusedAs(/_media\.json is no regular file/);
      await rm(inFolder('_media.json'));
      execFileSync('mkfifo', [inFolder('_media.json')]);
      await refusedAs(/_media\.json is no regular file/);
      await rm(inFolder('_media.json'));
      await writeFile(inFolder('_media.json'), '');
      await truncate(inFolder('_media.json'), 33 * 1024 * 1024);
      await refusedAs(/at most 33554432 are read/);
      assert.equal(to.api.state.requests.length, 0);
    });
  });

  test('one import of a folder into a site at a time', async () => {
    from.put('line', [ONE]);
    await exportAll();
    let second;
    to.api.state.intercept = async (request) => {
      if (/media\.create$/.test(request)) second ??= imported('--yes');
      await second;
    };
    await done();
    assert.match((await second).stderr, /Another import of this folder into this site is running/);
  });

  test('many items: names by the hundred, plans by twenty, and what each picture needs', async () => {
    const count = 450;
    for (let n = 0; n < count; n += 1) from.put(`many/p${n}`, [picture(`many ${n}`, 20)]);
    await exportAll();
    await done();
    assert.ok(to.asked('GET /api/rpc/media.resolve') <= 5);
    assert.equal(to.asked('GET /api/rpc/media.createPlan'), Math.ceil(count / 20));
    assert.equal(to.asked('PUT '), count);
    assert.equal(changes(), 2 * count); // the server is asked first, and has no picture yet
    assert.deepEqual(contentOf(to), expected());
    to.api.state.requests.length = 0;
    await done();
    assert.ok(to.api.state.requests.length <= 5);
  });
});
