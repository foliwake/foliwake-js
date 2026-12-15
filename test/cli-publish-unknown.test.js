// `foliwake publish --with-code` when the server's answer to a step does not arrive: the outcome is unknown. Nothing is
// sent again, and no operation of the server is taken for ours: it may be another author's, with the same code.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { publishProject } from '../packages/cli/dist/project-publish.js';
import { answerOf } from '../packages/cli/dist/step-answer.js';
import { COMMIT, FIRST_LIVE, NEW_CODE, REVIEWED, SITE, fakeReleaseCore } from './helpers/fake-release-core.js';

const SERVER = 'http://127.0.0.1:9';
const LIVE = { home: 'old home', notes: 'old notes' };
const EDITED = { home: 'new home', notes: 'old notes', two: 'a new page' };

describe('an answer that does not arrive', () => {
  let root;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-unknown-'));
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function publish(fake) {
    const cwd = await mkdtemp(path.join(root, 'site-'));
    const write = (name, value) => writeFile(path.join(cwd, '.foliwake', name), JSON.stringify(value));
    await mkdir(path.join(cwd, '.foliwake'));
    await write('connection.json', { server: SERVER, site: SITE, org: 'acme-org' });
    await write('last-preview.json', { server: SERVER, site: SITE, siteRelease: REVIEWED, commit: COMMIT, at: '' });
    const io = { out: () => {}, err: () => {}, callerFor: () => fake.core };
    const request = { cwd, env: {}, paths: [], yes: true, withCode: true, confirm: null };
    return publishProject(request, io);
  }

  const assertUnknown = (outcome) => {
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
