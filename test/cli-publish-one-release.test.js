// `foliwake publish --with-code`: new site code and the pages of the preview go live as one release, which one
// `release rollback` undoes, and no page goes live that was not listed. What stops it: cli-publish-refused.test.js.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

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
import { EDITED, LIVE, lastPreview, publish } from './helpers/publishing.js';

const RELEASE_STEPS = ['migration.prepare', 'migration.commit', 'channels.preview'];

describe('publish with new site code', () => {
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

  test('a page that the reviewed partial preview did not show: the next publish does not take it', async () => {
    const sources = { home: 'new home', notes: LIVE.notes, two: 'never shown' };
    const fake = fakeReleaseCore({ live: LIVE, sources, previewPages: ['home'] });
    const run = await publish(fake);
    assert.equal(run.outcome.exit, 0, run.err);
    assert.deepEqual(fake.site.live.pages, { home: 'new home', notes: LIVE.notes });
    assert.equal(fake.site.preview.content.two, 'never shown', 'the preview built after the release has it');
    assert.equal(fake.site.snapshot, 'ss_1', 'from the same snapshots');

    const again = await publish(fake, { cwd: run.cwd });
    assert.equal(again.outcome.exit, 1);
    assert.match(again.err, /The preview changed since/);
    assert.equal(fake.site.live.pages.two, undefined);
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
    assert.equal(run.outcome.exit, 2);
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
    assert.doesNotMatch(run.err, /foliwake preview/);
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
