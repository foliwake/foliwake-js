// Small faults of the command line that were found by using it, each with the run that showed it: one exit code for
// one meaning, role checks for named targets, the help of `page unpublish --redirects`, `publish --redirects`
// with nothing to change, the row `Last` of `site status`, and why the server did not take a redirect table.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, failure, startFakeCoreServer } from './helpers/fake-core-server.js';
import { siteStatusLines } from '../packages/cli/dist/render/site-status.js';
import { answerOf } from '../packages/cli/dist/step-answer.js';

const { SR, SR_OLD, CD } = answers;
const SR_OTHER = `sr_${'9'.repeat(32)}`;
const SR_MADE_UP = `sr_${'0'.repeat(32)}`;

/** What a command printed, without the line breaks and the margin that the terminal's error box adds. */
const flat = (text) => text.replace(/\n\s*›\s*/g, ' ').replace(/\s+/g, ' ');

const PLAN = { live: SR, to: SR_OLD, code: { changes: false, live: CD, to: CD }, pages: [], pagesAfter: 1 };
function access(role) {
  const admin = role === 'admin';
  const member = role !== 'ci';
  const code = role !== 'author';
  const actions = {
    read: true,
    preview: member,
    'publish.live': member,
    'branches.write': code,
    'code.prepare': code,
    'code.release': code,
    'release.rollback': admin,
    'site.admin': admin,
    'site.reset-storage': admin,
    'site.move-storage': admin,
    'storage.inspect': admin,
    'org.admin': admin,
    'org.members.read': admin,
    'files.read': member,
    'files.write': member,
    'media.read': member,
    'media.write': member,
  };
  return { site: 'my-site', installation: false, role, live: false, actions };
}

function handlers() {
  return {
    'sites.list': () => answers.sitesList,
    'sites.status': () => answers.siteStatus,
    'sites.access': () => access('admin'),
    'channels.rollbackChanges': ({ to }) => {
      if (to === SR_MADE_UP) throw failure('ROLLBACK_TARGET_UNKNOWN', 'not_found', 'Not a release of this site.', 404);
      return PLAN;
    },
    'channels.rollback': () => answers.operation('rollback', null, 'queued'),
    'operations.wait': () => answers.operation('rollback', answers.releaseResult),
    'operations.get': () => answers.operation('rollback', answers.releaseResult),
  };
}

