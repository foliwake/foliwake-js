// The second step of `foliwake asset send`: a list is sent as it was approved or not at all. What changed since in the
// drafts, the catalog or the pages refuses it before the first writing request; a run that failed or stopped is
// finished by the same command, and no order of late answers overwrites anybody's work.
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { sendBatch } from '../packages/cli/dist/media/batch-send.js';
import { CoreFailure } from '../packages/cli/dist/remote/core-failure.js';
import { DRAFTS, LIST, batchSite, fileOf } from './helpers/batch-project.js';
import { PART_BYTES, SITE, TOKEN, sha256Of } from './helpers/fake-files-api.js';
import { holdAfter } from './helpers/media-copy.js';
import { png } from './helpers/pictures.js';

const [ONE, TWO, THREE, FOUR, FIVE] = [1, 2, 3, 4, 5].map(png);

describe('foliwake asset send --list', { timeout: 290_000 }, () => {
  let site;
  let folder;
  before(async () => {
    site = await batchSite();
  });
  after(() => site?.close());
  /** Two new pictures and one that replaces another, listed. */
  beforeEach(async () => {
    site.reset();
    site.catalog.put('signs/arm', [fileOf(ONE)], { aliases: ['signs/old'] });
    site.catalog.shown['signs/arm'] = [{ id: 'a', preview: true }];
    folder = await site.project({ 'signs/arm': TWO, 'signs/new': THREE, 'signs/stop': FOUR });
    folder.work({ named: [use('content/a.md')] });
    const run = await folder.save();
    assert.equal(run.code, 0, run.stderr);
    site.api.state.requests.length = 0;
  });

  const use = (file, name = 'signs/arm') => ({ name, file, line: 4, page: { id: null, path: null } });
  const arm = () => site.catalog.find('signs/arm');
  const shownBy = (name) => {
    const item = site.catalog.find(name);
    return item && item.versions.find(({ n }) => n === item.current).sha256;
  };
  const versionsOf = (name) => site.catalog.find(name)?.versions.length ?? 0;
  const outcomes = ({ json }) => Object.fromEntries(json.items.map(({ name, outcome }) => [name, outcome]));
  const states = ({ json }) => Object.fromEntries(json.items.map(({ name, state }) => [name, state]));
  const ALL_DONE = { 'signs/arm': 'done', 'signs/new': 'done', 'signs/stop': 'done' };
  const calls = (name) => site.catalog.requests.filter((request) => request.name === name);

  async function edit(change) {
    const list = await folder.list();
    change(Object.fromEntries(list.pictures.map((entry) => [entry.name, entry])), list);
    await folder.writeList(list);
  }

  /** The list is refused for the picture `name` alone, and nothing was written. */
  async function refusedFor(name, why, ...more) {
    const run = await folder.approve(...more);
    assert.equal(run.code, 1, run.stdout);
    const refused = run.json.items.filter(({ state }) => state === 'refused');
    assert.deepEqual(
      refused.map((item) => item.name),
      [name],
    );
    assert.match(refused[0].why, why);
    assert.ok(run.json.items.every(({ outcome }) => outcome === undefined));
    assert.deepEqual(site.writes(), []);
  }

  test('sends exactly the list, each picture in one request, with the words of the new ones', async () => {
    const alt = { en: 'An arm', de: 'Ein Arm' };
    await edit((all) => Object.assign(all['signs/new'], { alt, title: 'New', tags: ['signs'] }));
    const run = await folder.approve();
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(outcomes(run), ALL_DONE);
    assert.deepEqual(['signs/arm', 'signs/new', 'signs/stop'].map(shownBy), [TWO, THREE, FOUR].map(sha256Of));
    const { title, alt: said, tags } = site.catalog.find('signs/new');
    assert.deepEqual({ title, alt: said, tags }, { title: 'New', alt, tags: ['signs'] });
    assert.deepEqual([calls('media.edit').length, arm().versions.length], [0, 2]);
    assert.deepEqual(calls('media.addVersion')[0].input.rev, 1);
    assert.ok(await folder.has(`${DRAFTS}/signs/new.png`), 'the draft stays');
  });

  test('a draft that changes while it is sent is no version', async () => {
    site.api.state.intercept = async (request) => {
      if (request === `PUT /catalog/${sha256Of(THREE)}.png`) await folder.write('signs/new', FIVE);
    };
    const run = await folder.approve();
    assert.equal(run.code, 1);
    assert.match(run.stderr, /signs\/new\.png: it changed while it was read/);
    assert.equal(site.catalog.find('signs/new'), undefined);
  });

  test('a draft that is replaced between two parts: none of the new picture leaves', async () => {
    const OLD = Buffer.alloc(3 * PART_BYTES, 1);
    await folder.write('signs/new', OLD);
    await edit((all) => Object.assign(all['signs/new'], { sha256: sha256Of(OLD), bytes: OLD.length }));
    const place = path.join(folder.cwd, DRAFTS, 'signs/new.png');
    site.api.state.intercept = (request) => {
      if (!/\/parts\/1$/.test(request)) return;
      writeFileSync(`${place}.new`, Buffer.alloc(OLD.length, 2));
      renameSync(`${place}.new`, place);
    };
    const run = await folder.approve();
    assert.equal(run.code, 1);
    assert.match(run.stderr, /signs\/new\.png: it changed while it was read/);
    const [{ parts }] = [...site.api.state.sessions.values()];
    assert.deepEqual(parts, [OLD.subarray(0, PART_BYTES)]);
    assert.equal(site.catalog.find('signs/new'), undefined);
  });

  test('a large draft is read and sent in pieces, never held whole', async (context) => {
    const size = 40 * PART_BYTES;
    const draft = { name: 'signs/new', file: `${DRAFTS}/signs/new.png`, problem: null };
    await folder.write('signs/new', Buffer.alloc(size, 1));
    const sha256 = sha256Of(Buffer.alloc(size, 1));
    const entry = {
      name: draft.name,
      sha256,
      bytes: size,
      ext: 'png',
      title: null,
      alt: null,
      tags: [],
      replaces: null,
    };
    const refusal = { code: 'MEDIA_FILE_NOT_STORED', category: 'not_found', retryable: false, message: 'Not here.' };
    const create = async () => {
      if (!site.api.state.stored.has(`${sha256}.png`)) throw new CoreFailure(refusal);
      return { outcome: 'created', item: {} };
    };
    const files = { origin: site.api.origin, site: SITE, token: TOKEN };
    const shown = path.join(folder.cwd, DRAFTS);
    const drafts = { path: shown, shown: DRAFTS, guarded: [] };
    const alloc = context.mock.method(Buffer, 'alloc');
    const outcomes = [];
    const checked = { entry, draft, state: 'new', notes: [] };
    await sendBatch({ site: SITE, core: { media: { create } }, files }, drafts, [checked], async (_, sent) =>
      outcomes.push([sent.outcome, sent.sent, sent.error]),
    );
    assert.deepEqual(outcomes, [['done', size, undefined]]);
    const largest = Math.max(...alloc.mock.calls.map((call) => call.arguments[0]));
    assert.ok(largest <= 4 * PART_BYTES, `${largest} bytes at once`);
  });

  test('a picture taken out of the list is not sent', async () => {
    await edit((_all, list) => list.pictures.splice(1, 1));
    const run = await folder.approve();
    assert.deepEqual([run.code, site.catalog.find('signs/new')], [0, undefined]);
  });

  test('again: there already, nothing is sent; other words are a note and stay', async () => {
    assert.equal((await folder.approve()).code, 0);
    site.api.state.requests.length = 0;
    await edit((all) => (all['signs/new'].alt = 'Other words'));
    const run = await folder.approve();
    assert.deepEqual([run.code, site.writes()], [0, []]);
    assert.deepEqual(new Set(Object.values(states(run))), new Set(['there']));
    assert.deepEqual(run.json.items[1].notes, ['other alt text in the site, left alone']);
    assert.equal(site.catalog.find('signs/new').alt, null);
  });

  describe('who approves', () => {
    test('--dry-run sends nothing and tells the SHA-256 of the file', async () => {
      const run = await folder.send('--list', LIST, '--dry-run');
      assert.equal(run.code, 0, run.stderr);
      assert.ok(run.stdout.endsWith(`SHA-256 of the list: ${await folder.digest()}\n`), run.stdout);
      const { json } = await folder.check();
      assert.deepEqual([json.digest, json.dryRun], [await folder.digest(), true]);
      assert.deepEqual(site.writes(), []);
    });

    test('a list that changed after its number was told is not sent, whatever changed', async () => {
      const approved = await folder.digest();
      await folder.writeList(`${JSON.stringify(await folder.list())} `);
      const run = await folder.send('--list', LIST, '--approved', approved);
      assert.equal(run.code, 1);
      assert.match(run.stderr, /is not the list that was approved/);
      assert.deepEqual(site.api.state.requests, []);
    });

    test('without a terminal and without --approved nothing is asked of the server', async () => {
      for (const more of [[], ['--json']]) {
        const run = await folder.send('--list', LIST, ...more);
        assert.equal(run.code, 2);
        assert.match(run.stderr, /Not a terminal[^]*--dry-run[^]*--approved/);
      }
      assert.deepEqual(site.api.state.requests, []);
    });

    test('a terminal asks, and only a yes sends', async () => {
      const no = await folder.typing('n');
      assert.deepEqual([no.code, site.writes()], [1, []], no.stderr);
      assert.match(no.stderr, /Send 3 pictures to site docs\?/);
      assert.match(no.stdout, /Nothing was sent\./);
      assert.doesNotMatch(no.stdout, /Send 3 pictures to/, 'a question is no part of the answer');
      const yes = await folder.typing('y');
      assert.equal(yes.code, 0, yes.stderr);
      assert.match(yes.stdout, /\n3 done\n$/);
    });
  });

  describe('one picture that is not as listed: nothing at all is sent', () => {
    test('the draft is another picture, or gone', async () => {
      await folder.write('signs/new', FIVE);
      await refusedFor('signs/new', /new\.png is not the picture of the list/);
      await folder.remove('signs/new');
      await refusedFor('signs/new', /its draft is not in \.foliwake\/drafts any more/);
    });

    test('a new name was taken since', async () => {
      site.catalog.put('signs/new', [fileOf(FIVE)]);
      await refusedFor('signs/new', /the site has another picture of this name/);
    });

    test('the item was replaced, or only its words changed', async () => {
      const { versions } = arm();
      versions.push({ ...versions[0], ...fileOf(FIVE), n: 2 });
      Object.assign(arm(), { current: 2, rev: 2 });
      await refusedFor('signs/arm', /somebody changed it since the list was made/);
      Object.assign(arm(), { current: 1, tags: ['new'], rev: 3 });
      await refusedFor('signs/arm', /somebody changed it since the list was made/);
    });

    test('the version that the plan names is not the current one, though the revision is', async () => {
      await edit((all) => (all['signs/arm'].replaces.version = 2));
      await refusedFor('signs/arm', /somebody changed it since the list was made/);
    });

    test('words that the server does not take, each with its field and the reason', async () => {
      const BAD = [
        [{ alt: { en: 'An arm', en_US: 'An arm' } }, /^alt "en_US" is no language/],
        [{ alt: { en: 'x'.repeat(2001) } }, /^alt "en" has 2001 characters, at most 2000 are taken$/],
        [{ alt: 'x'.repeat(2001) }, /^alt has 2001 characters/],
        [{ title: 'x'.repeat(2001) }, /^title has 2001 characters/],
        [{ tags: ['good', 'x'.repeat(101)] }, /^tag 2 has 101 characters, at most 100 are taken$/],
        [{ title: '😀'.repeat(2001) }, /^title has 2001 characters/],
        [{ alt: '😀'.repeat(2001) }, /^alt has 2001 characters/],
        [{ tags: ['😀'.repeat(101)] }, /^tag 1 has 101 characters/],
        [{ tags: Array(101).fill('x') }, /^tags are 101, at most 100 are taken$/],
        [{ title: 'x'.repeat(2001), alt: { '': 'x' } }, /^title has [^]*; alt "" is no language/],
      ];
      const plain = { title: null, alt: null, tags: [] };
      for (const [words, why] of BAD) {
        await edit((all) => Object.assign(all['signs/new'], plain, words));
        await refusedFor('signs/new', why);
      }
      for (const each of ['x', '😀']) {
        const text = each.repeat(2000);
        const most = { title: text, alt: { 'pt-BR': text, en: '' }, tags: [each.repeat(100)] };
        await edit((all) => Object.assign(all['signs/new'], most));
        assert.equal((await folder.check()).code, 0);
      }
    });

    test('the name belongs to another item, or to none', async () => {
      await edit((all) => (all['signs/arm'].replaces.item = 'as_another'));
      await refusedFor('signs/arm', /somebody changed it/);
      site.catalog.items.length = 0;
      await refusedFor('signs/arm', /has no picture of this name any more/);
    });

    test('the item is in the trash, and so is one that has a new name', async () => {
      arm().state = 'trashed';
      await refusedFor('signs/arm', /in the trash of the site: `foliwake asset restore signs\/arm /);
      arm().state = 'active';
      site.catalog.put('signs/new', [fileOf(THREE)]);
      site.catalog.find('signs/new').state = 'trashed';
      await refusedFor('signs/new', /in the trash/);
    });

    test('the item has another name now, also when it shows the picture', async () => {
      Object.assign(arm(), { path: 'signs/hand', aliases: ['signs/old', 'signs/arm'], rev: 2 });
      await refusedFor('signs/arm', /a former name of signs\/hand/);
      Object.assign(arm().versions[0], fileOf(TWO));
      await refusedFor('signs/arm', /a former name of signs\/hand/);
    });

    test('the site has the picture of a new entry as another item', async () => {
      site.catalog.put('photos/other', [fileOf(THREE)]);
      await refusedFor('signs/new', /this picture as photos\/other[^]*--allow-duplicate/);
    });

    test('a replacement may show a picture that another item shows', async () => {
      site.catalog.put('photos/other', [fileOf(TWO)]);
      const run = await folder.approve();
      assert.deepEqual([run.code, outcomes(run)], [0, ALL_DONE], run.stderr);
    });

    test('two entries of one picture: the new ones are refused', async () => {
      folder = await site.project({ 'signs/arm': FIVE, 'signs/b': THREE, 'signs/c': THREE, 'signs/d': FIVE });
      assert.equal((await folder.save()).code, 1);
      const { json, code } = await folder.approve();
      const refused = json.items.filter(({ state }) => state === 'refused').map(({ name }) => name);
      assert.deepEqual([code, refused], [1, ['signs/b', 'signs/c', 'signs/d']]);
      assert.match(json.items[1].why, /signs\/c of this list has the same picture/);
      assert.deepEqual(site.writes(), []);
    });

    test('what the server would refuse, by its rules and by its limit', async () => {
      site.catalog.refuses = (name) => (name === 'signs/new' ? { code: 'NO', message: 'Not here.' } : undefined);
      await refusedFor('signs/new', /NO: Not here\./);
      site.catalog.maxBytes = 10;
      const { json } = await folder.check();
      assert.ok(json.items.every(({ why }) => /the site takes at most 10 B/.test(why)));
    });

    test('every refusal is named, in the text too', async () => {
      await folder.remove('signs/stop');
      arm().rev = 7;
      const run = await folder.send('--list', LIST, '--dry-run');
      assert.equal(run.code, 1);
      assert.match(run.stdout, /signs\/arm: refused\n {4}somebody changed it/);
      assert.match(run.stdout, /signs\/stop: refused\n {4}its draft is not in/);
      assert.match(run.stdout, /1 new, 2 refused\.\n/);
      assert.match(run.stderr, /Nothing is sent: 2 of 3 pictures refused\./);
    });

    test('another site or server than the list is for', async () => {
      const elsewhere = [
        (list) => (list.site = 'other'),
        (list) => Object.assign(list, { site: 'docs', server: 'https://cms.example.com' }),
      ];
      for (const change of elsewhere) {
        await edit((_all, list) => change(list));
        const run = await folder.approve();
        assert.equal(run.code, 1);
        assert.match(run.json.error.problem, /The list is for site .* and the command is for site docs/);
      }
      assert.deepEqual(site.api.state.requests, []);
    });
  });

  describe('the pages of a replacement', () => {
    const shown = (...pages) => (site.catalog.shown['signs/arm'] = pages);

    test('a page of the site that the list does not have, also with --all-pages', async () => {
      shown({ id: 'a', preview: true }, { id: 'b', preview: true });
      await refusedFor('signs/arm', /used where the list does not say, on \/b: make a new list/);
      await refusedFor('signs/arm', /on \/b/, '--all-pages');
    });

    test('a listed page that went live since, or became a header', async () => {
      shown({ id: 'a', preview: true, live: true });
      await refusedFor('signs/arm', /on \/a/);
      shown({ id: 'a', preview: true, shared: 'header' });
      await refusedFor('signs/arm', /on \/a/);
    });

    test('a page that no longer shows it, or moved, is no reason', async () => {
      shown({ id: 'a', preview: true, path: '/moved' });
      assert.equal((await folder.check()).code, 0);
      shown();
      assert.equal((await folder.check()).code, 0);
    });

    test('a working file that the list does not have, by a former name, whatever page it is', async () => {
      const page = { id: 'a', path: '/a' };
      folder.work({ named: [use('content/a.md'), { ...use('content/b.md', 'signs/old'), page }] });
      await refusedFor('signs/arm', /on content\/b\.md/);
      folder.work({ named: [use('content/c.md', `~${arm().id}`)] });
      await refusedFor('signs/arm', /on content\/c\.md/, '--all-pages');
    });

    test('a new page in files that are not proven to be of the site stops it, also with --all-pages', async () => {
      await rm(path.join(folder.cwd, '.foliwake/connection.json'));
      const target = ['--site', SITE, '--server', site.api.origin];
      folder.work({ named: [use('content/a.md'), use('content/new.md', 'signs/old')] });
      await refusedFor('signs/arm', /on content\/new\.md/, ...target);
      await refusedFor('signs/arm', /on content\/new\.md/, ...target, '--all-pages');
      folder.work({ named: [use('content/a.md')] });
      await refusedFor('signs/arm', /not all pages that use it are known\. --all-pages/, ...target);
      assert.deepEqual([arm().versions.length, site.writes()], [1, []]);
    });

    test('a listed working file that is another page now, also with --all-pages', async () => {
      const as = (id) => ({ named: [{ ...use('content/a.md'), page: { id, path: id && `/${id}` } }] });
      folder.work(as('b'));
      await refusedFor('signs/arm', /on content\/a\.md \(page \/b\): make a new list/, '--all-pages');
      await edit((all) => (all['signs/arm'].pages.working = [{ file: 'content/a.md', id: 'a', path: '/a' }]));
      await refusedFor('signs/arm', /on content\/a\.md \(page \/b\)/, '--all-pages');
      folder.work(as(null));
      await refusedFor('signs/arm', /on content\/a\.md: make a new list/, '--all-pages');
      folder.work(as('a'));
      assert.equal((await folder.check()).code, 0);
    });

    test('not every page is known now: only with --all-pages', async () => {
      folder.work({ named: [use('content/a.md')], elsewhere: [{ source: 'drive', plugin: 'google-docs' }] });
      await refusedFor('signs/arm', /not all pages that use it are known\. --all-pages/);
      folder.work(null);
      await refusedFor('signs/arm', /not all pages that use it are known/);
      const run = await folder.approve('--all-pages');
      assert.deepEqual([run.code, outcomes(run)], [0, ALL_DONE], run.stderr);
    });

    test('not every page was known when the list was made: only with --all-pages', async () => {
      await edit((all) => (all['signs/arm'].pages.complete = false));
      await refusedFor('signs/arm', /not all pages that use it were known when the list was made/);
      assert.equal((await folder.approve('--all-pages')).code, 0);
    });

    test('a server that cannot name the pages counts as not known; one that fails ends the command', async () => {
      const failure = (code, category) => ({ code, category, message: 'No.', retryable: false });
      site.at('media.uses', 1, () => failure('PROCEDURE_UNKNOWN', 'not_found'));
      await refusedFor('signs/arm', /not all pages that use it are known/);
      site.at('media.uses', 1, () => failure('ROLE_FORBIDS', 'forbidden'));
      const run = await folder.approve('--all-pages');
      assert.deepEqual([run.code, run.json.error.code, site.writes()], [1, 'ROLE_FORBIDS', []]);
    });
  });

  describe('what happens while it is sent', () => {
    test('a draft that changes after the check is not sent; the others are', async () => {
      // The pages are the last thing the check asks for.
      site.catalog.intercept = (name) => (name === 'media.uses' ? void changeDraft() : undefined);
      const { writeFileSync } = await import('node:fs');
      const changeDraft = () => writeFileSync(`${folder.cwd}/${DRAFTS}/signs/new.png`, FIVE);
      const run = await folder.approve();
      assert.equal(run.code, 1);
      assert.deepEqual(outcomes(run), { ...ALL_DONE, 'signs/new': 'failed' });
      assert.match(run.stderr, /new\.png changed since it was checked/);
      assert.equal(site.catalog.find('signs/new'), undefined);
      assert.ok(!site.api.state.stored.has(`${sha256Of(FIVE)}.png`));
    });

    test('somebody else replaces the item just before: theirs stays, and no newer revision is tried', async () => {
      site.at('media.addVersion', 1, () => {
        const { versions } = arm();
        versions.push({ ...versions[0], ...fileOf(FIVE), n: 2 });
        Object.assign(arm(), { current: 2, rev: 2 });
      });
      const run = await folder.approve();
      assert.equal(run.code, 1);
      assert.deepEqual(outcomes(run), { ...ALL_DONE, 'signs/arm': 'failed' });
      assert.equal(shownBy('signs/arm'), sha256Of(FIVE));
      assert.ok(calls('media.addVersion').every(({ input }) => input.rev === 1));
      assert.match(run.stderr, /CATALOG_ITEM_CHANGED/);
    });

    test('somebody else adds the same picture just before: their words stay, and the difference is told', async () => {
      await edit((all) => Object.assign(all['signs/new'], { alt: 'My words', tags: ['mine'] }));
      const theirs = { alt: 'Their words', tags: ['mine'] };
      const add = () => {
        site.catalog.put('signs/new', [fileOf(THREE)]);
        Object.assign(site.catalog.find('signs/new'), theirs);
      };
      site.at('media.create', 1, add);
      const run = await folder.approve();
      const item = run.json.items.find(({ name }) => name === 'signs/new');
      const { alt, tags } = site.catalog.find('signs/new');
      assert.deepEqual([run.code, { alt, tags }, calls('media.edit')], [0, theirs, []], run.stderr);
      assert.deepEqual([item.outcome, item.notes], ['there', ['other alt text in the site, left alone']]);
      assert.equal(run.stderr.match(/^signs\/new: other alt text in the site, left alone$/gm).length, 1);
    });

    test('a last look that fails is told as such, and confirms nothing', async () => {
      const forbidden = { code: 'ROLE_FORBIDS', category: 'forbidden', message: 'No.', retryable: false };
      const failLast = () => site.at('media.resolve', 2, () => forbidden);
      failLast();
      const run = await folder.approve();
      const { lastLookError, error, items } = run.json;
      assert.deepEqual([run.code, lastLookError.code, error.code], [1, 'ROLE_FORBIDS', 'ROLE_FORBIDS']);
      assert.deepEqual(outcomes(run), ALL_DONE);
      assert.ok(items.every(({ confirmed }) => confirmed === false));
      await folder.write('signs/late', FIVE);
      const more = await folder.send('signs/late', '--save', 'late.json', '--json');
      assert.equal(more.code, 0, more.stderr);
      const { digest } = (await folder.send('--list', 'late.json', '--dry-run', '--json')).json;
      failLast();
      const text = await folder.send('--list', 'late.json', '--approved', digest);
      assert.equal(text.code, 1);
      assert.match(text.stdout, /\n1 done, not confirmed by a last look\n$/);
      const again = await folder.send('--list', 'late.json', '--approved', digest, '--json');
      assert.deepEqual([again.code, again.json.lastLookError], [0, undefined]);
    });

    test('one that is replaced again after it was sent is not confirmed', async () => {
      let asked = 0;
      site.catalog.intercept = (name) => {
        if (name !== 'media.resolve' || (asked += 1) !== 2) return;
        Object.assign(site.catalog.find('signs/new').versions[0], fileOf(FIVE));
      };
      const run = await folder.approve();
      assert.deepEqual([run.code, outcomes(run)], [1, { ...ALL_DONE, 'signs/new': 'not-confirmed' }]);
      assert.match(run.stderr, /signs\/new: the catalog does not show it now/);
    });

    test('a failure of the server ends it: what was not tried is told, and the same command goes on', async () => {
      const busy = { code: 'ROLE_FORBIDS', category: 'forbidden', message: 'No.', retryable: false };
      const names = Array.from({ length: 6 }, (_, at) => `many/p${at}`);
      folder = await site.project(Object.fromEntries(names.map((name, at) => [name, png(20 + at)])));
      assert.equal((await folder.save()).code, 0);
      site.catalog.intercept = (name) => (name === 'media.create' ? busy : undefined);
      const run = await folder.approve();
      assert.deepEqual([run.code, run.json.error.code], [1, 'ROLE_FORBIDS']);
      const said = Object.values(outcomes(run));
      assert.deepEqual([said.filter((outcome) => outcome === 'not-tried').length, said.length], [3, 6]);
      site.catalog.intercept = () => undefined;
      const again = await folder.approve();
      assert.deepEqual([again.code, new Set(Object.values(outcomes(again)))], [0, new Set(['done'])]);
    });
  });

  describe('answers that are lost', () => {
    const ONCE = { 'signs/arm': 2, 'signs/new': 1, 'signs/stop': 1 };
    const versions = () => Object.fromEntries(Object.keys(ONCE).map((name) => [name, versionsOf(name)]));

    test('in one run the same request is sent again, and nothing is added twice', async () => {
      const lost = new Set();
      site.catalog.intercept = (name) => {
        if (!['media.create', 'media.addVersion'].includes(name) || lost.has(name)) return undefined;
        const isStored = site.api.state.stored.size > 2;
        if (!isStored) return undefined;
        lost.add(name);
        return 'lost';
      };
      const run = await folder.approve();
      assert.deepEqual([run.code, versions()], [0, ONCE], run.stderr);
      assert.ok(lost.size > 0);
      assert.equal(site.catalog.items.length, 3);
    });

    test('no answer at all, though it is saved: the catalog is asked, and tells that it is there', async () => {
      const key = `${sha256Of(TWO)}.png`;
      site.catalog.intercept = (name) =>
        name === 'media.addVersion' && site.api.state.stored.has(key) ? 'lost' : undefined;
      const run = await folder.approve();
      assert.deepEqual([run.code, versions()], [0, ONCE], run.stderr);
      assert.equal(outcomes(run)['signs/arm'], 'there');
      assert.match(run.stderr, /signs\/arm: the change may be saved[^]*signs\/arm: the catalog shows it all the same/);
    });

    test('no answer, and not saved: not confirmed; the next run sends it once', async () => {
      const down = { code: 'X', category: 'internal', message: 'Down.', retryable: false };
      site.catalog.intercept = (name) => (name === 'media.addVersion' ? down : undefined);
      const run = await folder.approve();
      assert.deepEqual([run.code, outcomes(run)['signs/arm']], [1, 'not-confirmed']);
      site.catalog.intercept = () => undefined;
      assert.equal((await folder.approve()).code, 0);
      assert.deepEqual(versions(), ONCE);
    });

    for (const name of ['media.create', 'media.addVersion']) {
      test(`${name} of a stopped run that lands after the next one changes nothing`, async () => {
        const down = { code: 'X', category: 'internal', message: 'Down.', retryable: false };
        site.catalog.intercept = (called) => (called === name ? down : undefined);
        await folder.approve();
        const late = calls(name).map(({ input }) => input);
        site.catalog.intercept = () => undefined;
        assert.equal((await folder.approve()).code, 0);
        const before = structuredClone(site.catalog.items);
        for (const input of late) {
          try {
            site.catalog.saveLate(name, input);
          } catch {
            // refused: the name is taken, or the item is at another revision
          }
        }
        assert.deepEqual(site.catalog.items, before);
        assert.deepEqual([(await folder.approve()).code, versions()], [0, ONCE]);
      });

      test(`${name} of a stopped run that lands between the check and the sending is not repeated`, async () => {
        const down = { code: 'X', category: 'internal', message: 'Down.', retryable: false };
        site.catalog.intercept = (called) => (called === name ? down : undefined);
        await folder.approve();
        const [late] = calls(name).map(({ input }) => input);
        site.api.state.stored.set(`${late.file.sha256}.png`, TWO);
        site.at(name, 1, () => void site.catalog.saveLate(name, late));
        const run = await folder.approve();
        assert.deepEqual([run.code, versions()], [0, ONCE], run.stderr);
        assert.ok(run.json.items.some(({ outcome }) => outcome === 'there'));
      });
    }

    test('stopped after any number of requests, the same command sends the rest', async () => {
      const names = Array.from({ length: 5 }, (_, at) => `many/p${at}`);
      const drafts = Object.fromEntries(names.map((name, at) => [name, png(40 + at)]));
      for (const step of [3, 6, 9, 12, 15]) {
        site.reset();
        folder = await site.project(drafts);
        assert.equal((await folder.save()).code, 0);
        const args = ['send', '--list', LIST, '--approved', await folder.digest()];
        const { signal } = await folder.interrupt(args, holdAfter(site, step));
        assert.equal(signal, 'SIGINT', `step ${step}`);
        const before = site.catalog.items.length;
        site.api.state.intercept = () => undefined;
        const run = await folder.approve();
        assert.equal(run.code, 0, run.stderr);
        assert.equal(run.json.items.filter(({ state }) => state === 'there').length, before);
        assert.deepEqual(names.map(versionsOf), [1, 1, 1, 1, 1]);
      }
    });
  });

  test('--json: a stable shape', async () => {
    const { json } = await folder.approve();
    assert.deepEqual(Object.keys(json), ['site', 'server', 'list', 'digest', 'dryRun', 'items']);
    assert.deepEqual([json.site, json.server, json.list, json.dryRun], ['docs', site.api.origin, LIST, false]);
    const [replaced, added] = json.items;
    assert.deepEqual(Object.keys(replaced), ['name', 'state', 'notes', 'usage', 'outcome', 'confirmed', 'sent']);
    assert.deepEqual([replaced.state, replaced.sent, replaced.usage.pages], ['replace', TWO.length, 2]);
    const notes = ['warning: no alt text, for people who do not see it ("" says that the picture is decorative)'];
    const sent = { outcome: 'done', confirmed: true, sent: THREE.length };
    assert.deepEqual(added, { name: 'signs/new', state: 'new', notes, ...sent });
  });
});
