// `foliwake asset import` against fake servers: a round trip gives an empty site the same catalog, the plan tells each
// item's state and sends nothing before it, what is there is not changed without a flag, and a run that was stopped or
// lost an answer is finished by the next one.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { sha256Of } from './helpers/fake-files-api.js';
import { contentOf, holdAfter, listOf, picture, twoSites } from './helpers/media-copy.js';

const [ONE, TWO, THREE, FOUR] = [picture(1), picture(2), picture(3), picture(4)];
const CHANGES = ['create', 'addVersion', 'move', 'edit'];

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
  });

  const inFolder = (file) => path.join(folder, file);
  const imported = (...more) => to.run(['import', folder, ...more]);
  const changes = () => CHANGES.reduce((sum, name) => sum + to.asked(`POST /api/rpc/media.${name}`), 0);
  const writes = () => changes() + to.asked('PUT ');

  async function exportAll(...more) {
    const run = await from.run(['export', folder, ...more]);
    assert.equal(run.code, 0, run.stderr);
  }

  async function done(...more) {
    const run = await imported('--yes', '--json', ...more);
    assert.equal(run.code, 0, run.stderr);
    return run.json;
  }

  const statesOf = ({ items }) => Object.fromEntries(items.map(({ name, state }) => [name, state]));

  async function planned(...more) {
    const run = await imported('--dry-run', '--json', ...more);
    assert.equal(writes(), 0);
    return run;
  }

  /** What a catalog can have: words of every kind, a history that goes back, former names, one picture twice. */
  function fill() {
    from.put('photos/bread', [ONE, TWO, ONE], {
      title: 'Bread',
      alt: { en: 'A loaf', de: 'Ein Brot' },
      tags: ['food', 'food', 'warm'],
      aliases: ['bread', 'food/bread'],
    });
    from.put('line', [THREE], { alt: '' });
    from.put('line-copy', [THREE], { title: 'The same line', alt: 'A line' });
    from.put('signs/stop', [FOUR], { tags: ['signs'] });
  }

  /** The catalog as an import of current versions gives it. */
  function currentOnly(content) {
    const last = ([name, item]) => [name, { ...item, versions: item.versions.slice(-1) }];
    return Object.fromEntries(Object.entries(content).map(last));
  }

  describe('a round trip into an empty site', () => {
    test('current versions: the same names, words, tags, pictures and former names', async () => {
      fill();
      await exportAll();
      const report = await done();
      assert.deepEqual(contentOf(to), currentOnly(contentOf(from)));
      assert.ok(report.items.every(({ outcome, id }) => outcome === 'done' && id.startsWith('as_')));
      assert.equal(to.catalog.find('bread').path, 'photos/bread');
      assert.equal(to.api.state.stored.size, 3);
    });

    test('all versions, in their order', async () => {
      fill();
      await exportAll('--all-versions');
      await done();
      assert.deepEqual(contentOf(to), contentOf(from));
    });

    test('a second import has nothing to send, and an export of the new site is the same list', async () => {
      fill();
      await exportAll('--all-versions');
      await done();
      to.api.state.requests.length = 0;
      const again = await imported('--yes');
      assert.match(again.stdout, /4 {2}there already with the same picture\nNothing to import\./);
      assert.equal(again.code, 0);
      assert.equal(writes(), 0);
      const first = await listOf(folder);
      folder = await sites.newFolder();
      assert.equal((await to.run(['export', folder, '--all-versions'])).code, 0);
      const plain = ({ items }) =>
        items.map(({ id: _id, versions, ...item }) => [item, versions.map(({ at: _at, ...version }) => version)]);
      assert.deepEqual(plain(await listOf(folder)), plain(first));
    });
  });

  describe('the plan', () => {
    test('tells the state of each item and sends nothing', async () => {
      fill();
      await exportAll();
      to.put('line', [THREE], { alt: 'Another text' });
      to.put('signs/stop', [ONE], { title: 'signs/stop', tags: ['signs'] });
      await rm(inFolder('line-copy.png'));
      const run = await planned();
      assert.equal(run.code, 1);
      const states = { line: 'there', 'line-copy': 'refused', 'photos/bread': 'new', 'signs/stop': 'different' };
      assert.deepEqual(statesOf(run.json), states);
      const [line, copy, bread] = run.json.items;
      assert.deepEqual(line.differs, ['alt']);
      assert.equal(copy.why, 'line-copy.png is not in the folder');
      assert.deepEqual(bread.notes, ['"signs/stop" shows it too']);
      const text = (await imported('--dry-run')).stdout;
      assert.match(text, /line: there already with the same picture\n {4}other alt text in the site, left as it is/);
      assert.match(text, /signs\/stop: another picture under that name, left alone/);
      assert.match(text, /--new-versions makes/);
      assert.match(text, /times and authors of the old catalog do not come along/);
    });

    test('what the server would refuse is refused before anything is sent', async () => {
      fill();
      await exportAll();
      const problem = { code: 'CONTENT_DATA_TOO_LARGE', message: 'Too large.' };
      to.catalog.refuses = (name) => (name === 'line' ? problem : undefined);
      const run = await planned();
      const line = run.json.items.find(({ name }) => name === 'line');
      assert.deepEqual([line.state, line.code, line.why], ['refused', 'CONTENT_DATA_TOO_LARGE', 'Too large.']);
      const real = await imported('--yes', '--json');
      assert.equal(real.code, 1);
      assert.deepEqual(Object.keys(contentOf(to)).sort(), ['line-copy', 'photos/bread', 'signs/stop']);
    });

    test('without a terminal and without --yes nothing is read or sent', async () => {
      fill();
      await exportAll();
      const run = await imported();
      assert.equal(run.code, 2);
      assert.match(run.stderr, /pass --yes .* or --dry-run/);
      assert.equal(to.api.state.requests.length, 0);
    });

    test('a file with other bytes, and a link in its place, are refused', async () => {
      fill();
      await exportAll();
      await writeFile(inFolder('line.png'), FOUR);
      await rm(inFolder('signs/stop.png'));
      await symlink(inFolder('line-copy.png'), inFolder('signs/stop.png'));
      const { json } = await planned();
      const reasons = json.items.filter(({ state }) => state === 'refused').map(({ why }) => why);
      assert.equal(reasons.length, 2);
      assert.match(reasons[0], /^line\.png is not the picture of the list/);
      assert.match(reasons[1], /is no regular file/);
    });
  });

  describe('a folder that is no export', () => {
    const refusals = [
      ['nothing in it', null, /it is no export of pictures/],
      ['another format', { schema: 'foliwake-media-export/2' }, /this command reads foliwake-media-export\/1/],
      ['no items', { schema: 'foliwake-media-export/1' }, /lacks what a list/],
    ];
    for (const [title, list, reason] of refusals) {
      test(title, async () => {
        await mkdir(folder);
        if (list) await writeFile(inFolder('_media.json'), JSON.stringify(list));
        const run = await imported('--yes');
        assert.equal(run.code, 1);
        assert.match(run.stderr, reason);
      });
    }

    async function edited(edit) {
      fill();
      await exportAll();
      const list = await listOf(folder);
      edit(list.items);
      await writeFile(inFolder('_media.json'), JSON.stringify(list));
    }

    test('a file outside the folder is never read', async () => {
      await edited(([line]) => (line.versions[0].file = '../../secret.png'));
      const { json } = await planned();
      assert.equal(json.items[0].why, '../../secret.png is no path below the folder.');
    });

    test('a name given twice', async () => {
      await edited(([line, copy]) => copy.formerNames.push(line.name));
      assert.match((await imported('--yes')).stderr, /has the name "line" twice/);
    });

    test('an item that was edited to something else', async () => {
      await edited(([line]) => (line.alt = 7));
      assert.match((await imported('--yes')).stderr, /item 1 \("line"\) is not as an export writes it/);
    });
  });

  describe('what is there already', () => {
    test('other words stay, and are set with --set-texts', async () => {
      fill();
      await exportAll();
      to.put('line', [THREE], { title: 'Mine', alt: 'Mine', tags: ['mine'] });
      const item = to.catalog.find('line');
      await done();
      assert.deepEqual([item.title, item.alt, item.tags, item.rev], ['Mine', 'Mine', ['mine'], 1]);
      to.api.state.requests.length = 0;
      const { items } = await done('--set-texts');
      assert.deepEqual([items[0].state, items[0].outcome], ['words', 'done']);
      assert.deepEqual([item.title, item.alt, item.tags], ['line', '', []]);
      assert.equal(changes(), 1);
    });

    test('an alt text that the list has not is taken away', async () => {
      from.put('line', [THREE]);
      await exportAll();
      to.put('line', [THREE], { alt: 'Mine' });
      await done('--set-texts');
      assert.deepEqual(to.catalog.find('line').alt, {});
      assert.deepEqual((await done('--set-texts')).items[0].state, 'there');
    });

    test('another picture is left alone, and gets a new version with --new-versions', async () => {
      from.put('line', [ONE, TWO, THREE], { title: 'Theirs' });
      await exportAll('--all-versions');
      to.put('line', [FOUR], { title: 'Mine' });
      const run = await imported('--yes', '--json');
      assert.equal(run.code, 1);
      assert.equal(writes(), 0);
      const { items } = await done('--new-versions');
      assert.deepEqual([items[0].state, items[0].differs], ['new-version', ['title']]);
      const { title, versions } = contentOf(to).line;
      assert.deepEqual([title, versions], ['Mine', [FOUR, THREE].map((bytes) => `${sha256Of(bytes)}.png`)]);
    });

    test('an older item of the site with the first versions of the list is not taken for a stopped import', async () => {
      from.put('line', [ONE, TWO]);
      await exportAll('--all-versions');
      to.put('line', [ONE]);
      assert.equal((await planned()).json.items[0].state, 'different');
      await done('--new-versions');
      assert.deepEqual(contentOf(to), contentOf(from));
    });

    test('the picture under a former name: nothing is made twice, and the way to rename it is told', async () => {
      from.put('new', [ONE], { title: 'x', aliases: ['old'] });
      await exportAll();
      to.put('old', [ONE], { title: 'x' });
      const { json } = await planned();
      assert.equal(json.items[0].state, 'refused');
      assert.match(json.items[0].why, /foliwake asset mv old new/);
    });

    test('a former name that finds another item is left out, and said so', async () => {
      from.put('new', [ONE], { aliases: ['older', 'taken'] });
      await exportAll();
      to.put('taken', [TWO]);
      const { items } = await done();
      assert.match(items[0].notes[0], /^the former name taken is not taken along/);
      assert.deepEqual(contentOf(to).new.formerNames, ['older']);
    });

    test('an item renamed in the site is found by the name of the list', async () => {
      from.put('line', [THREE]);
      await exportAll();
      to.put('lines/thin', [THREE], { title: 'line', aliases: ['line'] });
      const { items } = await done();
      assert.deepEqual([items[0].state, writes()], ['there', 0]);
      assert.match(items[0].notes[0], /^it is called "lines\/thin" now/);
    });
  });

  test('an earlier version that the export could not get is left out, and said so', async () => {
    from.put('line', [ONE, TWO]);
    from.api.state.stored.delete(`${sha256Of(ONE)}.png`);
    assert.equal((await from.run(['export', folder, '--all-versions'])).code, 1);
    const { items } = await done();
    assert.match(items[0].notes[0], /^version 1 is left out/);
    assert.deepEqual(contentOf(to).line.versions, [`${sha256Of(TWO)}.png`]);
  });

  describe('a run that does not end well', () => {
    test('stopped at any request, the next run does what is left, and nothing twice', async () => {
      from.put('photos/bread', [ONE, TWO, ONE], { alt: 'A loaf', tags: ['food'], aliases: ['bread', 'food/bread'] });
      await exportAll('--all-versions');
      await done();
      const steps = to.api.state.requests.length;
      assert.ok(steps >= 10);
      for (let step = 0; step < steps; step += 1) {
        to.reset();
        const { signal } = await to.interrupt(['import', folder, '--yes'], holdAfter(to, step));
        assert.equal(signal, 'SIGINT');
        to.api.state.intercept = () => undefined;
        const report = await done();
        assert.deepEqual(contentOf(to), contentOf(from), `after ${step} requests`);
        assert.notEqual(report.items[0].state, 'different');
        assert.equal(to.catalog.items[0].versions.length, 3);
      }
    });

    for (const lost of ['lost', 'MEDIA_ANSWER_UNAVAILABLE']) {
      test(`the first answer of every change is ${lost}: each is applied once`, async () => {
        from.put('photos/bread', [ONE, TWO], { aliases: ['bread'] });
        await exportAll('--all-versions');
        const seen = new Set();
        const failure = { code: lost, category: 'unavailable', retryable: true, message: 'Saved.' };
        to.catalog.intercept = (name, { request }) => {
          if (request === undefined || seen.has(request)) return undefined;
          seen.add(request);
          return lost === 'lost' ? 'lost' : failure;
        };
        await done();
        assert.deepEqual(contentOf(to), contentOf(from));
        assert.equal(to.catalog.items[0].rev, 3);
      });
    }

    test('a change that is saved and never answered: the item is read again and the work goes on', async () => {
      from.put('photos/bread', [ONE], { aliases: ['bread'] });
      await exportAll();
      const saved = { code: 'MEDIA_ANSWER_UNAVAILABLE', category: 'unavailable', retryable: false, message: 'Saved.' };
      to.api.state.stored.set(`${sha256Of(ONE)}.png`, ONE);
      to.catalog.intercept = (name) => (name === 'media.create' ? saved : undefined);
      await done();
      assert.deepEqual(contentOf(to), contentOf(from));
    });

    test('one item that fails does not stop the others; it is named at the end, exit 1', async () => {
      fill();
      await exportAll();
      const taken = { code: 'CATALOG_NAME_TAKEN', category: 'conflict', retryable: false, message: 'Taken.' };
      to.catalog.intercept = (name, { to: name2 }) => (name2 === 'photos/bread' ? taken : undefined);
      const run = await imported('--yes', '--json');
      assert.equal(run.code, 1);
      const bread = run.json.items.find(({ name }) => name === 'photos/bread');
      assert.deepEqual([bread.outcome, bread.changes, bread.error.code], ['failed', 2, 'CATALOG_NAME_TAKEN']);
      assert.match(run.stderr, /photos\/bread: begun and not finished \(2 change\(s\) saved\)/);
      assert.match(run.stderr, /Failed: photos\/bread\./);
      assert.equal(run.json.items.filter(({ outcome }) => outcome === 'done').length, 3);
      to.catalog.intercept = () => undefined;
      assert.deepEqual(statesOf(await done())['photos/bread'], 'unfinished');
      assert.deepEqual(contentOf(to), currentOnly(contentOf(from)));
    });

    test('without the right to change pictures nothing is sent', async () => {
      fill();
      await exportAll();
      const refused = { code: 'ROLE_FORBIDS', category: 'forbidden', retryable: false, message: 'You may not.' };
      to.catalog.intercept = (name) => (name === 'media.createPlan' ? refused : undefined);
      const run = await imported('--yes');
      assert.equal(run.code, 1);
      assert.match(run.stderr, /ROLE_FORBIDS: You may not/);
      assert.equal(writes(), 0);
    });

    test('a right that ends meanwhile ends the run, and the items not tried are told', async () => {
      for (let at = 0; at < 9; at += 1) from.put(`p${at}`, [picture(`p${at}`)]);
      await exportAll();
      const refused = { code: 'ROLE_FORBIDS', category: 'forbidden', retryable: false, message: 'You may not.' };
      to.catalog.intercept = (name) => (name === 'media.create' ? refused : undefined);
      const run = await imported('--yes', '--json');
      assert.equal(run.code, 1);
      const count = (outcome) => run.json.items.filter((item) => item.outcome === outcome).length;
      assert.deepEqual([count('done'), count('failed'), count('not-tried')], [0, 3, 6]);
      assert.equal(run.json.error.code, 'ROLE_FORBIDS');
      assert.match(run.stderr, /6 more item\(s\) not tried/);
    });
  });

  test('many items: names by the hundred, plans by twenty, and what each picture needs', async () => {
    const count = 450;
    for (let at = 0; at < count; at += 1) from.put(`many/p${at}`, [picture(`many ${at}`, 20)]);
    await exportAll();
    const list = await readFile(inFolder('_media.json'), 'utf8');
    await done();
    assert.equal(to.asked('GET /api/rpc/media.get'), 0);
    assert.ok(to.asked('GET /api/rpc/media.resolve') <= 5);
    assert.equal(to.asked('GET /api/rpc/media.createPlan'), Math.ceil(count / 20));
    assert.equal(to.asked('PUT '), count);
    assert.equal(changes(), 2 * count); // the server is asked first, and has no picture yet
    assert.deepEqual(contentOf(to), contentOf(from));
    to.api.state.requests.length = 0;
    await done();
    assert.ok(to.api.state.requests.length <= 5);
    assert.equal(await readFile(inFolder('_media.json'), 'utf8'), list);
  });
});
