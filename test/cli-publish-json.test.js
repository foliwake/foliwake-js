// The answer of `foliwake publish --json` through the real command, as scripts read it (README, "publish --json"): the
// release model of helpers/fake-release-core.js behind a fake server.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';
import { COMMIT, NEW_CODE, REVIEWED, SITE, fakeReleaseCore } from './helpers/fake-release-core.js';

const LIVE = { home: 'old home', notes: 'old notes' };
const EDITED = { home: 'new home', notes: 'old notes', two: 'a new page' };
const FIELDS = ['code', 'messages', 'operation', 'outcome', 'pages', 'siteRelease'];
const PROCEDURES = [
  'channels.changes',
  'channels.preview',
  'channels.publish',
  'channels.unpublish',
  'migration.prepare',
  'migration.commit',
  'operations.wait',
  'sites.access',
  'sites.status',
  'sources.list',
];

describe('publish --json', () => {
  let server;
  let home;
  let env;
  let fake;
  let folders = 0;
  before(async () => {
    const call = (procedure) => (input) => {
      const [group, name] = procedure.split('.');
      return fake.core[group][name](input);
    };
    const handlers = Object.fromEntries(PROCEDURES.map((procedure) => [procedure, call(procedure)]));
    server = await startFakeCoreServer({ handlers });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: server.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  after(async () => {
    await server?.close();
    await home?.cleanup();
  });

  const publish = (options, ...flags) => answerOf(options, ['publish', ...flags]);
  const unpublish = (options, ...flags) =>
    answerOf({ sources: LIVE, newCode: false, ...options }, ['project', 'unpublish', 'content/notes.md', ...flags]);

  /**
   * Runs a command with `--yes --json` in a linked folder whose last preview is the reviewed one; its JSON answer.
   * `isAgreed` false: without --yes; `hasContent` false: a folder without content/.
   */
  async function answerOf({ isAgreed = true, hasContent = true, ...options }, args) {
    fake = fakeReleaseCore({ live: LIVE, ...options });
    folders += 1;
    const cwd = path.join(home.root, `site-${folders}`);
    await mkdir(path.join(cwd, '.foliwake'), { recursive: true });
    if (hasContent) {
      await mkdir(path.join(cwd, 'content'));
      await writeFile(path.join(cwd, 'content', 'notes.md'), '---\nid: notes\n---\n\n# Notes\n');
    }
    const write = (name, value) => writeFile(path.join(cwd, '.foliwake', name), JSON.stringify(value));
    await write('connection.json', { server: server.origin, site: SITE, org: 'acme-org' });
    const last = { server: server.origin, site: SITE, siteRelease: REVIEWED, commit: COMMIT, at: '' };
    await write('last-preview.json', last);
    const run = await runCli([...args, ...(isAgreed ? ['--yes'] : []), '--json'], { env, cwd });
    assert.ok(run.json, `one JSON answer: ${run.stdout}${run.stderr}`);
    assert.deepEqual(Object.keys(run.json).sort(), FIELDS);
    return { code: run.code, answer: run.json };
  }

  test('code and pages together', async () => {
    const { code, answer } = await publish({ sources: EDITED }, '--with-code');
    assert.equal(code, 0);
    assert.deepEqual(answer, {
      outcome: 'published',
      pages: ['home', 'notes', 'two'],
      siteRelease: fake.site.live.id,
      code: NEW_CODE,
      operation: null,
      messages: answer.messages,
    });
    assert.equal(answer.messages.length, 2);
    assert.match(answer.messages[1], /^Not compared with .* alt texts/);
    assert.match(
      answer.messages[0],
      /^The server does not tell which pictures and files of Media .*: home, notes, two\./,
    );
  });

  test('pages on the live code: the operation too', async () => {
    const { code, answer } = await publish({ sources: EDITED, newCode: false });
    assert.equal(code, 0);
    assert.equal(answer.outcome, 'published');
    assert.deepEqual(answer.pages, ['home', 'two']);
    assert.equal(answer.siteRelease, fake.site.live.id);
    assert.equal(answer.code, null);
    assert.equal(answer.operation.kind, 'publish');
  });

  test('--page sends that page alone, by id or by address, also without a file of it here', async () => {
    for (const [page, sent] of [
      ['two', 'two'],
      ['/home', 'home'],
    ]) {
      const options = { sources: EDITED, newCode: false, hasContent: false };
      const { code, answer } = await publish(options, '--page', page);
      assert.equal(code, 0);
      assert.deepEqual(answer.pages, [sent]);
      assert.deepEqual(fake.site.live.pages, { ...LIVE, [sent]: EDITED[sent] });
    }
    const { answer } = await publish({ sources: EDITED, newCode: false }, '--page', 'notes');
    assert.equal(answer.outcome, 'nothing');
    assert.match(answer.messages.join('\n'), /^notes: nothing to publish/);
    assert.deepEqual(fake.site.live.pages, LIVE);
  });

  test('pages that were named and are not there to publish: nothing goes live, new code neither', async () => {
    for (const named of [['--page', 'typo'], ['--page', '/notes'], ['content/notes.md']]) {
      const options = { sources: { ...LIVE, home: 'new home' }, recompiles: false };
      const { code, answer } = await publish(options, ...named, '--with-code');
      assert.deepEqual([code, answer.outcome, answer.code], [0, 'nothing', null], named.join(' '));
      assert.match(answer.messages.join(), /nothing to publish/);
      assert.deepEqual(fake.writes(), []);
    }
  });

  test('nobody agreed: exit 2, as in every command, and nothing is sent', async () => {
    for (const [run, options, flags] of [
      [publish, { sources: EDITED, newCode: false }, []],
      [publish, { sources: EDITED }, ['--with-code']],
      [unpublish, {}, []],
    ]) {
      const { code, answer } = await run({ ...options, isAgreed: false }, ...flags);
      assert.deepEqual([code, answer.outcome], [2, 'refused']);
      assert.match(answer.messages.join('\n'), /Not a terminal: pass --yes/);
      assert.deepEqual(fake.writes(), []);
    }
  });

  test('nothing to publish', async () => {
    const { code, answer } = await publish({ sources: LIVE, newCode: false });
    assert.equal(code, 0);
    const empty = { pages: [], siteRelease: null, code: null, operation: null, messages: [] };
    assert.deepEqual(answer, { outcome: 'nothing', ...empty });
  });

  test('--yes that does not agree to the new code: exit 2 and the reason', async () => {
    const { code, answer } = await publish({ sources: EDITED });
    assert.equal(code, 2);
    assert.equal(answer.outcome, 'refused');
    assert.deepEqual(answer.pages, []);
    assert.equal(answer.siteRelease, null);
    assert.match(answer.messages.join('\n'), /--yes alone never releases code/);
  });

  test('a lost answer of a publication of pages: unknown, not refused', async () => {
    const sources = { sources: EDITED, newCode: false };
    const sent = await publish({ ...sources, lose: ['channels.publish'] });
    assert.equal(sent.code, 1);
    assert.equal(sent.answer.outcome, 'unknown');
    assert.equal(sent.answer.operation, null);
    assert.equal(sent.answer.siteRelease, null);
    assert.deepEqual(fake.site.live.pages, EDITED, 'the server did publish');
    assert.match(sent.answer.messages.join('\n'), /outcome unknown[\s\S]*`foliwake operation list`/);

    const waited = await publish({ ...sources, lose: ['operations.wait'] });
    assert.equal(waited.answer.outcome, 'unknown');
    assert.equal(waited.answer.operation.id, 'op_1', 'the accepted operation is known');
    assert.equal(waited.answer.operation.state, 'running', 'as it was when it was accepted');
    assert.equal(waited.answer.operation.result, undefined);
    assert.deepEqual(fake.site.live.pages, EDITED, 'the server went on');
    assert.match(waited.answer.messages.join('\n'), /`foliwake operation get op_1`/);
    assert.deepEqual(fake.writes(), ['channels.publish'], 'sent once');
  });

  test('project unpublish: the same answer, with unpublished when the pages went off live', async () => {
    const { code, answer } = await unpublish({});
    assert.equal(code, 0);
    assert.equal(answer.outcome, 'unpublished');
    assert.deepEqual(answer.pages, ['notes']);
    assert.equal(answer.siteRelease, fake.site.live.id);
    assert.deepEqual(fake.site.live.pages, { home: LIVE.home });
  });

  test('project unpublish: a lost answer is unknown, a refusal is refused, each with its reason', async () => {
    const sent = await unpublish({ lose: ['channels.unpublish'] });
    assert.deepEqual([sent.code, sent.answer.outcome, sent.answer.operation], [1, 'unknown', null]);
    assert.match(sent.answer.messages.join('\n'), /outcome unknown/);
    const waited = await unpublish({ lose: ['operations.wait'] });
    assert.deepEqual([waited.code, waited.answer.outcome, waited.answer.operation.id], [1, 'unknown', 'op_1']);
    assert.equal(waited.answer.operation.state, 'running');

    const stale = await unpublish({}, '--expect', `sr_${'9'.repeat(32)}`);
    assert.deepEqual([stale.code, stale.answer.outcome], [1, 'refused']);
    assert.match(stale.answer.messages.join('\n'), /PUBLISH_SUPERSEDED/);
    const failed = await unpublish({ fail: { 'channels.unpublish': 'PUBLISH_FAILED' } });
    assert.deepEqual([failed.code, failed.answer.outcome, failed.answer.pages], [1, 'refused', []]);
    assert.match(failed.answer.messages.join('\n'), /Taking 1 page off live failed/);
  });

  test('a publication whose preview could not be built again: published, with the warning', async () => {
    const fail = { 'channels.preview': 'PREVIEW_FAILED' };
    const { code, answer } = await publish({ sources: EDITED, fail }, '--with-code');
    assert.equal(code, 0);
    assert.equal(answer.outcome, 'published');
    assert.equal(answer.siteRelease, fake.site.live.id);
    assert.match(answer.messages.join('\n'), /The release is live, but the preview was not built again/);
  });
});
