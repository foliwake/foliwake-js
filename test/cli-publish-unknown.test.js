// `foliwake publish --with-code` when the server's answer to a step does not arrive: the outcome is unknown. Nothing is
// sent again, and no operation of the server is taken for ours: it may be another author's, with the same code.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { answerOf } from '../packages/cli/dist/step-answer.js';
import { FIRST_LIVE, NEW_CODE, fakeReleaseCore } from './helpers/fake-release-core.js';
import { EDITED, LIVE, publish } from './helpers/publishing.js';

describe('an answer that does not arrive', () => {
  const assertUnknown = ({ outcome }) => {
    assert.equal(outcome.exit, 1);
    assert.equal(outcome.outcome, 'unknown');
    assert.equal(outcome.siteRelease, null);
    assert.equal(outcome.code, null);
    assert.deepEqual(outcome.pages, []);
    const said = outcome.messages.join('\n');
    assert.match(said, /outcome unknown/);
    assert.match(said, /`foliwake site status` shows the live release and the last operation/);
    assert.match(said, /Run `foliwake preview`, review it/);
    return said;
  };

  test('of the preparation: nothing is committed, not even the preparation the server finished', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, lose: ['migration.prepare'] });
    const said = assertUnknown(await publish(fake));
    assert.match(said, /This command published nothing/);
    assert.deepEqual(fake.writes(), ['migration.prepare']);
    assert.equal(fake.site.live.id, FIRST_LIVE);
  });

  test("another author's preparation of the same code, made after ours, is never committed", async () => {
    let theirs = null;
    const other = (site) => {
      theirs = site.prepareMigration({ code: NEW_CODE, remove: ['notes'] }).siteRelease;
    };
    const lose = ['migration.prepare'];
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, after: { 'migration.prepare': other }, lose });
    assertUnknown(await publish(fake));
    assert.deepEqual(fake.writes(), ['migration.prepare']);
    assert.equal(fake.site.preview.id, theirs, 'theirs is the preview of the site');
    assert.equal(fake.site.preview.content.notes, undefined);
    assert.deepEqual(fake.site.live.pages, LIVE);
  });

  test('of the commit: the release may be live; it is sent once and not claimed', async () => {
    const fake = fakeReleaseCore({ live: LIVE, sources: EDITED, lose: ['migration.commit'] });
    const said = assertUnknown(await publish(fake));
    assert.match(said, /Code and pages went live together, or not at all/);
    assert.doesNotMatch(said, /Neither the code nor the pages went live/);
    assert.deepEqual(fake.writes(), ['migration.prepare', 'migration.commit']);
  });

  test('an internal error and an undecided state say nothing about the outcome; a refusal does', async () => {
    const thrown = (code) => answerOf(() => Promise.reject(Object.assign(new Error(), { coreError: { code } })));
    assert.equal((await thrown('INTERNAL')).outcome, 'unknown');
    assert.equal((await thrown('SERVER_FAILED')).outcome, 'unknown');
    assert.equal((await thrown('ROLE_FORBIDS')).outcome, 'refused');
    const stored = (state) => answerOf(async () => ({ state, code: null, message: null, diagnostics: [] }));
    assert.equal((await stored('commit_unknown')).outcome, 'unknown');
    assert.equal((await stored('superseded')).outcome, 'refused');
    assert.equal((await stored('committed')).outcome, 'succeeded');
  });
});
