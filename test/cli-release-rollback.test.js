// `foliwake release rollback` without a release: one step back (packages/cli/src/rollback-step.ts). The engine
// picks the release before live (`channels.rollbackChanges` with `before`) and the command shows its plan; it
// acts only with --yes here (no terminal), expecting the live release the plan was read for. Refused, with no
// rollback sent: live moved, the first release, a role that may not, nothing to change, no terminal.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, failure, startFakeCoreServer } from './helpers/fake-core-server.js';

const { SR, SR_OLD, CD } = answers;
const SR_OTHER = `sr_${'9'.repeat(32)}`;
const CD_OLD = `cd_${'d'.repeat(32)}`;

/** The plan of a step back from SR to SR_OLD: two pages, the header, and the code. */
const PLAN = {
  live: SR,
  to: SR_OLD,
  code: { changes: true, live: CD, to: CD_OLD },
  pages: [
    { id: 'about', path: '/about', title: 'About us', change: 'changed', livePath: '/about', shared: null },
    { id: 'head', path: '/header', title: null, change: 'changed', livePath: '/header', shared: 'header' },
    { id: 'team', path: '/team', title: 'Team', change: 'moved', livePath: '/people', shared: null },
    { id: 'new', path: '/new', title: 'New', change: 'removed', livePath: '/new', shared: null },
  ],
  pagesAfter: 3,
};

const ALLOWED = {
  site: 'my-site',
  installation: true,
  role: 'admin',
  live: true,
  actions: { 'release.rollback': true },
};

function handlers() {
  return {
    'sites.list': () => answers.sitesList,
    'sites.status': () => answers.siteStatus,
    'sites.access': () => ALLOWED,
    'channels.rollbackChanges': () => PLAN,
    'channels.rollback': () => answers.operation('rollback', null, 'queued'),
    'operations.wait': () => answers.operation('rollback', answers.releaseResult),
    'operations.get': () => answers.operation('rollback', answers.releaseResult),
  };
}

