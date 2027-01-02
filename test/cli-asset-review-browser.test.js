// The page of `foliwake asset review` in a real browser (system Chrome through playwright-core), with as many drafts as
// a person looks at in one go: by keys alone from the first draft to the written list, and what must not happen on the
// way. Without Chrome these tests are skipped, but never in CI.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';

import { DRAFTS, batchSite, fileOf } from './helpers/batch-project.js';
import { launchBrowser } from './helpers/browser.js';
import { sha256Of } from './helpers/fake-files-api.js';
import { drawing, png } from './helpers/pictures.js';
import { startReview } from './helpers/review-page.js';
import { drawn } from './helpers/svg.js';

const COUNT = 60;
const WAIT = { timeout: 15_000 };

/** A small picture that is another one for each number. */
const plain = (number, width = 48, height = 32) => drawing(width, height, (x, y) => [number * 4, x * 5, y * 7]);

const nameOf = (at) => `signs/sign-${String(at).padStart(2, '0')}`;

async function chromeOrNull() {
  try {
    return await launchBrowser();
  } catch (error) {
    if (process.env.CI) throw error;
    return null;
  }
}

describe('the page of foliwake asset review', { timeout: 280_000 }, () => {
  let browser;
  let site;
  const open = [];
  before(async () => {
    browser = await chromeOrNull();
    site = await batchSite();
  });
  after(async () => {
    await browser?.close();
    await site?.close();
  });
  beforeEach((context) => {
    if (browser === null) context.skip('there is no Google Chrome on this computer');
    site.reset();
  });
  afterEach(async () => {
    for (const { context, review } of open.splice(0)) {
      await context?.close();
      await review.stop();
    }
  });

  function put(name, bytes, pages = []) {
    site.api.state.stored.set(`${sha256Of(bytes)}.png`, bytes);
    site.catalog.put(name, [{ ...fileOf(bytes), bytes: bytes.length }]);
    site.catalog.shown[name] = pages;
  }

  /** Opens the review of these drafts, or of a project that is there, and writes down what the browser asked for and complained about. */
  async function openPage(drafts, options = {}) {
    const folder = drafts.cwd === undefined ? await site.project(drafts) : drafts;
    const started = { review: await startReview(folder) };
    open.push(started);
    started.context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
    const page = await started.context.newPage();
    const [requests, problems] = [[], []];
    page.on('request', (request) => requests.push(request.url()));
    page.on('pageerror', (error) => problems.push(String(error)));
    page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
    await page.goto(await started.review.address());
    await page.waitForSelector('.card', WAIT);
    return { ...started, folder, page, requests, problems };
  }

  const title = (page) => page.textContent('h1');
  const canChoose = (page) => page.waitForSelector('.choose:not(:disabled)', WAIT);
  const countOf = async (page, group) => {
    const text = await page.textContent(`[data-group="${group}"]`);
    return Number(/\((\d+)\)/.exec(text)[1]);
  };

  async function startLooking(page) {
    await page.click('text=Start looking');
    await canChoose(page);
  }

  /** Presses a key once the draft may be decided, and waits for the next one. */
  async function press(page, key) {
    await canChoose(page);
    const before = await title(page);
    await page.keyboard.press(key);
    await page.waitForFunction((last) => document.querySelector('h1').textContent !== last, before, WAIT);
  }

  test('sixty drafts by keys alone: each decision leads on, undo leads back, the list has the chosen', async () => {
    const drafts = {};
    for (let at = 1; at <= COUNT; at += 1) {
      drafts[nameOf(at)] = plain(at);
      if (at % 2 === 0) put(nameOf(at), plain(at, 32, 32), [{ id: `page-${at}`, live: true }]);
    }
    const { page, review, folder, requests, problems } = await openPage(drafts);
    assert.equal(await countOf(page, 'undecided'), COUNT);
    requests.length = 0;
    await startLooking(page);
    const asked = new Set(requests.filter((url) => url.includes('/files/')));
    assert.ok(asked.size <= 8, `only what comes next is loaded ahead, not ${asked.size} files`);

    const left = [];
    for (let at = 1; at <= COUNT; at += 1) {
      assert.equal(await title(page), nameOf(at));
      const key = at % 5 === 0 ? 'x' : 'c';
      if (key === 'x') left.push(nameOf(at));
      await press(page, key);
      if (at !== 10) continue;
      await page.keyboard.press('u');
      await page.waitForFunction((name) => document.querySelector('h1').textContent === name, nameOf(at), WAIT);
      await press(page, key);
    }
    await page.waitForSelector('.gallery', WAIT);
    assert.match(await title(page), /^Write the list of 48 drafts\?/);
    await page.locator('button', { hasText: 'Write the list' }).press('Enter');
    await page.waitForSelector('.command', WAIT);
    const command = await page.textContent('.command code');
    const { code, stdout } = await review.ended();
    assert.equal(code, 0);
    assert.ok(stdout.includes(command));
    const names = (await folder.list()).pictures.map(({ name }) => name);
    assert.equal(names.length, COUNT - left.length);
    assert.ok(left.every((name) => !names.includes(name)));
    assert.deepEqual(site.writes(), []);
    const { origin } = new URL(page.url());
    assert.ok(
      requests.every((url) => url.startsWith(origin)),
      'nothing is asked elsewhere',
    );
    assert.deepEqual(problems, []);
  });

  test('both sides are shown, with a note when the shape differs; several pages are asked for', async () => {
    const pages = [
      { id: 'a', live: true },
      { id: 'b', live: true },
    ];
    put('signs/arm', plain(1, 32, 32), pages);
    const { page } = await openPage({ 'signs/arm': plain(2) });
    await startLooking(page);
    const sides = await page.$$eval('.pane img', (images) => images.map(({ naturalWidth }) => naturalWidth));
    assert.deepEqual(sides, [32, 48], 'the current version, then the draft');
    assert.match(await page.textContent('.notes'), /Another shape than the current version/);
    await page.keyboard.press('c');
    await page.waitForSelector('dialog[open]', WAIT);
    assert.match(await page.textContent('dialog'), /Used on 2 pages/);
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog[open]', { ...WAIT, state: 'detached' });
    assert.equal(await page.textContent('.mark'), 'Undecided');
    await page.keyboard.press('c');
    await page.waitForSelector('dialog[open]', WAIT);
    await page.keyboard.press('Enter');
    await page.waitForSelector('main.finish', WAIT);
  });

  test('the large view waits for its own picture, also for a draft that was seen in the overview', async () => {
    const { page } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    await page.waitForSelector('.card button:not(:disabled) >> text=Choose', WAIT);
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route('**/files/**', (route) => held.then(() => route.continue()));
    await page.click('text=Start looking');
    await page.waitForSelector('text=Loading…', WAIT);
    await page.keyboard.press('c');
    assert.equal(await page.isDisabled('.choose'), true);
    release();
    await canChoose(page);
    assert.deepEqual([await title(page), await page.textContent('.mark')], ['signs/a', 'Undecided']);
  });

  test('a header that shows it is asked for too, in a dialog with a name', async () => {
    put('signs/arm', plain(1), [{ id: 'a', live: true, shared: 'header' }]);
    const { page } = await openPage({ 'signs/arm': plain(2, 96, 64) });
    await startLooking(page);
    assert.match(await page.textContent('.notes'), /More pixels than the current version/);
    await page.keyboard.press('c');
    const dialog = page.getByRole('dialog', { name: 'Used on 1 page' });
    await dialog.waitFor(WAIT);
    assert.match(await dialog.textContent(), /the site's header, which other pages show/);
    await page.keyboard.press('Enter');
    await page.waitForSelector('text=in a header or footer, and replaced wherever it is shown', WAIT);
  });

  test('a card can be chosen once it was in sight, not when it is only loaded', async () => {
    const drafts = Object.fromEntries([1, 2, 3, 4, 5].map((at) => [nameOf(at), plain(at)]));
    const { page } = await openPage(drafts, { viewport: { width: 400, height: 600 } });
    const card = (at) => page.locator('.card').nth(at);
    const choose = (at) => card(at).getByRole('button', { name: 'Choose' });
    await page.waitForFunction(() => document.querySelectorAll('.card')[1].querySelector('img')?.complete, null, WAIT);
    await page.waitForTimeout(300);
    const { top } = await card(1).evaluate((element) => element.getBoundingClientRect());
    assert.ok(top > 500, 'the second card is below the window');
    assert.equal(await choose(1).isDisabled(), true);
    await card(1).scrollIntoViewIfNeeded();
    await card(1).locator('.choose, button:not(:disabled)', { hasText: 'Choose' }).waitFor(WAIT);
    await choose(1).click();
    await page.waitForSelector('.card[data-decision="chosen"]', WAIT);
    // What this view showed does not count in the next one.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.goto(`${new URL(page.url()).origin}/#finish`);
    await page.waitForSelector('main.finish', WAIT);
    await page.evaluate(() => (location.hash = '#'));
    await page.waitForFunction(() => document.querySelectorAll('.card')[1]?.querySelector('img')?.complete, null, WAIT);
    await page.waitForTimeout(300);
    assert.equal(await choose(1).isDisabled(), true);
  });

  test('a card that leaves the open group hands the focus to the next one', async () => {
    const { page } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    await page.click('[data-group="undecided"]');
    await page.getByRole('button', { name: 'Leave out signs/a' }).click();
    await page.waitForSelector('.card[data-decision="left"][hidden]', { ...WAIT, state: 'attached' });
    const label = () => document.activeElement.getAttribute('aria-label');
    assert.equal(await page.evaluate(label), 'Look at signs/b');
    await page.getByRole('button', { name: 'Leave out signs/b' }).click();
    await page.waitForSelector('text=None.', WAIT);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.group), 'undecided');
  });

  test('nobody gets past words that are being saved, and none are lost when they are refused', async () => {
    const { page } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    await startLooking(page);
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route('**/api/words', (route) => held.then(() => route.continue()));
    const tooLong = 'x'.repeat(2001);
    const saving = page.waitForRequest('**/api/words', WAIT);
    await page.getByLabel('Title').fill(tooLong);
    await saving;
    const ways = [
      () => page.click('[aria-label="Next draft"]'),
      () => page.click('.leave'),
      () => page.click('nav >> text=Finish'),
      () => page.click('nav >> text=Overview'),
    ];
    for (const go of ways) {
      await go();
      assert.equal(await title(page), 'signs/a');
    }
    release();
    await page.waitForSelector('#banner:not([hidden])', WAIT);
    await page.waitForTimeout(300);
    assert.match(await page.textContent('#banner'), /title has 2001 characters/);
    for (const go of ways) {
      await go();
      await page.waitForTimeout(100);
      assert.equal(await title(page), 'signs/a');
    }
    assert.equal(await page.inputValue('.words input'), tooLong);
    assert.equal(await page.textContent('.mark'), 'Undecided');
    await page.getByLabel('Title').fill('Short');
    await page.click('nav >> text=Overview');
    await page.waitForSelector('main.overview', WAIT);
  });

  /** Holds the requests of the page for this address until `release()`; `begun` settles with the first. */
  async function holdRequests(page, address) {
    let release;
    const released = new Promise((resolve) => (release = resolve));
    const begun = page.waitForRequest(address, WAIT);
    await page.route(address, (route) => released.then(() => route.continue()));
    return { begun, release };
  }

  const isAt = (page, name) =>
    page.waitForFunction((wanted) => document.querySelector('h1').textContent === wanted, name, WAIT);
  const titleField = (page) => page.getByLabel('Title');

  test('what is typed while a save runs is saved for its own picture before the next one opens', async () => {
    const { page } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    await startLooking(page);
    const save = await holdRequests(page, '**/api/words');
    await titleField(page).fill('One');
    await page.evaluate(() => document.querySelector('[aria-label="Next draft"]').click()); // the field keeps the focus
    await save.begun;
    await titleField(page).pressSequentially(' two'); // while the save that Next waits for is under way
    assert.equal(await title(page), 'signs/a');
    save.release();
    await isAt(page, 'signs/b');
    await page.waitForTimeout(1_000); // longer than words wait to be saved
    await page.reload();
    await canChoose(page);
    assert.deepEqual([await title(page), await titleField(page).inputValue()], ['signs/b', '']);
    await page.click('[aria-label="Previous draft"]');
    await isAt(page, 'signs/a');
    assert.equal(await titleField(page).inputValue(), 'One two');
  });

  /** Types a title without a `change` event: Chrome has one when a field goes away, and saves by it; others have not. */
  const typeUnnoticed = (page, text) =>
    titleField(page).evaluate((field, typed) => {
      field.value = typed;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }, text);

  /** Reads the page again, opens the draft beside, and answers its title as it was saved. */
  async function savedTitleOf(page, name, way) {
    await page.reload();
    await canChoose(page);
    await page.click(`[aria-label="${way}"]`);
    await isAt(page, name);
    return titleField(page).inputValue();
  }

  test('what is typed while a choice is under way is saved before the next one opens', async () => {
    const { page } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    await startLooking(page);
    const choice = await holdRequests(page, '**/api/decide');
    await page.keyboard.press('c');
    await choice.begun;
    await typeUnnoticed(page, 'Typed late');
    choice.release();
    await isAt(page, 'signs/b');
    assert.equal(await titleField(page).inputValue(), '');
    assert.equal(await savedTitleOf(page, 'signs/a', 'Previous draft'), 'Typed late');
  });

  test('what is typed while an undo is under way is saved before the other one opens', async () => {
    const { page } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    await startLooking(page);
    await press(page, 'c');
    const undo = await holdRequests(page, '**/api/undo');
    await page.keyboard.press('u');
    await undo.begun;
    await typeUnnoticed(page, 'Typed late');
    undo.release();
    await isAt(page, 'signs/a');
    assert.equal(await titleField(page).inputValue(), '');
    assert.equal(await savedTitleOf(page, 'signs/b', 'Next draft'), 'Typed late');
  });

  test('a file that changed and cannot be read again can be tried again, and what was typed stays', async () => {
    const { page, folder } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    await startLooking(page);
    site.catalog.intercept = () => ({ code: 'MEDIA_UNAVAILABLE', message: 'The catalog is away.' });
    await titleField(page).fill('Typed');
    await folder.write('signs/a', plain(3, 64, 32));
    const again = page.getByRole('button', { name: 'Read it again' });
    await again.waitFor(WAIT);
    await titleField(page).fill('Typed before it was read');
    await page.click('[aria-label="Next draft"]');
    await page.waitForTimeout(500);
    assert.equal(await title(page), 'signs/a', 'what cannot be saved is not left behind');
    site.catalog.intercept = () => undefined;
    await again.click();
    await page.waitForFunction(() => document.querySelector('.pane img')?.naturalWidth === 64, null, WAIT);
    assert.equal(await titleField(page).inputValue(), 'Typed before it was read');
    await page.click('[aria-label="Next draft"]');
    await isAt(page, 'signs/b');
    assert.equal(await savedTitleOf(page, 'signs/a', 'Previous draft'), 'Typed before it was read');
  });

  test('an undo that waited behind a refused check undoes nothing of another window', async () => {
    const { page, context } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2), 'signs/c': plain(3) });
    const second = await context.newPage();
    await second.goto(page.url());
    await startLooking(page);
    await press(page, 'c');
    await press(page, 'c');
    const check = await holdRequests(page, '**/api/check');
    await page.click('nav >> text=Finish');
    await check.begun;
    await page.keyboard.press('u');
    await second.waitForSelector('.card[data-decision="chosen"] >> nth=1', WAIT);
    await second.getByRole('button', { name: 'Leave out signs/b' }).click();
    await second.waitForSelector('.card[data-decision="left"]', WAIT);
    await page.waitForFunction(() => document.querySelector('.counts').textContent.includes('1 left out'), null, WAIT);
    const checked = page.waitForResponse('**/api/check', WAIT);
    check.release();
    await checked;
    await page.waitForTimeout(800); // for whatever waited behind it
    const decisions = await second.$$eval('.card', (cards) => cards.map(({ dataset }) => dataset.decision));
    assert.deepEqual(decisions, ['chosen', 'left', 'none']);
    assert.match(await page.textContent('#banner'), /Something changed/);
  });

  test('an undo right after a decision of this page still undoes it, and not the one before', async () => {
    const { page } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2), 'signs/c': plain(3) });
    await startLooking(page);
    await press(page, 'x');
    const save = await holdRequests(page, '**/api/words');
    await titleField(page).fill('One');
    await page.click('.leave');
    await save.begun;
    await page.keyboard.press('u');
    save.release();
    const isUndone = () => document.querySelector('#said').textContent.startsWith('Undone for signs/b');
    await page.waitForFunction(isUndone, null, WAIT);
    await isAt(page, 'signs/b');
    assert.equal(await page.textContent('.mark'), 'Undecided');
    assert.match(await page.textContent('.counts'), /1 left out/);
    assert.equal(await page.isHidden('#banner'), true);
  });

  for (const [choice, kept] of [
    ['Save mine', 'Mine'],
    ['Take theirs', 'Theirs'],
  ]) {
    test(`after a conflict of words nothing is saved until the person chooses: ${choice}`, async () => {
      const { page, context } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
      await startLooking(page);
      const second = await context.newPage();
      await second.goto(page.url());
      await canChoose(second);
      await titleField(second).fill('Theirs');
      await titleField(page).fill('Mine');
      await titleField(second).dispatchEvent('change');
      await second.waitForFunction(() => document.querySelector('#banner').hidden, null, WAIT);
      // Leaving the field and pressing Next come at once: the second must not get through since the first one failed.
      const leaveFieldAndGoOn = () =>
        page.evaluate(() => {
          document.querySelector('.words input').dispatchEvent(new Event('change', { bubbles: true }));
          document.querySelector('[aria-label="Next draft"]').click();
        });
      await page.waitForTimeout(300); // the words of the other window are here
      for (let time = 0; time < 2; time += 1) {
        await leaveFieldAndGoOn();
        await page.waitForTimeout(500);
        assert.equal(await titleField(second).inputValue(), 'Theirs', 'their words were overwritten');
        assert.equal(await title(page), 'signs/a');
        assert.equal(await titleField(page).inputValue(), 'Mine');
        assert.match(await page.textContent('.conflict'), /Theirs/);
      }
      await page.getByRole('button', { name: choice }).click();
      for (const tab of [page, second]) {
        const has = (wanted) => document.querySelector('.words input').value === wanted;
        await tab.waitForFunction(has, kept, WAIT);
      }
      await page.click('[aria-label="Next draft"]');
      await isAt(page, 'signs/b');
    });
  }

  test('a conflict of words is still open when the other window takes its words back', async () => {
    const { page, context } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    await startLooking(page);
    const second = await context.newPage();
    await second.goto(page.url());
    await canChoose(second);
    const saveThere = async () => {
      const saved = second.waitForResponse('**/api/words', WAIT);
      await titleField(second).dispatchEvent('change');
      await saved;
    };
    await titleField(second).fill('Theirs');
    await titleField(page).fill('Mine');
    await saveThere();
    await page.waitForSelector('.conflict >> text=Theirs', WAIT);
    await titleField(second).fill('');
    await saveThere();
    await page.waitForFunction(() => !document.querySelector('.conflict').textContent.includes('Theirs'), null, WAIT);
    await page.click('[aria-label="Next draft"]');
    await page.waitForTimeout(1_000); // longer than words wait to be saved
    assert.equal(await title(page), 'signs/a');
    assert.equal(await titleField(second).inputValue(), '', 'their words were overwritten');
    await page.getByRole('button', { name: 'Save mine' }).click();
    await second.waitForFunction(() => document.querySelector('.words input').value === 'Mine', null, WAIT);
    await page.click('[aria-label="Next draft"]');
    await isAt(page, 'signs/b');
  });

  test('a tall picture can be chosen in a narrow window, below a line on top that wraps', async () => {
    const { page } = await openPage({ 'signs/a': plain(1, 60, 2400) }, { viewport: { width: 380, height: 500 } });
    const { height } = await page.$eval('#top', (element) => element.getBoundingClientRect());
    assert.ok(height > 70, 'the line on top wraps');
    await startLooking(page);
  });

  test('words of another window are not overwritten unseen', async () => {
    const { page, context } = await openPage({ 'signs/a': plain(1) });
    await startLooking(page);
    const second = await context.newPage();
    await second.goto(page.url());
    await canChoose(second);
    const [mine, other] = [page, second].map((tab) => tab.getByLabel('Title'));
    await other.fill('Theirs');
    await other.blur();
    const isShown = () => document.querySelector('.words input').value === 'Theirs';
    await page.waitForFunction(isShown, null, WAIT);
    await page.route('**/api/words', (route) => route.continue());
    await mine.fill('Mine');
    await mine.blur();
    await second.waitForFunction(() => document.querySelector('.words input').value === 'Mine', null, WAIT);
  });

  test('a file that cannot be decoded can be left out, and not chosen', async () => {
    const broken = Buffer.concat([png(1).subarray(0, 8), Buffer.from('no picture at all')]);
    const { page } = await openPage({ 'signs/broken': broken });
    await page.waitForSelector('.card .nothing', WAIT);
    assert.equal(await page.isDisabled('text=Choose'), true);
    await page.click('text=Start looking');
    await page.waitForSelector('text=It cannot be shown', WAIT);
    assert.equal(await page.isDisabled('.choose'), true);
    await page.keyboard.press('c');
    await page.keyboard.press('x');
    await page.waitForSelector('text=Nothing is chosen yet', WAIT);
  });

  test('a drawing is shown and chosen as any picture, and its pixels are not counted', async () => {
    put('signs/stop', plain(1, 400, 200), [{ id: 'a', live: true }]);
    const folder = await site.project({ 'signs/other': plain(2) });
    await writeFile(path.join(folder.cwd, DRAFTS, 'signs/stop.svg'), drawn(1));
    const { page, problems } = await openPage(folder);
    await startLooking(page);
    await press(page, 'c');
    await canChoose(page);
    assert.equal(await title(page), 'signs/stop');
    const sizes = await page.$$eval('.pane img', (images) => images.map(({ naturalWidth: width }) => width > 0));
    assert.deepEqual(sizes, [true, true]);
    assert.doesNotMatch(await page.textContent('.notes'), /pixels|shape/);
    await page.keyboard.press('c');
    await page.waitForSelector('.gallery', WAIT);
    assert.match(await title(page), /^Write the list of 2 drafts\?/);
    assert.deepEqual(problems, []);
  });

  test('a draft that changes is undecided again in every tab, and shown anew', async () => {
    const { page, context, folder } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    const second = await context.newPage();
    await second.goto(page.url());
    await startLooking(page);
    await press(page, 'c');
    await second.waitForSelector('.card[data-decision="chosen"]', WAIT);
    await folder.write('signs/a', plain(3, 64, 32));
    for (const tab of [page, second]) {
      await tab.waitForFunction(() => document.querySelector('.counts').textContent.startsWith('2 left'), null, WAIT);
    }
    await second.waitForSelector('text=Changed, look again', WAIT);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('.pane img')?.naturalWidth === 64, null, WAIT);
    assert.match(await page.textContent('.notes'), /It changed since you last saw it/);
  });

  test('the last step loads its pictures as they come into sight', async () => {
    const drafts = Object.fromEntries(Array.from({ length: 40 }, (_, at) => [nameOf(at + 1), plain(at + 1)]));
    const { page, requests } = await openPage(drafts, { viewport: { width: 1000, height: 400 } });
    await startLooking(page);
    for (let at = 1; at <= 40; at += 1) await press(page, 'c');
    await page.waitForSelector('.gallery', WAIT);
    requests.length = 0;
    await page.reload();
    await page.waitForSelector('.gallery img', WAIT);
    await page.waitForTimeout(500);
    const asked = () => requests.filter((url) => url.includes('/files/')).length;
    assert.ok(asked() < 35, `${asked()} pictures of 40 were loaded at once`);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForFunction(() => document.querySelectorAll('.gallery img').length === 40, null, WAIT);
  });

  test('the dark scheme is dark, and its texts can be read', async () => {
    const { page } = await openPage({ 'signs/a': plain(1) }, { colorScheme: 'dark' });
    await startLooking(page);
    /** The contrast of the text of an element to its background, as WCAG 2 counts it. */
    const contrastOf = (selector) =>
      page.$eval(selector, (element) => {
        const canvas = document.createElement('canvas').getContext('2d');
        const lightOf = (color) => {
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
          const parts = [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map((part) => part / 255);
          const [red, green, blue] = parts.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
          return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        };
        let under = element;
        while (getComputedStyle(under).backgroundColor === 'rgba(0, 0, 0, 0)') under = under.parentElement;
        const lights = [getComputedStyle(element).color, getComputedStyle(under).backgroundColor].map(lightOf);
        return { back: lights[1], contrast: (Math.max(...lights) + 0.05) / (Math.min(...lights) + 0.05) };
      });
    assert.ok((await contrastOf('aside h1')).back < 0.05);
    for (const selector of ['aside h1', '.position', '.choose', '.leave', '.facts', '.top strong', '.top a.main']) {
      const { contrast } = await contrastOf(selector);
      assert.ok(contrast >= 4.5, `${selector}: ${contrast.toFixed(1)}`);
    }
  });

  test('a letter in a field is a letter, and the words get into the list', async () => {
    const { page, review, folder } = await openPage({ 'signs/a': plain(1), 'signs/b': plain(2) });
    await startLooking(page);
    await page.getByLabel('Title').pressSequentially('cx u');
    await page.getByLabel('Alt text', { exact: false }).first().pressSequentially('A sign');
    await page.getByLabel('Tags').pressSequentially('course, summer');
    assert.equal(await title(page), 'signs/a');
    await page.click('.choose');
    await page.waitForFunction(() => document.querySelector('h1').textContent === 'signs/b', null, WAIT);
    await page.click('text=Finish');
    await page.click('button:has-text("Write the list")');
    await review.ended();
    const [{ title: given, alt, tags }] = (await folder.list()).pictures;
    assert.deepEqual({ given, alt, tags }, { given: 'cx u', alt: 'A sign', tags: ['course', 'summer'] });
  });

  test('texts of the site are text: no markup of theirs becomes part of the page', async () => {
    const markup = '<img src="https://evil.example/x.png" onerror="window.bad = true">';
    const link = 'javascript:window.bad = true';
    const shown = [{ id: 'a', title: markup, live: true, liveAs: { link }, preview: true }];
    put('signs/arm', plain(1), shown);
    Object.assign(site.catalog.find('signs/arm'), { title: markup, alt: markup, tags: [markup] });
    const { page, requests, problems } = await openPage({ 'signs/arm': plain(2) });
    await startLooking(page);
    assert.ok((await page.textContent('aside')).includes(markup));
    assert.equal(await page.locator('aside img').count(), 0);
    assert.equal(await page.locator('aside a').count(), 0, 'only an address of the web is a link');
    assert.equal(await page.evaluate(() => window.bad), undefined);
    assert.ok(!requests.some((url) => url.includes('evil.example')));
    assert.deepEqual(problems, []);
  });

  test('when not every page is known the list waits for a consent of its own', async () => {
    put('signs/arm', plain(1), [{ id: 'a', live: true }]);
    const folder = await site.project({ 'signs/arm': plain(2) });
    folder.work(null); // no engine: the working files are not read
    const started = { review: await startReview(folder), context: await browser.newContext() };
    open.push(started);
    const page = await started.context.newPage();
    await page.goto(await started.review.address());
    await startLooking(page);
    await page.keyboard.press('c');
    const write = page.locator('button', { hasText: 'Write the list' });
    await write.waitFor(WAIT);
    assert.equal(await write.isDisabled(), true);
    await page.getByLabel('Replace them although not every page is known').check();
    await write.click();
    await page.waitForSelector('.command', WAIT);
    assert.match(await page.textContent('.command code'), / --all-pages /);
    assert.equal((await started.review.ended()).code, 0);
  });

  test('the actual pixels of both sides move together, and the buttons stay in sight', async () => {
    put('signs/arm', plain(1, 2400, 1600));
    const { page } = await openPage({ 'signs/arm': plain(2, 2400, 1600) });
    await startLooking(page);
    await page.keyboard.press('z');
    const frames = page.locator('.frame');
    assert.equal(await frames.first().evaluate(({ scrollWidth }) => scrollWidth), 2400);
    await frames.first().hover();
    await page.mouse.wheel(300, 200);
    const placeOf = (frame) => frame.evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop].map(Math.round));
    await page.waitForTimeout(300);
    assert.deepEqual(await placeOf(frames.last()), await placeOf(frames.first()));
    assert.ok(await page.locator('.choose').evaluate((button) => button.getBoundingClientRect().bottom <= innerHeight));
  });
});
