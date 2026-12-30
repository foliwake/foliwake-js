// What stops `foliwake publish --with-code`: live stays as it is, the reason and the next step are said, and no preview
// that nobody reviewed becomes the folder's own. Also the moment before the commit that only the server can guard.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FIRST_LIVE, NEW_CODE, OLD_CODE, REVIEWED, fakeReleaseCore } from './helpers/fake-release-core.js';
import { EDITED, LIVE, assertLiveUnchanged, assertNeedsReview, lastPreview, publish } from './helpers/publishing.js';

describe('publish with new site code is refused', () => {
  test('an edited live page that was not chosen: refused by name, nothing goes live, nothing is lost', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: { ...EDITED, notes: 'unfinished notes' } });
    const run = await publish(fake, { paths: ['content/home.md'] });
    assertLiveUnchanged(fake, run);
    assert.deepEqual(fake.writes(), ['migration.prepare']);
    assert.match(run.err, /notes \(\/notes\)/);
    assert.doesNotMatch(run.err, /home \(/);
    assert.deepEqual(Object.keys(fake.site.preview.content).sort(), ['home', 'notes', 'two']);
    assert.ok(run.err.includes('then run `foliwake publish content/home.md --page notes --with-code`'), run.err);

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

  test('the commands that are advised name the pages that were chosen', async () => {
    const chosen = { paths: ['content/home.md'], pages: ['two'] };
    const words = 'foliwake publish content/home.md --page two';
    const stopped = fakeReleaseCore({ live: LIVE, sources: EDITED, fail: { 'migration.prepare': 'PUBLISH_FAILED' } });
    const again = await publish(stopped, chosen);
    assert.ok(again.err.includes(`review it, then run \`${words} --with-code\``), again.err);

    const failMessage = `was prepared for code ${NEW_CODE} (preview --code)`;
    const fail = { 'channels.publish': 'PUBLISH_PREVIEW_CHANGED' };
    const refused = fakeReleaseCore({ live: LIVE, sources: EDITED, newCode: false, fail, failMessage });
    const { err } = await publish(refused, chosen);
    assert.ok(err.includes(`run \`${words} --expect ${REVIEWED}\` in a terminal`), err);
    assert.ok(err.includes(`\`${words} --yes --with-code --expect ${REVIEWED}\``), err);

    const forbids = { 'code.prepare': true, 'code.release': false, 'publish.live': true };
    const author = await publish(fakeReleaseCore({ live: LIVE, sources: EDITED, actions: forbids }), chosen);
    assert.ok(author.err.includes(`and run \`${words} --with-code --expect ${REVIEWED}\``), author.err);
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
});
