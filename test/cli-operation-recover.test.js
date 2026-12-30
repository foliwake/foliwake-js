// `foliwake operation recover` names what it may bring live and asks first (packages/cli/src/recovery/): only what was
// shown and agreed to is sent as `liveWrites`. Where nothing may go live, nothing is asked.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, beforeEach, describe, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { BIN, CLEAN_ENV, cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, failure, startFakeCoreServer } from './helpers/fake-core-server.js';

const { SR_OLD, CD, openWrite } = answers;
const AS_TERMINAL = new URL('./fixtures/as-terminal.mjs', import.meta.url).href;
const SITE = 'my-site';
const idOf = (digit) => `op_${digit.repeat(32)}`;
const writeOf = (digit, more = {}) => ({ ...openWrite, operation_id: idOf(digit), ...more });
const COMMAND = ['operation', 'recover', '--wait', '--wait-timeout', '5'];

const invalid = (path, message) => {
  const error = failure('INVALID_INPUT', 'invalid', 'The input of this operation is not valid.', 400);
  error.coreError.fields = [{ path, message }];
  return error;
};

/** The site of the server: `open` stopped on their way; `atNext` runs before the next recovery is answered. */
const site = {};
const reset = () => Object.assign(site, { open: [], done: [], isOlder: false, unread: null, pending: 0, atNext: [] });

function status() {
  if (site.unread) throw failure(site.unread, 'unavailable', 'The storage does not answer.', 503);
  return { ...answers.siteStatus, operations: [...site.done, ...site.open] };
}

function recover({ liveWrites }) {
  site.atNext.shift()?.();
  if (site.isOlder && liveWrites) throw invalid('', 'holds an unknown key');
  const isLive = ({ kind }) => !['preview', 'recovery_purge'].includes(kind);
  const isUnasked = ({ operation_id: id }) => liveWrites && !liveWrites.includes(id);
  if (site.open.some((write) => isLive(write) && isUnasked(write))) {
    throw failure('RECOVERY_NOT_CONFIRMED', 'conflict', '1 interrupted change(s) of live were not confirmed.');
  }
  const state = site.pending ? 'pending' : 'done';
  const cacheRefresh = { state, processed: 1, notRequired: 0, pending: site.pending, held: 0, reason: null };
  const engine = { interrupted: site.open.length, branches: 0, blockWarnings: [], live: null };
  site.open = [];
  return {
    site: SITE,
    operations: [],
    engine: { ...engine, pendingInvalidations: site.pending, cacheRefresh: { ...cacheRefresh, timeoutMs: 5000 } },
  };
}

