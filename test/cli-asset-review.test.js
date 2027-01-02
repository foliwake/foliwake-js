// `foliwake asset review` without its page: the list it writes is that of `asset send --save` and is sent by the
// command it prints; a decision holds only for what was shown; and nobody but the browser from the terminal gets in.
import assert from 'node:assert/strict';
import { readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';

import { sendCommand } from '../packages/cli/dist/media/add-command.js';
import { pictureTypeOf } from '../packages/cli/dist/review/picture-bytes.js';
import { Presence } from '../packages/cli/dist/review/presence.js';
import { Room } from '../packages/cli/dist/review/room.js';
import { ReviewSession } from '../packages/cli/dist/review/session.js';
import { DRAFTS, LIST, batchSite, fileOf } from './helpers/batch-project.js';
import { sha256Of } from './helpers/fake-files-api.js';
import { JPG, png } from './helpers/pictures.js';
import { enterReview, rawRequest, startReview, within } from './helpers/review-page.js';
import { HARMFUL, drawn } from './helpers/svg.js';

const PAGE_DIR = new URL('../packages/cli/review-page/', import.meta.url);
const [ONE, TWO, THREE, FOUR, FIVE] = [1, 2, 3, 4, 5].map(png);

describe('foliwake asset review', { timeout: 280_000 }, () => {
  let site;
  const running = [];
  before(async () => {
    site = await batchSite();
  });
  after(() => site?.close());
  beforeEach(() => site.reset());
  afterEach(async () => {
    for (const { page, review } of running.splice(0)) {
      page?.leave();
      await review.stop();
    }
  });

  /** An item whose versions the server can send. */
  function put(name, versions, more) {
    for (const bytes of versions) site.api.state.stored.set(`${sha256Of(bytes)}.png`, bytes);
    const files = versions.map((bytes) => ({ ...fileOf(bytes), bytes: bytes.length }));
    site.catalog.put(name, files, more);
  }

  /** Somebody gives the item another version. */
  function replaceBy(item, bytes) {
    site.api.state.stored.set(`${sha256Of(bytes)}.png`, bytes);
    const n = item.versions.length + 1;
    item.versions.push({ ...item.versions[0], n, ...fileOf(bytes), bytes: bytes.length });
    Object.assign(item, { current: n, rev: item.rev + 1 });
  }

  /** Holds the requests of the server that `isHeld` says until `release()`; `begun` counts them. */
  function hold(isHeld) {
    const held = { begun: 0, release: () => undefined };
    const released = new Promise((resolve) => (held.release = resolve));
    const heard = new Promise((resolve) => (held.hear = resolve));
    site.api.state.intercept = async (request) => {
      if (!isHeld(request)) return undefined;
      held.begun += 1;
      held.hear();
      await released;
      return undefined;
    };
    return Object.assign(held, { heard: within(heard, 'the request that is held') });
  }

  async function open(folder, ...args) {
    const review = await startReview(folder, ...args);
    const started = { review };
    running.push(started);
    started.page = await enterReview(await review.address());
    return started;
  }

  /** A picture that replaces another, on one page, and two new ones. */
  async function project(more = {}) {
    put('signs/arm', [ONE]);
    site.catalog.shown['signs/arm'] = [{ id: 'a', live: true }];
    return site.project({ 'signs/arm': TWO, 'signs/new': THREE, 'signs/stop': FOUR, ...more });
  }

  const withoutTime = ({ takenAt: _takenAt, ...list }) => list;

  describe('the list', () => {
    test('is that of asset send --save, for what was chosen, and the command sends exactly it', async () => {
      const folder = await project();
      const { page, review } = await open(folder);
      assert.deepEqual(
        page.state().cards.map(({ name, state }) => [name, state]),
        [
          ['signs/arm', 'replace'],
          ['signs/new', 'new'],
          ['signs/stop', 'new'],
        ],
      );
      for (const name of ['signs/arm', 'signs/new']) assert.equal((await page.choose(name)).status, 200);
      assert.equal((await page.decide('signs/stop', 'left', { shown: [] })).status, 200);
      const { written } = (await page.write()).json.state;
      const { code, stdout } = await review.ended();
      assert.equal(code, 0);

      const bytes = await readFile(path.join(folder.cwd, LIST));
      assert.equal(written.digest, sha256Of(bytes));
      assert.deepEqual(site.writes(), [], 'nothing was sent');
      const saved = await folder.send('signs/arm', 'signs/new', '--save', 'other.json');
      assert.equal(saved.code, 0, saved.stderr);
      const other = JSON.parse(await readFile(path.join(folder.cwd, 'other.json'), 'utf8'));
      assert.deepEqual(withoutTime(await folder.list()), withoutTime(other));

      assert.ok(stdout.includes(`To send it: ${written.command}\n`), stdout);
      assert.match(stdout, /does not prove who approved it/);
      const [, , command, ...args] = written.command.split(' ');
      assert.equal(command, 'send');
      const sent = await folder.send(...args, '--json');
      assert.equal(sent.code, 0, sent.stderr);
      assert.equal(site.catalog.find('signs/arm').versions.length, 2);
      assert.equal(site.catalog.find('signs/stop'), undefined);
    });

    test('can be read by its owner only', { skip: process.platform === 'win32' }, async () => {
      const folder = await project();
      const { page } = await open(folder, 'signs/new', '--out', 'mine.json');
      await page.choose('signs/new');
      assert.equal((await page.write()).status, 200);
      const { mode } = await stat(path.join(folder.cwd, 'mine.json'));
      assert.equal(mode & 0o777, 0o600);
    });

    test('has the words of a new picture; a wrong word is told at once', async () => {
      const { page } = await open(await project());
      const words = { title: ' Arm ', alt: { en: 'An arm', de: 'Ein Arm' }, tags: ['a b', ' '] };
      const { seal } = page.card('signs/new');
      const wrong = await page.post('words', { seal, words: { ...words, alt: { 'no language': 'x' } } });
      assert.deepEqual([wrong.status, wrong.refused], [409, 'words']);
      assert.equal((await page.post('words', { seal, words })).status, 200);
      const { seal: replacing } = page.card('signs/arm');
      assert.equal((await page.post('words', { seal: replacing, words })).status, 400);
      await page.choose('signs/new');
      const { pictures } = await written(page);
      assert.deepEqual(
        pictures.map(({ title, alt, tags }) => ({ title, alt, tags })),
        [{ title: 'Arm', alt: { en: 'An arm', de: 'Ein Arm' }, tags: ['a b'] }],
      );
    });

    async function written(page) {
      const { json } = await page.write();
      assert.equal(json.refused, undefined, JSON.stringify(json.refused));
      return JSON.parse(await readFile(path.join(page.about().runsIn, json.state.written.file), 'utf8'));
    }

    test('has the pictures in the order of asset send --save', async () => {
      const folder = await site.project({ 'signs/a': ONE, 'signs/a-b': TWO });
      const { page } = await open(folder);
      for (const name of ['signs/a', 'signs/a-b']) await page.choose(name);
      const names = (await written(page)).pictures.map(({ name }) => name);
      await folder.send('--save', 'other.json');
      const other = JSON.parse(await readFile(path.join(folder.cwd, 'other.json'), 'utf8'));
      assert.deepEqual(
        names,
        other.pictures.map(({ name }) => name),
      );
    });

    test('one of two new drafts with the same bytes can be chosen, both cannot be sent', async () => {
      const folder = await site.project({ 'signs/a': ONE, 'signs/b': ONE });
      const { page } = await open(folder);
      assert.deepEqual(page.card('signs/a').twins, ['signs/b']);
      for (const name of ['signs/a', 'signs/b']) assert.equal((await page.choose(name)).status, 200);
      const both = await page.write();
      assert.equal(both.refused, 'refused');
      const { proposal } = page.state();
      assert.ok(proposal.pictures.every(({ state, why }) => state === 'refused' && /same picture/.test(why)));
      assert.equal(await folder.has(LIST), false);
      await page.decide('signs/b', 'left');
      assert.equal((await written(page)).pictures.length, 1);
    });

    test('keeps the target and the folder in the command; unknown pages need their own consent', async () => {
      const folder = await project();
      folder.work(null); // no engine: the working files are not read
      const { page, review } = await open(folder, '--site', 'docs', '--server', site.api.origin);
      await page.choose('signs/arm');
      const refused = await page.write(false);
      assert.equal(refused.refused, 'unknown-pages');
      assert.deepEqual(page.state().proposal.unknownPages, ['signs/arm']);
      assert.equal(await folder.has(LIST), false);
      const { command, digest } = (await page.write(true)).json.state.written;
      const target = `--site docs --server ${site.api.origin}`;
      assert.equal(command, `foliwake asset send --list batch.json --all-pages --approved ${digest} ${target}`);
      assert.equal((await review.ended()).code, 0);
    });

    test('without a picture of which a page is unknown the command has no --all-pages', async () => {
      const { page } = await open(await project());
      await page.choose('signs/arm');
      const { command } = (await page.write(true)).json.state.written;
      assert.doesNotMatch(command, /--all-pages/);
    });

    test('a file that appears meanwhile is not overwritten, and the review goes on', async () => {
      const folder = await project();
      const { page } = await open(folder);
      await page.choose('signs/new');
      await writeFile(path.join(folder.cwd, LIST), 'mine');
      const refused = await page.write();
      assert.equal(refused.refused, 'failed');
      assert.match(refused.json.refused.message, /exists and is not overwritten/);
      assert.equal(await readFile(path.join(folder.cwd, LIST), 'utf8'), 'mine');
      assert.equal(page.state().written, null);
    });
  });

  describe('a decision', () => {
    test('needs both sides to be shown, as this process and as the page know it', async () => {
      const { page } = await open(await project());
      assert.equal((await page.decide('signs/arm', 'chosen')).refused, 'not-seen', 'nothing was loaded');
      const { seal } = page.card('signs/arm');
      await page.get(`/files/${seal}/draft`);
      assert.equal((await page.decide('signs/arm', 'chosen')).refused, 'not-seen', 'the current one was not loaded');
      const { answers } = await page.look('signs/arm');
      assert.deepEqual(
        answers.map(({ bytes }) => bytes),
        [TWO, ONE],
      );
      assert.equal((await page.decide('signs/arm', 'chosen', { shown: ['draft'] })).refused, 'not-seen');
      assert.equal((await page.decide('signs/arm', 'chosen')).status, 200);
      assert.equal(page.card('signs/arm').decision, 'chosen');
    });

    test('is gone when the draft is another file, and the old seal decides nothing', async () => {
      const folder = await project();
      const { page } = await open(folder);
      await page.choose('signs/new');
      const { seal } = page.card('signs/new');
      await folder.write('signs/new', FIVE);
      await page.until(({ cards }) => cards.some((card) => card.isOutdated), 'the mark of the change');
      assert.equal(page.card('signs/new').decision, null);
      await page.until(({ cards }) => cards.every((card) => !card.isOutdated && card.seal !== seal), 'another look');
      assert.equal(page.card('signs/new').isChanged, true);
      const stale = await page.post('decide', { seal, decision: 'chosen', shown: ['draft'] });
      assert.equal(stale.refused, 'changed');
      assert.equal((await page.get(`/files/${seal}/draft`)).status, 409);
      const { answers } = await page.look('signs/new');
      assert.deepEqual(answers[0].bytes, FIVE);
    });

    test('stays when the file was only touched, or another draft came', async () => {
      const folder = await project();
      const { page } = await open(folder);
      await page.choose('signs/new');
      const { seal } = page.card('signs/new');
      await utimes(path.join(folder.cwd, `${DRAFTS}/signs/new.png`), new Date(), new Date());
      await folder.write('signs/other', FIVE);
      await page.until(({ cards }) => cards.some(({ name }) => name === 'signs/other'), 'the new draft');
      const { decision, seal: now } = page.card('signs/new');
      assert.deepEqual([decision, now], ['chosen', seal]);
    });

    test('does not survive a change right before the list is written', async () => {
      const folder = await project();
      const { page } = await open(folder);
      await page.choose('signs/new');
      const { json } = await page.post('check');
      await folder.write('signs/new', FIVE);
      const refused = await page.post('write', { proposal: json.state.proposal.id });
      assert.equal(refused.refused, 'changed');
      assert.equal(await folder.has(LIST), false);
    });

    test('is about the version that was shown: another one in the catalog is told, and looked at again', async () => {
      const { page } = await open(await project());
      await page.choose('signs/arm');
      const { seal } = page.card('signs/arm');
      const item = site.catalog.find('signs/arm');
      replaceBy(item, FIVE);
      const refused = await page.write();
      assert.equal(refused.refused, 'changed');
      assert.match(refused.json.refused.message, /^signs\/arm changed since shown here/);
      const card = page.card('signs/arm');
      assert.notEqual(card.seal, seal);
      assert.deepEqual([card.decision, card.isChanged, card.current.version], [null, true, 2]);
    });

    test('is about one look at the pages: the card, the decision and the list say the same', async () => {
      const folder = await project();
      const isUsedMeanwhile = () => {
        site.catalog.shown['signs/arm'] = [{ id: 'b', live: true }];
      };
      site.at('media.uses', 2, isUsedMeanwhile); // a second question would hear of another page
      const { page } = await open(folder);
      const { places, count } = page.card('signs/arm').pages;
      assert.deepEqual([count, places.map(({ where }) => where)], [1, ['/a']]);
      assert.equal(site.catalog.requests.filter(({ name }) => name === 'media.uses').length, 1);
    });

    // [what somebody does after the last check, what the card says then]
    const MEANWHILE = [
      ['another page uses it', () => site.catalog.shown['signs/arm'].push({ id: 'b', live: true }), ['/a', '/b'], 1],
      ['a page stopped using it', () => (site.catalog.shown['signs/arm'] = []), [], 1],
      ['the item got another version', () => replaceBy(site.catalog.find('signs/arm'), FIVE), ['/a'], 2],
    ];
    for (const [what, act, places, version] of MEANWHILE) {
      test(`is gone when ${what} between the last check and the writing`, async () => {
        const folder = await project();
        const { page } = await open(folder);
        for (const name of ['signs/arm', 'signs/new']) await page.choose(name);
        const { proposal } = (await page.post('check')).json.state;
        act();
        const refused = await page.post('write', { proposal: proposal.id });
        assert.equal(refused.refused, 'changed');
        assert.match(refused.json.refused.message, /^signs\/arm changed since shown here/);
        assert.equal(await folder.has(LIST), false);
        const { decision, isChanged, pages, current } = page.card('signs/arm');
        assert.deepEqual([decision, isChanged, current.version], [null, true, version]);
        assert.deepEqual(
          pages.places.map(({ where }) => where),
          places,
        );
        assert.equal(page.card('signs/new').decision, 'chosen', 'the others stay');
        assert.equal((await page.write()).status, 200);
      });
    }

    test('and every other change is refused when the page had an older state', async () => {
      const { page } = await open(await project());
      const { revision } = page.state();
      await page.choose('signs/new');
      const { proposal } = (await page.post('check')).json.state;
      const words = { title: 'Older', alt: null, tags: [] };
      const { seal } = page.card('signs/new');
      const older = [
        ['decide', { seal, decision: 'left', shown: [] }],
        ['words', { seal, words }],
        ['undo', {}],
        ['check', {}],
        ['write', { proposal: proposal.id }],
      ];
      for (const [change, body] of older) {
        for (const seen of [revision, undefined, null, 'x']) {
          const refused = await page.post(change, { ...body, revision: seen ?? 'none' });
          assert.equal(refused.refused, 'stale', change);
        }
      }
      const { decision, words: saved } = page.card('signs/new');
      assert.deepEqual([decision, saved.title, page.state().proposal.id], ['chosen', null, proposal.id]);
    });

    test('that comes while the list is written changes nothing any more', async () => {
      const folder = await project();
      const { page, review } = await open(folder);
      await page.choose('signs/new');
      const { proposal } = (await page.post('check')).json.state;
      const held = hold((request) => request.endsWith('/media.resolve'));
      const writing = page.post('write', { proposal: proposal.id });
      await held.heard;
      const deciding = page.decide('signs/new', 'left');
      held.release();
      const [written, decided] = await Promise.all([writing, deciding]);
      assert.equal(written.status, 200);
      assert.notEqual(decided.status, 200);
      const [entry] = (await folder.list()).pictures;
      assert.equal(entry.name, 'signs/new');
      assert.equal(written.json.state.cards.find(({ name }) => name === 'signs/new').decision, 'chosen');
      assert.equal((await review.ended()).code, 0);
    });

    test('on one page that is a header or footer is asked for once more too', async () => {
      const folder = await project();
      site.catalog.shown['signs/arm'] = [{ id: 'a', live: true, shared: 'footer' }];
      const { page } = await open(folder);
      const { count, isShared } = page.card('signs/arm').pages;
      assert.deepEqual([count, isShared], [1, true]);
      assert.equal((await page.choose('signs/arm')).refused, 'several-pages');
      assert.equal((await page.choose('signs/arm', { severalPages: true })).status, 200);
    });

    test('on several pages is asked for once more', async () => {
      const folder = await project();
      site.catalog.shown['signs/arm'] = [
        { id: 'a', live: true },
        { id: 'b', preview: true },
      ];
      const { page } = await open(folder);
      assert.equal((await page.choose('signs/arm')).refused, 'several-pages');
      assert.equal((await page.choose('signs/arm', { severalPages: true })).status, 200);
    });

    test('can be undone, one after the other', async () => {
      const { page } = await open(await project());
      await page.choose('signs/new');
      await page.decide('signs/new', 'left');
      await page.decide('signs/stop', 'left');
      const undone = [];
      for (let step = 0; step < 3; step += 1) {
        const { json } = await page.post('undo');
        undone.push(json.state.cards.map(({ decision }) => decision));
      }
      assert.deepEqual(undone, [
        [null, 'left', null],
        [null, 'chosen', null],
        [null, null, null],
      ]);
      assert.equal(page.state().canUndo, false);
      assert.equal((await page.post('undo')).status, 400);
    });

    test('is not possible on what cannot be shown or sent', async () => {
      site.catalog.put('signs/arm', [{ ...fileOf(ONE), bytes: ONE.length }]);
      site.api.state.stored.set(`${sha256Of(ONE)}.png`, FIVE); // the server has other bytes
      const drafts = { 'signs/arm': TWO, 'signs/text': Buffer.from('<script>alert(1)</script>'), 'signs/empty': '' };
      const { page } = await open(await site.project(drafts));
      const { answers } = await page.look('signs/arm');
      assert.deepEqual(
        answers.map(({ status }) => status),
        [200, 409],
      );
      assert.equal((await page.decide('signs/arm', 'chosen')).refused, 'not-seen');
      const [text] = (await page.look('signs/text')).answers;
      assert.deepEqual([text.status, text.headers['content-type']], [415, 'text/plain; charset=utf-8']);
      assert.equal((await page.decide('signs/text', 'chosen')).refused, 'not-seen');
      const { state, why, seal } = page.card('signs/empty');
      assert.deepEqual([state, why, seal], ['refused', 'it is empty', null]);
    });
  });

  describe('the way in', () => {
    test('is a code that works once, for a cookie that no script reads', async () => {
      const { page, review } = await open(await project());
      const address = await review.address();
      assert.match(page.entry.headers['set-cookie'][0], /; HttpOnly; SameSite=Strict; Path=\/$/);
      assert.ok(!page.entry.text.includes(page.cookie.split('=')[1]));
      const again = await rawRequest(address);
      assert.deepEqual([again.status, again.headers['set-cookie']], [403, undefined]);
      const next = await review.address(2);
      assert.notEqual(next, address);
      const other = await enterReview(next);
      assert.equal(other.state().cards.length, 3);
      other.leave();
      const { stderr } = await ending(review);
      assert.ok(!stderr.includes(page.cookie.split('=')[1]), 'the lasting secret is nowhere in the terminal');
    });

    async function ending(review) {
      review.interrupt();
      return review.ended();
    }

    test('nothing is read or changed without the cookie', async () => {
      const { page } = await open(await project());
      const { cookie: _cookie, ...stranger } = page.own;
      const { seal } = page.card('signs/new');
      const paths = ['/', '/review.js', '/review.css', '/events', `/files/${seal}/draft`];
      for (const wrong of [{}, { cookie: `${page.cookie}x` }]) {
        for (const each of paths) assert.equal((await page.get(each, wrong)).status, 403, each);
        for (const change of ['decide', 'undo', 'words', 'look', 'check', 'write']) {
          const answer = await page.post(change, { seal, decision: 'left' }, { ...stranger, ...wrong });
          assert.equal(answer.status, 403, change);
        }
      }
      assert.equal(page.card('signs/new').decision, null);
    });

    test('another name for this computer, another origin and another page are refused', async () => {
      const { page } = await open(await project());
      const { port } = new URL(page.origin);
      for (const host of [`localhost:${port}`, 'evil.example', `evil.example:${port}`, '127.0.0.1']) {
        assert.equal((await page.get('/', { cookie: page.cookie, host })).status, 421, host);
      }
      const { origin: _origin, ...without } = page.own;
      const change = { seal: page.card('signs/new').seal, decision: 'left', shown: [] };
      for (const origin of [undefined, 'null', 'http://127.0.0.1:1', `http://localhost:${port}`]) {
        const headers = origin === undefined ? without : { ...without, origin };
        assert.equal((await page.post('decide', change, headers)).status, 403, origin);
      }
      const types = [{ 'content-type': 'text/plain' }, { 'content-type': undefined }];
      for (const type of types) {
        const headers = Object.fromEntries(Object.entries({ ...page.own, ...type }).filter(([, value]) => value));
        assert.equal((await page.post('decide', change, headers)).status, 415);
      }
      for (const from of ['cross-site', 'same-site']) {
        const headers = { cookie: page.cookie, 'sec-fetch-site': from };
        assert.equal((await page.get(`/files/${change.seal}/draft`, headers)).status, 403, from);
      }
      assert.equal(page.card('signs/new').decision, null);
    });

    test('a change is a POST, and what is not there is not there', async () => {
      const { page } = await open(await project());
      const headers = { cookie: page.cookie };
      assert.equal((await page.get('/api/decide')).status, 404);
      for (const method of ['PUT', 'DELETE', 'OPTIONS']) {
        assert.equal((await rawRequest(`${page.origin}/api/decide`, { method, headers })).status, 405, method);
      }
      const missing = ['/index.html', '/../package.json', '/%2e%2e/package.json', '/files/x/draft', '/constructor'];
      for (const each of missing) {
        assert.equal((await page.get(each)).status, 404, each);
      }
      assert.equal((await page.post('constructor')).status, 404);
      assert.equal((await page.post('words', { words: 'x'.repeat(300_000) })).status, 400);
    });

    test('every file of the page is served with its type', async () => {
      const { page } = await open(await project());
      const types = { html: 'text/html', css: 'text/css', js: 'text/javascript' };
      for (const file of await readdir(PAGE_DIR)) {
        const { status, headers, bytes } = await page.get(file === 'index.html' ? '/' : `/${file}`);
        const type = `${types[file.split('.').at(-1)]}; charset=utf-8`;
        assert.deepEqual([status, headers['content-type']], [200, type], file);
        assert.deepEqual(bytes, await readFile(new URL(file, PAGE_DIR)), file);
      }
    });

    test('every answer has the headers that keep it to itself', async () => {
      const { page } = await open(await project());
      const { seal } = page.card('signs/new');
      const [index, picture] = [await page.get('/'), await page.get(`/files/${seal}/draft`)];
      const answers = [page.entry, index, picture, await page.post('undo')];
      for (const { headers } of [...answers, await page.get('/', {})]) {
        const policy = headers['content-security-policy'];
        const rules = ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "form-action 'none'"];
        for (const rule of rules) assert.ok(policy.includes(rule), rule);
        assert.ok(!policy.includes('unsafe'));
        assert.deepEqual(
          [headers['x-content-type-options'], headers['x-frame-options'], headers['cache-control']],
          ['nosniff', 'DENY', 'no-store'],
        );
        assert.equal(headers['access-control-allow-origin'], undefined);
      }
      assert.equal(picture.headers['content-type'], 'image/png');
    });

    test('an SVG is sent so that a browser runs and loads nothing of it; one that is refused is not sent', async () => {
      const folder = await project();
      const draftAt = (file) => path.join(folder.cwd, DRAFTS, file);
      await writeFile(draftAt('signs/drawn.svg'), drawn(1));
      await writeFile(draftAt('signs/script.svg'), HARMFUL['a script'][0]);
      const { page } = await open(folder);
      const [{ status, headers, bytes }] = (await page.look('signs/drawn')).answers;
      assert.deepEqual([status, headers['content-type'], bytes], [200, 'image/svg+xml', drawn(1)]);
      const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";
      assert.equal(headers['content-security-policy'], policy);
      assert.deepEqual([headers['x-content-type-options'], headers['x-frame-options']], ['nosniff', 'DENY']);
      const { state, why, seal } = page.card('signs/script');
      assert.deepEqual([state, seal], ['refused', null]);
      assert.match(why, /it has a script \(line 3\)/);
    });
  });

  describe('the command', () => {
    test('Ctrl-C ends it without a list, with exit code 1', async () => {
      const folder = await project();
      const { review } = await open(folder);
      review.interrupt();
      const { code, stdout } = await review.ended();
      assert.equal(code, 1);
      assert.match(stdout, /The review ended\. No list was written\./);
      assert.equal(await folder.has(LIST), false);
      assert.deepEqual(site.writes(), []);
    });

    test('ends with the list also when the page is gone before the answer', async () => {
      const folder = await project();
      const { page, review } = await open(folder);
      await page.choose('signs/new');
      const { proposal, revision } = (await page.post('check')).json.state;
      const held = hold((request) => request.endsWith('/media.resolve'));
      const request = http.request(`${page.origin}/api/write`, { method: 'POST', headers: page.own, agent: false });
      request.on('error', () => undefined);
      request.end(JSON.stringify({ revision, proposal: proposal.id }));
      await held.heard;
      request.destroy();
      page.leave();
      held.release();
      const { code, stdout } = await review.ended();
      assert.equal(code, 0);
      assert.match(stdout, /To send it: foliwake asset send --list batch\.json/);
      assert.equal((await folder.list()).pictures.length, 1);
    });

    const BUSY = { error: { code: 'DOWNLOADS_BUSY', message: 'Later.', retryAfter: 600 } };
    // [what still runs, what the server does with it]
    const RUNNING = [
      ['a download that gets no answer', (request) => (request.includes('/media/items/') ? 'hold' : undefined)],
      [
        'a wait for a busy server',
        (request) => (request.includes('/media/items/') ? { status: 503, body: BUSY } : undefined),
      ],
      ['a question that gets no answer', (request) => (request.endsWith('/media.resolve') ? 'hold' : undefined)],
    ];
    for (const [what, answer] of RUNNING) {
      test(`Ctrl-C ends ${what} too`, async () => {
        const folder = await project();
        const { page, review } = await open(folder);
        await page.choose('signs/new');
        let hear;
        const heard = new Promise((resolve) => (hear = resolve));
        site.api.state.intercept = (request) => {
          const planned = answer(request);
          if (planned !== undefined) hear();
          return planned;
        };
        const { seal } = page.card('signs/arm');
        const asked = [page.get(`/files/${seal}/current`), page.post('check')];
        for (const each of asked) each.catch(() => undefined); // the review ends before it answers
        await within(heard, 'the request that is left open');
        const began = Date.now();
        review.interrupt();
        assert.equal((await review.ended()).code, 1);
        assert.ok(Date.now() - began < 5_000);
        assert.equal(await folder.has(LIST), false);
      });
    }

    test('a list that is there already is refused before anything is asked', async () => {
      const folder = await project();
      await folder.writeList('mine');
      const { code, stderr } = await folder.asset(['review', '--no-open']);
      assert.equal(code, 1);
      assert.match(stderr, /batch\.json exists and is not overwritten/);
      assert.deepEqual(site.api.state.requests, []);
    });

    test('without anything to review no page is served', async () => {
      put('signs/arm', [ONE]);
      const folder = await site.project({ 'signs/arm': ONE });
      const { code, stdout } = await folder.asset(['review', '--no-open']);
      assert.equal(code, 1);
      assert.match(stdout, /nothing to review/);
    });

    test('a port that is taken is told', async () => {
      const taken = http.createServer();
      await new Promise((resolve) => taken.listen(0, '127.0.0.1', resolve));
      try {
        const { port } = taken.address();
        const { code, stderr } = await (await project()).asset(['review', '--no-open', '--port', String(port)]);
        assert.equal(code, 2);
        assert.match(stderr, new RegExp(`Port ${port} cannot be used \\(EADDRINUSE\\)`));
      } finally {
        await new Promise((resolve) => taken.close(resolve));
      }
    });

    test('asks the server for a few pictures at a time, however many the page wants', async () => {
      const drafts = {};
      for (let at = 1; at <= 12; at += 1) {
        put(`signs/s${at}`, [png(100 + at)]);
        drafts[`signs/s${at}`] = png(200 + at);
      }
      const { page } = await open(await site.project(drafts));
      const held = hold((request) => request.includes('/media/items/'));
      const asking = page.state().cards.map(({ seal }) => page.get(`/files/${seal}/current`));
      await held.heard;
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(held.begun, 4);
      held.release();
      assert.ok((await Promise.all(asking)).every(({ status }) => status === 200));
      assert.equal(held.begun, 12);
    });

    test('--json answers with the list, its SHA-256 and the command', async () => {
      const { page, review } = await open(await project(), '--json');
      await page.choose('signs/new');
      const { command, digest } = (await page.write()).json.state.written;
      const { code, stdout } = await review.ended();
      assert.equal(code, 0);
      const { server: _server, ...report } = JSON.parse(stdout);
      assert.deepEqual(report, { site: 'docs', list: LIST, digest, command, pictures: 1 });
    });
  });
});