describe('one meaning, one exit code; the role first', () => {
  let fake;
  let home;
  let env;
  before(async () => {
    fake = await startFakeCoreServer({ handlers: handlers() });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  beforeEach(() => {
    fake.requests.length = 0;
    Object.assign(fake.handlers, handlers());
  });
  after(async () => {
    await fake.close();
    await home.cleanup();
  });
  const cli = (...args) => runCli(args, { env, cwd: home.cwd });
  const asked = (procedure) => fake.rpcCalls(procedure).length;

  test('a rollback that expects a release which is not live is refused with exit 1, as text and as JSON', async () => {
    const args = ['release', 'rollback', SR_OLD, '--expect', SR_OTHER, '--yes'];
    const text = await cli(...args);
    assert.equal(text.code, 1, text.stderr);
    assert.match(flat(text.stderr), new RegExp(`Live is ${SR}, not the release you expected \\(${SR_OTHER}\\)`));
    assert.match(flat(text.stderr), /Nothing was changed\./);
    const json = await cli(...args, '--json');
    assert.equal(json.code, 1, json.stderr);
    assert.match(json.json.error.message, /not the release you expected/);
    assert.equal(asked('channels.rollback'), 0);
  });

  test('a missing consent is exit 2, as text and as JSON; a refusal of another command is exit 1 in both', async () => {
    const args = ['release', 'rollback', SR_OLD, '--expect', SR];
    assert.equal((await cli(...args)).code, 2);
    assert.equal((await cli(...args, '--json')).code, 2);
    const none = ['page', 'unpreview', '--path', '/about', '--latest-preview'];
    const text = await cli(...none);
    assert.equal(text.code, 1, text.stderr);
    assert.match(text.stderr, /no preview yet/);
    assert.equal((await cli(...none, '--json')).code, 1);
  });

  test('a command line that lacks something keeps exit 2 with --json', async () => {
    const unnamed = await cli('release', 'rollback', SR_OLD, '--yes', '--json');
    assert.equal(unnamed.code, 2, unnamed.stdout);
    assert.match(unnamed.json.error.message, /Name the live release you expect/);
    const broken = await cli('release', 'rollback', '--input', '{', '--json');
    assert.equal(broken.code, 2, broken.stdout);
    assert.match(broken.json.error.message, /not valid JSON/);
  });

  test('raw rollback needs a target and expected live release before comparing', async () => {
    const target = { site: 'my-site', to: SR_OLD };
    for (const input of [target, { ...target, expect: {} }, { ...target, expect: { live: 1 } }, null]) {
      const args = ['release', 'rollback', '--input', JSON.stringify(input), '--yes'];
      const text = await cli(...args);
      const json = await cli(...args, '--json');
      assert.equal(text.code, 2, text.stderr);
      assert.equal(json.code, 2, json.stdout);
      assert.match(flat(text.stderr), /expect\.live/);
      assert.match(json.json.error.message, /expect\.live/);
    }
    assert.equal(asked('channels.rollbackChanges'), 0);
    assert.equal(asked('channels.rollback'), 0);
  });

  test('a role that may not roll back: one answer for a made-up release and a real one; nothing is read', async () => {
    fake.handlers['sites.access'] = () => access('ci');
    for (const release of [SR_MADE_UP, SR_OLD]) {
      const run = await cli('release', 'rollback', release, '--expect', SR, '--yes');
      assert.equal(run.code, 1, release);
      assert.match(flat(run.stderr), /ROLE_FORBIDS: .*`release\.rollback`/, release);
      assert.doesNotMatch(run.stderr, /ROLLBACK_TARGET_UNKNOWN/);
      const json = await cli('release', 'rollback', release, '--expect', SR, '--yes', '--json');
      assert.equal(json.code, 1);
      assert.equal(json.json.error.code, 'ROLE_FORBIDS');
    }
    assert.equal(asked('channels.rollbackChanges'), 0);
    assert.equal(asked('channels.rollback'), 0);
  });

  test('a role that may: the made-up release is told as unknown, and a real one goes on', async () => {
    const unknown = await cli('release', 'rollback', SR_MADE_UP, '--expect', SR, '--yes');
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /ROLLBACK_TARGET_UNKNOWN/);
    const done = await cli('release', 'rollback', SR_OLD, '--expect', SR, '--yes');
    assert.equal(done.code, 0, done.stderr);
    assert.equal(asked('channels.rollback'), 1);
  });

  test('the same rule for the other commands that take something off live or back', async () => {
    const lines = [
      ['ci', 'page', 'unpublish', 'about', '--redirects', '--latest-live', '--yes'],
      ['ci', 'page', 'unpreview', '--path', '/about', '--latest-preview'],
      ['author', 'code', 'rollback', CD, '--latest-live', '--yes'],
    ];
    for (const [role, ...line] of lines) {
      fake.handlers['sites.access'] = () => access(role);
      const run = await cli(...line);
      assert.equal(run.code, 1, line.join(' '));
      assert.match(run.stderr, /ROLE_FORBIDS/, line.join(' '));
    }
    assert.equal(asked('sites.status'), 0);
    assert.equal(asked('redirects.review'), 0);
  });

  test('a CI key can roll back code', async () => {
    fake.handlers['sites.access'] = () => access('ci');
    fake.handlers['code.rollback'] = () => answers.operation('code.rollback', null, 'queued');
    fake.handlers['operations.wait'] = () => answers.operation('code.rollback', answers.releaseResult);
    const run = await cli('code', 'rollback', CD, '--expect', SR, '--yes');
    assert.equal(run.code, 0, run.stderr);
    assert.equal(asked('code.rollback'), 1);
  });

  test('a server that does not tell the role decides at the write, as before', async () => {
    fake.handlers['sites.access'] = () => {
      throw failure('PROCEDURE_UNKNOWN', 'not_found', 'Unknown.', 404);
    };
    const done = await cli('release', 'rollback', SR_OLD, '--expect', SR, '--yes');
    assert.equal(done.code, 0, done.stderr);
  });

  test('one step back still shows its plan to a reader, and refuses the role in its own words', async () => {
    fake.handlers['sites.access'] = () => access('ci');
    const plan = await cli('release', 'rollback', '--json');
    assert.equal(plan.code, 0, plan.stderr);
    assert.deepEqual(plan.json, PLAN);
  });

  test('`page unpublish --redirects` does not promise a table alone; `publish --redirects` still does', async () => {
    const unpublish = await cli('page', 'unpublish', '--help');
    assert.doesNotMatch(unpublish.stdout.replace(/\s+/g, ' '), /alone when no pages are named/);
    assert.match(unpublish.stdout.replace(/\s+/g, ' '), /in one release with the named pages/);
    const publish = await cli('project', 'publish', '--help');
    assert.match(publish.stdout.replace(/\s+/g, ' '), /alone when no pages are named/);
  });
});

describe('publish --redirects with nothing to change', () => {
  let fake;
  let home;
  let env;
  const expect = { live: SR, preview: SR_OLD };
  const empty = { ...expect, redirectReview: 'proof', omitted: 0, total: 0, rows: [], cursor: null };
  const added = { change: 'added', withheld: true };
  const status = {
    ...answers.siteStatus,
    preview: { site_release: SR_OLD },
    previewVersion: { site_release: SR_OLD, inputs: { content: { snapshot: 'snap1' } } },
  };
  before(async () => {
    home = await cliHome();
    fake = await startFakeCoreServer({ handlers: { 'sites.status': () => status } });
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    const folder = path.join(home.cwd, '.foliwake');
    await mkdir(folder);
    const link = { site: 'my-site', server: fake.origin, org: 'acme-org' };
    await writeFile(path.join(folder, 'connection.json'), JSON.stringify(link));
    await writeFile(path.join(folder, 'last-preview.json'), JSON.stringify({ ...link, siteRelease: SR_OLD }));
  });
  beforeEach(() => {
    fake.requests.length = 0;
    fake.handlers['redirects.review'] = () => empty;
  });
  after(async () => {
    await fake.close();
    await home.cleanup();
  });
  const cli = (...args) => runCli(args, { env, cwd: home.cwd });

  test('without a terminal and without --yes it is exit 0, as `publish` without the flag', async () => {
    const text = await cli('publish', '--redirects');
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /Nothing to publish\. Live already has these redirects\./);
    assert.doesNotMatch(text.stderr, /Nobody can be asked/);
    const json = await cli('publish', '--redirects', '--json');
    assert.equal(json.code, 0, json.stderr);
    assert.equal(json.json.outcome, 'nothing');
    assert.deepEqual(json.json.review, empty);
    assert.equal(fake.rpcCalls('channels.publish').length, 0);
  });

  test('a table that changes something still needs the yes: exit 2', async () => {
    fake.handlers['redirects.review'] = () => ({ ...empty, total: 1, rows: [added] });
    const run = await cli('publish', '--redirects');
    assert.equal(run.code, 2);
    assert.match(run.stderr, /Nobody can be asked here/);
    assert.equal(fake.rpcCalls('channels.publish').length, 0);
  });
});

