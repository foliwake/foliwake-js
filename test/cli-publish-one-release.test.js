// `foliwake publish --with-code`: new site code and the pages of the preview go live as one release, which one
// `release rollback` undoes. Nothing goes live when a step fails, and no page goes live that was not listed.
// Against a fake core that keeps the chain of live releases (helpers/fake-release-core.js).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { publishProject } from '../packages/cli/dist/project-publish.js';
import { codeQuestion } from '../packages/cli/dist/publish-code.js';
import {
  COMMIT,
  FIRST_LIVE,
  NEW_CODE,
  OLD_CODE,
  REVIEWED,
  SITE,
  fakeReleaseCore,
} from './helpers/fake-release-core.js';

const SERVER = 'http://127.0.0.1:9';
const LIVE = { home: 'old home', notes: 'old notes' };
const RELEASE_STEPS = ['migration.prepare', 'migration.commit', 'channels.preview'];
const EDITED = { home: 'new home', notes: 'old notes', two: 'a new page' };

describe('publish with new site code', () => {
  let root;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-one-release-'));
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** A linked folder whose last preview is the reviewed one, with a file for each page. */
  async function linkedFolder() {
    const cwd = await mkdtemp(path.join(root, 'site-'));
    const write = (name, value) => writeFile(path.join(cwd, '.foliwake', name), JSON.stringify(value));
    await mkdir(path.join(cwd, '.foliwake'));
    await mkdir(path.join(cwd, 'content'));
    await write('connection.json', { server: SERVER, site: SITE, org: 'acme-org' });
    await write('last-preview.json', { server: SERVER, site: SITE, siteRelease: REVIEWED, commit: COMMIT, at: '' });
    for (const id of ['home', 'notes', 'two'])
      await writeFile(path.join(cwd, 'content', `${id}.md`), `---\nid: ${id}\n---\n\n# ${id}\n`);
    return cwd;
  }

  async function publish(fake, options = {}) {
    const { paths = [], yes = true, withCode = true, answer = null, expect, cwd = await linkedFolder() } = options;
    const out = [];
    const err = [];
    const questions = [];
    const ask = async (question) => {
      questions.push(question);
      return answer;
    };
    const io = { out: (text = '') => out.push(text), err: (text = '') => err.push(text), callerFor: () => fake.core };
    const confirm = answer === null ? null : ask;
    const outcome = await publishProject({ cwd, env: {}, paths, expect, yes, withCode, confirm }, io);
    return { outcome, out: out.join('\n'), err: err.join('\n'), questions, cwd };
  }

  const lastPreview = async (cwd) =>
    JSON.parse(await readFile(path.join(cwd, '.foliwake', 'last-preview.json'), 'utf8')).siteRelease;

  const assertLiveUnchanged = (fake, run) => {
    assert.equal(run.outcome.exit, 1, run.out);
    assert.equal(fake.site.live.id, FIRST_LIVE);
    assert.match(run.err, /Neither the code nor the pages went live/);
    assert.equal(run.outcome.code, null);
    assert.deepEqual(run.outcome.pages, []);
    assert.equal(run.outcome.siteRelease, null);
  };

  /**
   * After a refusal the folder still expects the preview that was reviewed, so publishing again is refused until
   * `foliwake preview` made a new one; then it publishes.
   */
  async function assertNeedsReview(fake, cwd) {
    assert.equal(await lastPreview(cwd), REVIEWED);
    const before = fake.writes().length;
    const again = await publish(fake, { cwd });
    assert.equal(again.outcome.exit, 1, again.out);
    assert.match(again.err, /The preview changed since/);
    assert.equal(fake.writes().length, before, 'nothing was sent');

    const reviewed = { server: SERVER, site: SITE, siteRelease: fake.site.preview.id, commit: COMMIT, at: '' };
    await writeFile(path.join(cwd, '.foliwake', 'last-preview.json'), JSON.stringify(reviewed));
    const after = await publish(fake, { cwd });
    assert.equal(after.outcome.exit, 0, after.err);
    assert.deepEqual(fake.site.live.pages, fake.site.sources);
  }

  test('code and pages are one live release, and one rollback takes back both', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    const run = await publish(fake);
    assert.equal(run.outcome.exit, 0, run.err);
    assert.equal(fake.site.chain.length, 2, 'one new live release');
    assert.equal(fake.site.live.parent, FIRST_LIVE);
    assert.equal(fake.site.live.code, NEW_CODE);
    assert.deepEqual(fake.site.live.pages, EDITED);
    assert.equal(run.outcome.siteRelease, fake.site.live.id);
    assert.equal(run.outcome.code, NEW_CODE);
    assert.match(run.out, /with the new code: live is release 2/);

    fake.site.rollback();
    assert.equal(fake.site.live.code, OLD_CODE);
    assert.deepEqual(fake.site.live.pages, LIVE);
  });

  test('the server gets the reviewed code, its commit and the new pages, then exactly the prepared pair', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    const run = await publish(fake);
    assert.deepEqual(fake.writes(), RELEASE_STEPS);
    assert.deepEqual(fake.inputOf('migration.prepare'), {
      site: SITE,
      code: NEW_CODE,
      add: ['two'],
      sourceRevision: COMMIT,
    });
    const prepared = fake.firstResult().siteRelease;
    assert.deepEqual(fake.inputOf('migration.commit'), { site: SITE, expect: { preview: prepared, code: NEW_CODE } });
  });

  test('then the preview is built again on the live code, so a rollback leaves no code waiting in it', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    const run = await publish(fake);
    assert.equal(fake.site.preview.migration, undefined);
    assert.deepEqual(fake.site.preview.content, EDITED);
    assert.equal(await lastPreview(run.cwd), REVIEWED, 'built for the server, reviewed by nobody');
    assert.match(run.out, /The next change needs a new `foliwake preview`/);
  });

  test('sources that moved during the release: the next publish does not take their edits', async () => {
    const move = (site) => {
      site.snapshot = 'ss_9';
      site.sources.notes = 'edited by another author';
    };
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, after: { 'migration.commit': move } });
    const run = await publish(fake);
    assert.equal(run.outcome.exit, 0, run.err);
    assert.equal(fake.site.live.pages.notes, LIVE.notes);
    assert.equal(fake.site.preview.content.notes, 'edited by another author');
    const again = await publish(fake, { cwd: run.cwd });
    assert.equal(again.outcome.exit, 1);
    assert.match(again.err, /The preview changed since/);
    assert.equal(fake.site.live.pages.notes, LIVE.notes);
  });

  test('a preview that cannot be built again is a note: the release stands', async () => {
    const fail = { 'channels.preview': 'PREVIEW_FAILED' };
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, fail });
    const run = await publish(fake);
    assert.equal(run.outcome.exit, 0);
    assert.equal(run.outcome.siteRelease, fake.site.live.id);
    assert.match(run.err, /The release is live, but the preview was not built again \(PREVIEW_FAILED/);
  });

  test('yes in a terminal: one question for code and pages', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    const run = await publish(fake, { yes: false, withCode: false, answer: true });
    assert.equal(run.outcome.exit, 0, run.err);
    assert.deepEqual(run.questions, [codeQuestion(3)]);
    assert.equal(fake.site.chain.length, 2);
  });

  test('no in a terminal: nothing happens, and the commands to do it by hand are printed', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    const run = await publish(fake, { yes: false, withCode: false, answer: false });
    assert.equal(run.outcome.exit, 0);
    assert.deepEqual(fake.writes(), []);
    assert.match(run.out, /Nothing was published/);
    assert.match(run.out, new RegExp(`migration prepare ${NEW_CODE} --add two `));
    assert.equal(run.outcome.code, null);
  });

  test('--yes without --with-code is refused before anything changes', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    const run = await publish(fake, { withCode: false });
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), []);
    assert.match(run.err, /--yes --with-code/);
  });

  test('a refused publication of pages on live code is worded "Publishing … failed"', async () => {
    const fail = { 'channels.publish': 'PUBLISH_PREVIEW_CHANGED' };
    const message = `was prepared for code ${NEW_CODE} (preview --code)`;
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, newCode: false, fail, failMessage: message });
    const run = await publish(fake, { withCode: false });
    assert.equal(run.outcome.exit, 1);
    assert.equal(run.outcome.siteRelease, null);
    assert.deepEqual(fake.writes(), ['channels.publish']);
    assert.match(run.err, /^Publishing \d pages failed \(failed: PUBLISH_PREVIEW_CHANGED/);
    assert.match(run.err, /--yes --with-code/);
    assert.doesNotMatch(run.err, /run it again/);
  });

  test('new code that changes no page is one release too, with no page in the answer', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: LIVE, recompiles: false });
    const run = await publish(fake);
    assert.equal(run.outcome.exit, 0, run.err);
    assert.equal(fake.site.chain.length, 2);
    assert.equal(fake.site.live.code, NEW_CODE);
    assert.deepEqual(fake.site.live.pages, LIVE);
    assert.deepEqual(run.outcome.pages, []);
    assert.equal(run.outcome.outcome, 'published');
    assert.match(run.out, /Released the new code: live is release 2/);
  });

  test('page changes without new code stay a publication of the pages', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, newCode: false });
    const run = await publish(fake);
    assert.equal(run.outcome.exit, 0, run.err);
    assert.deepEqual(fake.writes(), ['channels.publish']);
    assert.equal(fake.site.live.code, OLD_CODE);
    assert.deepEqual(fake.site.live.pages, EDITED);
    assert.equal(run.outcome.siteRelease, fake.site.live.id);
  });

  test('a new page that was not chosen stays off live, and the output says so', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    const run = await publish(fake, { paths: ['content/home.md'] });
    assert.equal(run.outcome.exit, 0, run.err);
    assert.equal(fake.site.chain.length, 2);
    assert.deepEqual(fake.site.live.pages, { home: 'new home', notes: 'old notes' });
    assert.match(run.out, /Not published: two/);
  });

  test('a live page rebuilt by the new code alone does not stop a selection', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: { ...LIVE, two: 'a new page' } });
    const run = await publish(fake, { paths: ['content/two.md'] });
    assert.equal(run.outcome.exit, 0, run.err);
    assert.deepEqual(fake.site.live.pages, { ...LIVE, two: 'a new page' });
  });

  test('an edited live page that was not chosen: refused by name, nothing goes live, nothing is lost', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: { ...EDITED, notes: 'unfinished notes' } });
    const run = await publish(fake, { paths: ['content/home.md'] });
    assertLiveUnchanged(fake, run);
    assert.deepEqual(fake.writes(), ['migration.prepare']);
    assert.match(run.err, /notes \(\/notes\)/);
    assert.doesNotMatch(run.err, /home \(/);
    assert.deepEqual(Object.keys(fake.site.preview.content).sort(), ['home', 'notes', 'two']);

    await assertNeedsReview(fake, run.cwd);
  });

  test('an edit the preview did not show (a preview of some pages): refused before it goes live', async () => {
    const sources = { home: 'new home', notes: 'edited elsewhere' };
    const fake = fakeReleaseCore({ live: LIVE, sources, previewPages: ['home'] });
    const run = await publish(fake);
    assertLiveUnchanged(fake, run);
    assert.match(run.err, /notes \(\/notes\)/);
  });

  test('an earlier preview named with --expect is refused before anything changes', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    const run = await publish(fake, { expect: `sr_${'9'.repeat(32)}` });
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), []);
    assert.match(run.err, /The preview changed since/);
  });

  test('sources moved since the preview: refused before anything changes', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    fake.site.snapshot = 'ss_9';
    const run = await publish(fake);
    assertLiveUnchanged(fake, run);
    assert.deepEqual(fake.writes(), []);
  });

  test('a preparation that fails leaves live and the preview as they are', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, fail: { 'migration.prepare': 'PUBLISH_FAILED' } });
    const run = await publish(fake);
    assertLiveUnchanged(fake, run);
    assert.deepEqual(fake.writes(), ['migration.prepare']);
    assert.match(run.err, /PUBLISH_FAILED: migration.prepare failed/);
    assert.match(run.err, /Run `foliwake preview`, review it, then run `foliwake publish --with-code`/);
    assert.equal(await lastPreview(run.cwd), REVIEWED);
  });

  test('a live page without its source: the error, and how to take the page off live', async () => {
    const fail = { 'migration.prepare': 'PUBLISH_PAGE_NOT_FOUND' };
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, fail });
    const run = await publish(fake);
    assertLiveUnchanged(fake, run);
    assert.match(run.err, /page unpublish <id> --latest-live/);
  });

  test('a refused release leaves live as it is', async () => {
    const fail = { 'migration.commit': 'PUBLISH_PROBLEMS' };
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, fail });
    const run = await publish(fake);
    assertLiveUnchanged(fake, run);
    assert.match(run.err, /PUBLISH_PROBLEMS: migration.commit failed/);
    delete fail['migration.commit'];
    await assertNeedsReview(fake, run.cwd);
  });

  test('live moved while the release was prepared: refused, the other change stays live', async () => {
    const moveLive = (site) => site.goLive(OLD_CODE, { ...LIVE, notes: 'published by another author' });
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, hooks: { 'migration.prepare': moveLive } });
    const run = await publish(fake);
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), ['migration.prepare']);
    assert.equal(fake.site.live.pages.notes, 'published by another author');
    assert.match(run.err, /Live changed/);
  });

  test('live moved after the pages were checked: the last check before the commit refuses', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
    const { changes } = fake.core.channels;
    fake.core.channels.changes = async (input) => {
      const answer = await changes(input);
      if (input.select) fake.site.goLive(OLD_CODE, { ...LIVE, home: EDITED.home });
      return answer;
    };
    const run = await publish(fake);
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), ['migration.prepare']);
    assert.match(run.err, /Live changed/);
  });

  test('the moment left to the server: a lost change is refused, the same pages are released', async () => {
    const moveTo = (pages) => ({ 'migration.commit': (site) => site.goLive(OLD_CODE, pages) });
    const other = { ...LIVE, notes: 'published by another author' };
    const losing = fakeReleaseCore({ live: LIVE, sources: EDITED, hooks: moveTo(other) });
    const refused = await publish(losing);
    assert.equal(refused.outcome.exit, 1);
    assert.match(refused.err, /PUBLISH_SUPERSEDED/);
    assert.deepEqual(losing.site.live.pages, other);

    const same = { ...LIVE, home: EDITED.home };
    const holding = fakeReleaseCore({ live: LIVE, sources: EDITED, hooks: moveTo(same) });
    const released = await publish(holding);
    assert.equal(released.outcome.exit, 0, released.err);
    assert.notEqual(holding.site.live.parent, FIRST_LIVE);
    holding.site.rollback();
    assert.deepEqual(holding.site.live.pages, same, 'one rollback goes back to the other publication');
  });

  test('a prepared preview that takes a live page away or lacks a chosen page is not released', async () => {
    const spoil = (change) => {
      const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
      const { prepare } = fake.core.migration;
      fake.core.migration.prepare = async (input) => {
        const answer = await prepare(input);
        change(fake.site.preview.content);
        return answer;
      };
      return fake;
    };
    const gone = spoil((content) => delete content.notes);
    const taken = await publish(gone);
    assertLiveUnchanged(gone, taken);
    assert.match(taken.err, /would take pages off live: notes \(\/notes\)/);
    const lacking = spoil((content) => delete content.two);
    const missing = await publish(lacking);
    assertLiveUnchanged(lacking, missing);
    assert.match(missing.err, /lacks chosen pages: two/);
    assert.deepEqual(lacking.writes(), ['migration.prepare']);
  });

  test('a role that may not release code is told before anything changes', async () => {
    const actions = { 'code.prepare': true, 'code.release': false, 'publish.live': false };
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, actions });
    const run = await publish(fake);
    assertLiveUnchanged(fake, run);
    assert.deepEqual(fake.writes(), []);
    assert.match(run.err, /role may not/);
  });

  test('a role the server refuses at the preparation: live is unchanged', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, fail: { 'migration.prepare': 'ROLE_FORBIDS' } });
    fake.core.sites.access = async () => {
      throw new Error('an older server');
    };
    const run = await publish(fake);
    assertLiveUnchanged(fake, run);
    assert.match(run.err, /ROLE_FORBIDS/);
  });

  test('code that waits in the preview: the pages alone without --with-code, one release with it', async () => {
    const waiting = () => {
      const fake = fakeReleaseCore({ live: LIVE, sources: EDITED });
      Object.assign(fake.site.preview, { code: NEW_CODE, preparedFor: undefined, migration: true });
      return fake;
    };
    const alone = waiting();
    const pages = await publish(alone, { withCode: false });
    assert.equal(pages.outcome.exit, 0, pages.err);
    assert.deepEqual(alone.writes(), ['channels.publish']);
    assert.equal(alone.site.live.code, OLD_CODE);
    assert.match(pages.out, /--with-code/);

    const both = waiting();
    const pair = await publish(both);
    assert.equal(pair.outcome.exit, 0, pair.err);
    assert.equal(both.site.chain.length, 2);
    assert.equal(both.site.live.code, NEW_CODE);
  });
});