describe('a review with one new draft', () => {
  const entry = {
    name: 'a',
    sha256: sha256Of(ONE),
    bytes: 1,
    ext: 'png',
    replaces: null,
    title: null,
    alt: null,
    tags: [],
  };
  const LOOK = {
    prepared: {
      drafts: [{ name: 'a', file: 'a.png', state: 'new', says: '', command: null }],
      list: { pictures: [entry] },
      checked: [{ entry, state: 'new', notes: [], draft: { file: 'a.png', name: 'a', problem: null } }],
    },
    site: new Map(),
  };

  /** The draft is chosen; `ports` are those of the command, as far as the test needs others. */
  async function chosen(ports) {
    const plainPorts = {
      look: async () => LOOK,
      draftStates: () => new Map(),
      isStill: async () => true,
      write: async () => ({ file: LIST, digest: '', command: '', count: 1 }),
      explain: async (error) => String(error),
    };
    const session = new ReviewSession({ ...plainPorts, ...ports }, [], 50);
    await session.start();
    const [{ seal }] = session.state().cards;
    session.handOut(seal, 'draft');
    await session.decide(session.state().revision, { seal, decision: 'chosen', shown: ['draft'], severalPages: false });
    return { session, seal };
  }

  test('goes on when the last look gets no answer: nothing is lost, and it can be tried again', async () => {
    let isAnswering = true;
    const look = () => (isAnswering ? Promise.resolve(LOOK) : new Promise(() => undefined));
    const { session } = await chosen({ look });
    isAnswering = false;
    const asking = session.propose(session.state().revision);
    await assert.rejects(within(asking, 'the refusal'), { code: 'failed', message: /did not answer in time/ });
    await session.lookAgain();
    assert.match(session.state().problem, /did not answer in time/);
    assert.equal(session.state().cards[0].decision, 'chosen');
    isAnswering = true;
    await session.propose(session.state().revision);
    assert.equal(session.state().proposal.isWhole, true);
  });

  test('a file that changes while the list is written does not undo what the list says', async () => {
    let written;
    const write = () => new Promise((resolve) => (written = resolve));
    const { session, seal } = await chosen({ write });
    await session.propose(session.state().revision);
    const { revision, proposal } = session.state();
    const writing = session.write(revision, { proposal: proposal.id, allPages: false });
    while (written === undefined) await new Promise((resolve) => setImmediate(resolve));
    session.markOutdated(seal);
    written({ file: LIST, digest: '', command: '', count: 1 });
    await writing;
    assert.equal(session.state().cards[0].decision, 'chosen');
  });
});