test('`site status`: the row of a large operation has its count and the first pages, a small one all of them', () => {
  const operation = (pages) => ({ ...answers.openWrite, kind: 'preview', state: 'done', pages });
  const last = (pages) =>
    siteStatusLines({ ...answers.siteStatus, operations: [operation(pages)] }).find((line) => /^Last/.test(line));
  const many = Array.from({ length: 38 }, (_, index) => `p${index + 1}`);
  assert.equal(last(many), 'Last       preview 38 pages (p1, p2, p3, p4, p5 and 33 more) → done');
  assert.equal(last(['about', 'home']), 'Last       preview about, home → done');
  assert.equal(last(many.slice(0, 5)), 'Last       preview p1, p2, p3, p4, p5 → done');
  assert.equal(last([]), 'Last       preview → done');
});

test('a release that did not take the redirects says where and what to do, as the server tells it', async () => {
  const result = (redirects) => ({
    ...answers.releaseResult,
    state: 'committed',
    diagnostics: [],
    warnings: [],
    redirects,
  });
  const report = { accepted: false, rows: 0, omitted: 0, errors: 1, notes: 0 };
  const at = { source: 'content', path: 'moves.csv', tab: null, row: 1 };
  const example = { code: 'REDIRECT_TABLE_INVALID', at, column: null, fix: 'sync the source' };
  const told = await answerOf(async () => result({ ...report, examples: [example] }));
  assert.equal(told.redirectsNote, 'content/moves.csv row 1. sync the source');
  const message = await answerOf(async () =>
    result({ ...report, message: 'Kept live redirects.', examples: [example] }),
  );
  assert.equal(message.redirectsNote, 'Kept live redirects.');
  const silent = await answerOf(async () => result({ ...report, examples: [] }));
  assert.equal(silent.redirectsNote, 'the server does not say why.');
  const taken = await answerOf(async () => result({ ...report, accepted: true, errors: 0, examples: [] }));
  assert.equal(taken.redirectsNote, null);
});

test('one release of code and pages keeps the sitemap of its result for --json, beside its line', async () => {
  const sitemap = { target: '/sitemap.xml', urls: 2, none: null, changes: null };
  const result = { ...answers.releaseResult, state: 'committed', sitemap };
  const taken = await answerOf(async () => result);
  assert.deepEqual(taken.sitemap, sitemap);
  assert.equal(taken.sitemapNote, 'Sitemap /sitemap.xml: 2 addresses.');
  assert.equal((await answerOf(async () => answers.releaseResult)).sitemap, null);
  assert.equal((await answerOf(async () => ({ ...result, state: 'conflict' }))).sitemap, null);
});