describe('release rollback without a release: one step back', () => {
  let fake;
  let home;
  let env;
  before(async () => {
    fake = await startFakeCoreServer({ handlers: handlers() });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  beforeEach(() => Object.assign(fake.handlers, handlers()));
  after(async () => {
    await fake.close();
    await home.cleanup();
  });
  const cli = (args) => runCli(args, { env, cwd: home.cwd });
  const rollbacks = () => fake.rpcCalls('channels.rollback').length;

  test('the title and the paths of a page cannot steer the terminal', async () => {
    const steering = '\u001b[2J\u009b1mGone\u202e\nLive is empty';
    const page = { ...PLAN.pages[2], title: steering, path: '/team\u001b[1m', livePath: '/people\u001b[0m' };
    fake.handlers['channels.rollbackChanges'] = () => ({ ...PLAN, pages: [page] });
    const { stdout, stderr } = await cli(['release', 'rollback', '--yes']);
    const shown = stdout + stderr;
    assert.match(shown, /Gone/);
    assert.doesNotMatch(shown, /[\u001b\u009b\u202e]/);
    assert.doesNotMatch(shown, /^Live is empty/m);
  });

  test('only a named rollback can proceed on a server without comparisons, still with consent', async () => {
    const sent = rollbacks();
    fake.handlers['channels.rollbackChanges'] = () => {
      throw failure('PROCEDURE_UNKNOWN', 'not_found', 'Unknown.', 404);
    };
    const args = ['release', 'rollback', SR_OLD, '--expect', SR];
    assert.equal((await cli(args)).code, 2);
    assert.equal((await cli(['release', 'rollback', '--yes'])).code, 1);
    assert.equal(rollbacks(), sent);
    const done = await cli([...args, '--yes']);
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stderr, /cannot compare releases/);
    assert.deepEqual(fake.rpcCalls('channels.rollback').at(-1).input, {
      site: 'my-site',
      to: SR_OLD,
      expect: { live: SR },
    });
    fake.handlers['channels.rollbackChanges'] = () => {
      throw failure('FORBIDDEN', 'forbidden');
    };
    assert.equal((await cli([...args, '--yes'])).code, 1);
    assert.equal(rollbacks(), sent + 1);
  });

  test('the redirect table alone is a rollback, including all pages of the comparison', async () => {
    const at = { source: 'content', path: 'moves.csv', row: 4, tab: null };
    const before = { source: '/old', destination: '/new', status: 301, exactOnly: false, at };
    const rows = [
      { change: 'removed', before, withheld: false },
      { change: 'added', withheld: true },
    ];
    const plan = { ...PLAN, pages: [], code: { changes: false, live: CD, to: CD } };
    const redirects = { changes: true, complete: true, rows, total: 2, cursor: null };
    fake.handlers['channels.rollbackChanges'] = ({ cursor }) => ({
      ...plan,
      redirects: { ...redirects, rows: [rows[cursor ? 1 : 0]], cursor: cursor ? null : 'next' },
    });
    const sent = rollbacks();
    const answer = await cli(['release', 'rollback', '--json']);
    assert.deepEqual(answer.json, { ...plan, redirects });
    assert.equal(rollbacks(), sent);
    for (const options of [[], [SR_OLD, '--expect', SR]]) {
      const result = await cli(['release', 'rollback', ...options, '--yes']);
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /removed 301 \/old → \/new/);
      assert.match(result.stdout, /added restricted address/);
      assert.deepEqual(fake.rpcCalls('channels.rollback').at(-1).input, {
        site: 'my-site',
        to: SR_OLD,
        expect: { live: SR },
      });
    }
    assert.equal(rollbacks(), sent + 2);
    fake.handlers['channels.rollbackChanges'] = () => ({
      ...plan,
      redirects: { ...redirects, rows: [], total: 0, complete: false },
    });
    const unknown = await cli(['release', 'rollback']);
    assert.equal(unknown.code, 2);
    assert.match(unknown.stdout, /could not compare/);
    assert.equal(rollbacks(), sent + 2);
  });

  test('--yes: the plan, then the rollback to the release before live, expecting that live', async () => {
    const sent = rollbacks();
    const run = await cli(['release', 'rollback', '--yes']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(fake.rpcCalls('channels.rollbackChanges').at(-1).input, { site: 'my-site', before: SR });
    assert.equal(rollbacks(), sent + 1);
    const call = fake.rpcCalls('channels.rollback').at(-1);
    assert.deepEqual(call.input, { site: 'my-site', to: SR_OLD, expect: { live: SR } });
    assert.deepEqual(run.stdout.split('\n'), [
      `One step back on my-site: release 6 (${SR_OLD}), live before release 7, becomes live again as release 8.`,
      'Every page changes (3): the header and the code differ from live.',
      '  Changed  /about  About us',
      '  Changed  /header (on every page: the header)',
      '  Moved    /team  Team  (now /people)',
      '  Off      /new  New',
      'Code: back to ddddddd from bbbbbbb (every page is shown with that code).',
      `Rolled back to ${SR_OLD} (${SR}, generation 8).`,
      '',
    ]);
  });

  test('no terminal and no --yes: the plan is shown, nothing is sent, exit 2', async () => {
    const sent = rollbacks();
    const run = await cli(['release', 'rollback']);
    assert.equal(run.code, 2);
    assert.match(run.stdout, /^One step back on my-site/);
    assert.match(run.stderr, /Not in a terminal: add --yes/);
    assert.equal(rollbacks(), sent);
  });

  test('--json without --yes prints the plan and changes nothing; with --yes it is the operation', async () => {
    const sent = rollbacks();
    const plan = await cli(['release', 'rollback', '--json']);
    assert.equal(plan.code, 0, plan.stderr);
    assert.deepEqual(plan.json, PLAN);
    assert.equal(rollbacks(), sent);
    const done = await cli(['release', 'rollback', '--json', '--yes']);
    assert.equal(done.code, 0, done.stderr);
    assert.equal(done.json.kind, 'rollback');
    assert.equal(rollbacks(), sent + 1);
  });

  test('live moved between the status and the plan: refused, nothing sent', async () => {
    fake.handlers['channels.rollbackChanges'] = () => ({ ...PLAN, live: SR_OTHER });
    const sent = rollbacks();
    const run = await cli(['release', 'rollback', '--yes']);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /Live changed while this command read it/);
    assert.equal(rollbacks(), sent);
  });

  test('live moved after the plan: the server refuses the rollback that expects the shown live; exit 1', async () => {
    fake.handlers['channels.rollback'] = () => {
      throw failure('PUBLISH_SUPERSEDED', 'conflict', 'Live is not the release you expected.');
    };
    const run = await cli(['release', 'rollback', '--yes']);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /PUBLISH_SUPERSEDED/);
    assert.deepEqual(fake.rpcCalls('channels.rollback').at(-1).input.expect, { live: SR });
  });

  test('--expect names another live release: refused before the plan', async () => {
    const planned = fake.rpcCalls('channels.rollbackChanges').length;
    const run = await cli(['release', 'rollback', '--expect', SR_OTHER, '--yes']);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /Live changed/);
    assert.equal(fake.rpcCalls('channels.rollbackChanges').length, planned);
  });

  test('--expect naming live is the same step back', async () => {
    const run = await cli(['release', 'rollback', '--expect', SR, '--yes']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(fake.rpcCalls('channels.rollback').at(-1).input.expect, { live: SR });
  });

  test('the first release, or nothing live: no step back', async () => {
    const first = { ...answers.siteStatus, live: { ...answers.siteStatus.live, generation: 1, parent: null } };
    fake.handlers['sites.status'] = () => first;
    const sent = rollbacks();
    const run = await cli(['release', 'rollback', '--yes']);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /first one of this site/);
    fake.handlers['sites.status'] = () => ({ ...answers.siteStatus, live: null });
    const none = await cli(['release', 'rollback', '--yes']);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /Nothing is live yet/);
    assert.equal(rollbacks(), sent);
  });

  test('a role that may not roll back: said before anything is sent', async () => {
    fake.handlers['sites.access'] = () => ({ ...ALLOWED, role: 'author', actions: { 'release.rollback': false } });
    const sent = rollbacks();
    const run = await cli(['release', 'rollback', '--yes']);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /Your role may not make an earlier release live/);
    assert.equal(rollbacks(), sent);
  });

  test('live already is that release: nothing would change, nothing is sent', async () => {
    fake.handlers['channels.rollbackChanges'] = () => ({ ...PLAN, code: { ...PLAN.code, changes: false }, pages: [] });
    const sent = rollbacks();
    const run = await cli(['release', 'rollback', '--yes']);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /nothing would change/);
    assert.equal(rollbacks(), sent);
  });

  test('only some pages change: they are listed, the others stay', async () => {
    const pages = [PLAN.pages[0]];
    fake.handlers['channels.rollbackChanges'] = () => ({ ...PLAN, code: { ...PLAN.code, changes: false }, pages });
    const run = await cli(['release', 'rollback', '--yes']);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^1 page changes\. Other pages stay as they are\.$/m);
    assert.match(run.stdout, /^Code: stays as it is\.$/m);
  });
});