test('only so many pictures are in memory at once, and a very large one alone', async () => {
  const room = new Room({ atOnce: 4, bytes: 100 });
  const [now, most] = [
    { files: 0, bytes: 0 },
    { files: 0, bytes: 0 },
  ];
  const use = (bytes) =>
    room.use(bytes, async () => {
      now.files += 1;
      now.bytes += bytes;
      if (bytes <= 100) assert.ok(now.bytes <= 100, `${now.bytes} bytes at once`);
      else assert.equal(now.files, 1);
      most.files = Math.max(most.files, now.files);
      most.bytes = Math.max(most.bytes, now.bytes);
      await new Promise((resolve) => setTimeout(resolve, 1));
      now.files -= 1;
      now.bytes -= bytes;
    });
  const sizes = Array.from({ length: 60 }, (_, at) => (at === 30 ? 500 : 5 + (at % 5) * 10));
  await Promise.all(sizes.map(use));
  assert.deepEqual([now, most.files, most.bytes], [{ files: 0, bytes: 0 }, 4, 500]);
  await assert.rejects(
    room.use(100, () => Promise.reject(new Error('no'))),
    /no/,
  );
  assert.equal(await room.use(100, async () => 'free again'), 'free again');
});

test('a configuration whose path begins with a dash is no flag in the printed command', () => {
  assert.match(sendCommand('list', 'a.json', { config: '--list' }), / --config \.\/--list$/);
});

