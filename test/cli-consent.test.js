// The commands that take something off live, or away for good, ask first (`agreed`, packages/cli/src/core-command.ts):
// without a terminal, and with --json, they need --yes and else change nothing, exit 2. No other flag is a yes.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { Config } from '../packages/cli/node_modules/@oclif/core/lib/index.js';
import * as answers from './fixtures/cli-answers.js';
import { typeInto } from './helpers/batch-project.js';
import { BIN, cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const { SR, SR_OLD, CD } = answers;
const SITE = 'my-site';
const live = SR;
const expect = { live };

const PLAN = {
  pageId: 'signs',
  path: '/signs',
  channels: ['live'],
  source: 'content',
  from: { document: null, nativeId: 'old', present: false },
  to: { document: null, nativeId: 'new', path: '/signs' },
  drops: null,
};

/** The words of a command, the change it sends, and with which input. */
const COMMANDS = [
  [['release', 'rollback', SR_OLD, '--expect', SR], 'channels.rollback', { site: SITE, to: SR_OLD, expect }],
  [['release', 'rollback', SR_OLD, '--latest-live'], 'channels.rollback', { site: SITE, to: SR_OLD, expect }],
  [
    ['release', 'rollback', '--input', JSON.stringify({ site: SITE, to: SR_OLD, expect })],
    'channels.rollback',
    { site: SITE, to: SR_OLD, expect },
  ],
  [['code', 'rollback', CD, '--expect', SR], 'code.rollback', { site: SITE, to: CD, expect }],
  [
    ['page', 'unpublish', 'home', 'help', '--expect', SR],
    'channels.unpublish',
    { site: SITE, pages: ['home', 'help'], expect },
  ],
  [['account', 'keys', 'revoke', 'ci_1'], 'account.keys.revoke', { key: 'ci_1' }],
  [['credential', 'rm', 'OLD_KEY'], 'credentials.remove', { name: 'OLD_KEY' }],
  [
    ['page', 'replace', '--path', '/signs', '--with', 'new'],
    'sources.replacePage',
    { site: SITE, path: '/signs', with: 'new', confirm: true, expect: { pageId: 'signs', from: 'old' } },
  ],
];

const HANDLERS = {
  'sites.list': () => answers.sitesList,
  'sites.status': () => answers.siteStatus,
  'channels.rollbackChanges': ({ to }) => ({
    live: SR,
    to,
    pages: [],
    pagesAfter: 1,
    code: { changes: true, live: 'cd_live', to: 'cd_old' },
  }),
  'channels.rollback': () => answers.operation('rollback', null, 'queued'),
  'channels.unpublish': () => answers.operation('unpublish', null, 'queued'),
  'code.rollback': () => answers.operation('code.rollback', null, 'queued'),
  'operations.wait': () => answers.operation('rollback', answers.releaseResult),
  'operations.get': () => answers.operation('rollback', answers.releaseResult),
  'account.keys.revoke': () => ({}),
  'credentials.remove': ({ name }) => ({ name, removed: true }),
  'sources.replacePage': () => ({ plan: PLAN, warnings: [], applied: false }),
  'sites.resetStoragePlan': () => ({ site: SITE, confirm: SITE, storageProblem: null }),
};

describe('commands that ask first', () => {
  let fake;
  let home;
  let env;
  before(async () => {
    fake = await startFakeCoreServer({ handlers: HANDLERS });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  after(async () => {
    await fake?.close();
    await home?.cleanup();
  });

  const cli = (args) => runCli(args, { env, cwd: home.cwd });
  const typed = (args, key, question) => typeInto(args, { env, cwd: home.cwd }, key, question, BIN);
  /** The changes that were sent; the plan of `page replace` is asked for with the same procedure. */
  const sent = (procedure) => fake.rpcCalls(procedure).filter(({ input }) => input.confirm !== false);

  for (const [args, procedure, input] of COMMANDS) {
    const name = args.filter((word) => !/[_{]/.test(word)).join(' ');

    test(`${name}: without a terminal and with --json nothing is sent, exit 2`, async () => {
      const count = sent(procedure).length;
      const plain = await cli(args);
      const json = await cli([...args, '--json']);
      const inTerminal = await typed([...args, '--json'], 'y', '?');
      assert.equal(sent(procedure).length, count, 'nothing was sent');
      assert.deepEqual([plain.code, json.code, inTerminal.code], [2, 2, 2]);
      assert.match(plain.stderr.replace(/\s*›?\s+/g, ' '), /add --yes\. Nothing was changed\./);
      for (const { stdout } of [json, inTerminal]) {
        assert.match(JSON.parse(stdout).error.message, /--json\): add --yes\. Nothing was changed\./);
      }
    });

    test(`${name}: --yes sends it, and so does a yes in a terminal; a no does not`, async () => {
      const count = sent(procedure).length;
      const agreed = await cli([...args, '--yes', '--json']);
      assert.equal(agreed.code, 0, agreed.stderr);
      assert.notEqual(agreed.json, null);
      assert.deepEqual(sent(procedure).at(-1).input, input);
      const no = await typed(args, 'n', '?');
      assert.equal(no.code, 0, no.stderr);
      assert.match(no.stdout, /Nothing was changed\./);
      assert.doesNotMatch(no.stdout, /\?/, 'the question is not in what stdout is piped to');
      assert.equal(sent(procedure).length, count + 1);
      const yes = await typed(args, 'y', '?');
      assert.equal(yes.code, 0, yes.stderr);
      assert.equal(sent(procedure).length, count + 2);
    });
  }

  test('--yes with a value is no yes, for every command that has the flag', async () => {
    const config = await Config.load(path.dirname(path.dirname(BIN)));
    const ids = config.commands.filter(({ flags }) => flags.yes !== undefined).map(({ id }) => id);
    assert.ok(ids.length >= 14, ids.join());
    const before = fake.requests.length;
    for (const id of ids) {
      for (const more of [[], ...(config.findCommand(id).enableJsonFlag ? [['--json']] : [])]) {
        const run = await cli([...id.split(':'), '--yes=false', ...more]);
        assert.equal(run.code, 2, `${id} ${more}: ${run.stdout}${run.stderr}`);
        const said = `${run.stdout}${run.stderr}`.replace(/\s*›?\s+/g, ' ');
        assert.match(said, /--yes=false: --yes takes no value; leave it out to say no\. Nothing was changed\./, id);
      }
    }
    assert.equal(fake.requests.length, before, 'no server was asked');
  });

  test('--yes=…: each form is refused, also beside --input and a plain --yes', async () => {
    const [, , [args, procedure]] = COMMANDS;
    const count = sent(procedure).length;
    for (const words of [['--yes=false'], ['--yes=0'], ['--yes='], ['--yes=true'], ['--yes', '--yes=false']]) {
      const run = await cli([...args, ...words, '--json']);
      assert.equal(run.code, 2, words.join(' '));
      assert.match(run.json.error.message, /--yes takes no value/);
    }
    assert.equal(sent(procedure).length, count);
  });

  test('a site and its storage: the id is typed, never where --json asks for an answer', async () => {
    for (const [command, procedure] of [
      ['delete', 'sites.delete'],
      ['reset-storage', 'sites.resetStorage'],
    ]) {
      const run = await typed(['site', command, '--json'], SITE, 'Type the site id');
      assert.equal(run.code, 2, run.stderr);
      assert.match(JSON.parse(run.stdout).error.message, /pass --confirm <site-id>/);
      assert.equal(fake.rpcCalls(procedure).length, 0);
    }
  });
});