describe('operation recover', () => {
  let fake;
  let home;
  let env;
  before(async () => {
    const handlers = { 'sites.list': () => answers.sitesList, 'sites.status': status, 'operations.recover': recover };
    fake = await startFakeCoreServer({ handlers });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  after(async () => {
    await fake?.close();
    await home?.cleanup();
  });
  beforeEach(() => {
    reset();
    fake.requests.length = 0;
  });

  const cli = (...args) => runCli([...COMMAND, ...args], { env, cwd: home.cwd });
  const sent = () => fake.rpcCalls('operations.recover').map(({ input }) => input.liveWrites);
  const oneLine = (text) => text.replace(/\s*›?\s+/g, ' ');
  const withYes = (...more) =>
    [`foliwake operation recover --site ${SITE} --server ${fake.origin} --wait --wait-timeout 5`, ...more].join(' ');

  /** Runs the command as in a terminal; each step waits for its words after those of the step before. */
  function inTerminal(args, steps) {
    const options = { cwd: home.cwd, env: { ...CLEAN_ENV, NO_COLOR: '1', ...env } };
    const child = spawn(process.execPath, ['--import', AS_TERMINAL, BIN, ...COMMAND, ...args], options);
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    const left = [...steps];
    let [stdout, stderr, from] = ['', '', 0];
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (left.length === 0 || !left[0].words.test(stderr.slice(from))) return;
      from = stderr.length;
      child.stdin.write(left.shift().key);
      if (left.length === 0) child.stdin.end();
    });
    return new Promise((resolve) =>
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      }),
    );
  }
  const FIRST = /Finish it\?/;
  const SECOND = /This is the list now[^]*Finish it\?/;

  test('nothing may go live: nothing is asked and nothing can go live, also without a terminal', async () => {
    site.open = [writeOf('1', { kind: 'preview' }), writeOf('2', { kind: 'recovery_purge' })];
    const run = await cli();
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(sent(), [[]]);
    assert.doesNotMatch(run.stderr, /go live/);
    site.pending = 2;
    const pending = await cli('--json');
    assert.equal(pending.code, 3, 'cache work that waits is told as before');
    assert.equal(pending.json.engine.cacheRefresh.pending, 2);
  });

  test('without a terminal: exit 2, the list and the command with --yes, which works', async () => {
    site.open = [writeOf('1', { redirects: true })];
    const run = await cli();
    assert.equal(run.code, 2, run.stderr);
    assert.deepEqual(sent(), [[]], 'the request agreed to nothing');
    const text = 'Publication of 2 pages: help, about, and redirects (started 2026-';
    assert.ok(run.stderr.includes(`  - ${text}`), run.stderr);
    assert.match(oneLine(run.stderr), /nobody can be asked here .*: add --yes\. Nothing was changed\./);
    assert.ok(run.stderr.includes(`\n  ${withYes('--yes')}\n`), run.stderr);

    const [, ...words] = withYes('--yes').split(' ');
    const again = await runCli(words, { env, cwd: home.cwd });
    assert.equal(again.code, 0, again.stderr);
    assert.deepEqual(sent().at(-1), [idOf('1')]);
  });

  test('--json: exit 2, and the answer has the list and the command', async () => {
    site.open = [writeOf('1')];
    const { code, json } = await cli('--json');
    assert.equal(code, 2);
    assert.match(json.error.message, /add --yes\. Nothing was changed\./);
    assert.equal(json.command, withYes('--json', '--yes'));
    const { text, ...write } = json.mayGoLive[0];
    const { pages, created_at: startedAt } = openWrite;
    assert.deepEqual(write, { id: idOf('1'), kind: 'content_publish', pages, startedAt, redirects: false });
    assert.match(text, /^Publication of 2 pages: help, about \(started /);
    const agreed = await cli('--json', '--yes');
    assert.equal(agreed.code, 0, agreed.stderr);
    assert.equal(agreed.json.engine.interrupted, 1);
    assert.equal(agreed.json.mayGoLive, undefined);
  });

  test('--input: the printed command keeps it, and its liveWrites are never exceeded', async () => {
    site.open = [writeOf('1'), writeOf('2')];
    const input = JSON.stringify({ site: SITE, waitMs: null });
    const recoverWith = (json, ...more) =>
      runCli(['operation', 'recover', '--input', json, ...more], { env, cwd: home.cwd });
    const refused = await recoverWith(input, '--json');
    const command = `foliwake operation recover --input '${input}' --server ${fake.origin} --json --yes`;
    assert.equal(refused.json.command, command);
    const named = JSON.stringify({ site: SITE, waitMs: null, liveWrites: [idOf('1')] });
    const less = await recoverWith(named, '--json', '--yes');
    assert.equal(less.code, 1);
    assert.equal(less.json.error.code, 'RECOVERY_NOT_CONFIRMED');
    assert.deepEqual(sent(), [[], []]);
  });

  test('in a terminal: a no changes nothing, a yes sends exactly what was shown', async () => {
    site.open = [writeOf('1'), writeOf('2', { kind: 'unpublish' }), writeOf('3', { kind: 'preview' })];
    const no = await inTerminal([], [{ words: FIRST, key: 'n' }]);
    assert.equal(no.code, 0, no.stderr);
    assert.match(no.stdout, /Nothing was changed\./);
    assert.deepEqual(sent(), [[]]);
    const yes = await inTerminal([], [{ words: FIRST, key: 'y' }]);
    assert.equal(yes.code, 0, yes.stderr);
    assert.match(yes.stdout, /^Recovered\. 3 interrupted/m);
    assert.deepEqual(sent().at(-1), [idOf('1'), idOf('2')]);
  });

  test('another change stopped after the yes: asked again with the new list', async () => {
    site.open = [writeOf('1')];
    const another = () => site.open.push(writeOf('2', { pages: ['news'] }));
    site.atNext = [null, another];
    const steps = [FIRST, SECOND].map((words) => ({ words, key: 'y' }));
    const run = await inTerminal([], steps);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stderr, /This is the list now\.[^]*Publication of 1 page: news/);
    assert.deepEqual(sent(), [[], [idOf('1')], [idOf('1'), idOf('2')]]);
  });

  test('--yes is for the first list alone: without a terminal a new one is refused, exit 2', async () => {
    site.open = [writeOf('1')];
    site.atNext = [null, () => site.open.push(writeOf('2'))];
    const run = await cli('--yes', '--json');
    assert.equal(run.code, 2, run.stderr);
    assert.match(run.json.error.message, /no longer what --yes agreed to.* Nothing was changed\./);
    assert.deepEqual(
      run.json.mayGoLive.map(({ id }) => id),
      [idOf('1'), idOf('2')],
    );
    assert.deepEqual(sent(), [[], [idOf('1')]]);
  });

  test('a refusal that the list does not explain ends with the error of the server, not in a loop', async () => {
    site.open = [writeOf('1')];
    fake.handlers['sites.status'] = () => answers.siteStatus;
    const run = await cli('--yes', '--json');
    fake.handlers['sites.status'] = status;
    assert.equal(run.code, 1);
    assert.equal(run.json.error.code, 'RECOVERY_NOT_CONFIRMED');
    assert.equal(sent().length, 1);
  });

  test('the list cannot be read: said so; only a yes goes on, and then for all of them', async () => {
    site.open = [writeOf('1')];
    site.unread = 'STORE_UNAVAILABLE';
    const refused = await cli('--json');
    assert.equal(refused.code, 2);
    assert.equal(refused.json.mayGoLive, null);
    assert.match(refused.stderr, /could not be read: STORE_UNAVAILABLE: The storage does not answer\./);
    const agreed = await cli('--yes');
    assert.equal(agreed.code, 0, agreed.stderr);
    assert.deepEqual(sent(), [[], [], undefined]);
  });

  test('an older server: works as before without --yes, and it is said that nobody can be asked', async () => {
    site.isOlder = true;
    site.open = [writeOf('1')];
    const run = await cli();
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stderr, /This server is older than this command and cannot tell what may go live/);
    assert.deepEqual(sent(), [[], undefined]);
  });

  test('a wrong field of --input is not taken for an older server', async () => {
    fake.handlers['operations.recover'] = () => {
      throw invalid('', 'holds an unknown key');
    };
    const input = JSON.stringify({ site: SITE, waitMs: null, typo: 1 });
    const run = await runCli(['operation', 'recover', '--input', input], { env, cwd: home.cwd });
    fake.handlers['operations.recover'] = recover;
    assert.equal(run.code, 1);
    assert.doesNotMatch(run.stderr, /older than/);
    assert.equal(sent().length, 1);
  });

  test('each kind says what it is, with its version or commit', async () => {
    const code = { code_release: CD, source_revision: `git:${'7af01c2'.padEnd(40, '0')}` };
    site.done = [writeOf('9', { state: 'done', site_release: SR_OLD, generation: 4 })];
    const KINDS = [
      [{ kind: 'content_publish', pages: [], redirects: true }, 'Publication of redirects only'],
      [
        { kind: 'unpublish', pages: ['help'], redirects: true },
        'Taking off live 1 page: help, with a change of redirects',
      ],
      [
        { kind: 'rollback_full', rollback_to: SR_OLD },
        `Making release 4 (${SR_OLD}) live again, its pages and its code`,
      ],
      [{ kind: 'code_release', ...code }, 'New site code 7af01c2 for every live page'],
      [
        { kind: 'rollback_code', rollback_to: `cd_${'e'.repeat(64)}` },
        `Earlier site code cd_${'e'.repeat(64)} for every live page`,
      ],
      [{ kind: 'site_migration', ...code }, 'New site code 7af01c2, and every page of the site as prepared with it'],
      [{ kind: 'something_new' }, 'A change to live (something_new)'],
    ];
    site.open = KINDS.map(([write], at) => writeOf(String(at + 1), write));
    const { json } = await cli('--json');
    assert.deepEqual(
      json.mayGoLive.map(({ text }) => text.replace(/ \(started \d{4}-\d\d-\d\d \d\d:\d\d UTC\)$/, '')),
      KINDS.map(([, text]) => text),
    );
  });
});