test('the review ends some time after its page was closed, and not when it is loaded again', async () => {
  const times = { openMs: 60, closedMs: 60 };
  const ends = [];
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const never = new Presence(times, (why) => ends.push(why));
  never.start();
  await wait(120);
  assert.deepEqual(ends.splice(0), ['never-opened']);
  const presence = new Presence(times, (why) => ends.push(why));
  presence.start();
  presence.came();
  await wait(120);
  presence.left();
  presence.came(); // loaded again
  presence.came(); // a second tab
  presence.left();
  await wait(120);
  assert.deepEqual(ends, []);
  presence.left();
  await wait(120);
  assert.deepEqual(ends, ['closed']);
});

test('the type of a picture is what its first bytes say, and of an SVG its extension', () => {
  const box = (brands) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brands}`), Buffer.alloc(20)]);
  assert.equal(pictureTypeOf(ONE, 'png'), 'image/png');
  assert.equal(pictureTypeOf(JPG, 'png'), 'image/jpeg');
  assert.equal(pictureTypeOf(Buffer.from('GIF89a…'), 'png'), 'image/gif');
  assert.equal(pictureTypeOf(Buffer.from('RIFF\x01\x02\x03\x04WEBPVP8 ', 'latin1'), 'png'), 'image/webp');
  assert.equal(pictureTypeOf(box('avif\0\0\0\0'), 'png'), 'image/avif');
  assert.equal(pictureTypeOf(box('mif1\0\0\0\0avif'), 'png'), 'image/avif');
  for (const other of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<!doctype html>', '', 'ftyp']) {
    assert.equal(pictureTypeOf(Buffer.from(other), 'png'), null, other);
  }
  assert.equal(pictureTypeOf(Buffer.from('<svg/>'), 'svg'), 'image/svg+xml');
  assert.equal(pictureTypeOf(box('mp42\0\0\0\0isom'), 'png'), null);
});
