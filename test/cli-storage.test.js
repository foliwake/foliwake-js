// @foliwake/cli: the storage commands (`site storage`, `site move-storage`, `site cancel-move-storage`,
// `site remove-old-storage`) against a fake server driven by the contract's manifest. They send the inputs the
// engine's schemas take, print key variables by name only, and exit 1 unless the work ended well.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';

import { PROCEDURES } from '@foliwake/core-contract';

import * as storage from './fixtures/storage-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const { MOVE_ID, OLD_MOVE_ID, ACCOUNT_ID } = storage;

/** A secret value set in the CLI's own environment: no command reads it, prints it or sends it. */
const SECRET_VALUE = 'do-not-print-this-secret-0123';

const R2_FLAGS = [
  '--to',
  'r2',
  '--account-id',
  ACCOUNT_ID,
  '--bucket',
  'new-r2-bucket',
  '--access-key-env',
  'NEW_R2_KEY_ID',
  '--secret-key-env',
  'NEW_R2_SECRET',
];

const R2_TARGET = {
  kind: 'r2',
  accountId: ACCOUNT_ID,
  bucket: 'new-r2-bucket',
  keyIdEnv: 'NEW_R2_KEY_ID',
  secretEnv: 'NEW_R2_SECRET',
};

/** What the fake answers; each test changes what it needs. */
let answers;

function freshAnswers() {
  return {
    summary: storage.summary,
    check: storage.storageCheck,
    targetCheck: storage.targetCheck,
    plan: storage.plan,
    moves: [null],
    stopped: storage.moveView('stopping'),
    moveOperation: storage.storageOperation('site.move-storage', storage.moveResult),
    sideOperation: storage.storageOperation('site.cancel-storage-move', storage.cancelResult),
    removePlan: storage.removePlan,
    cancelOperation: storage.storageOperation('site.cancel-storage-move', undefined, 'running'),
  };
}

/** The next move view: each read takes one, the last one stays. */
function nextMove() {
  return answers.moves.length > 1 ? answers.moves.shift() : answers.moves[0];
}

const queued = (kind) => storage.storageOperation(kind, undefined, 'queued');

const HANDLERS = {
  'sites.list': () => ({ sites: [{ id: 'my-site', org: 'acme-org' }] }),
  'sites.storageSummary': () => answers.summary,
  'sites.checkStorage': () => answers.check,
  'sites.checkStorageTarget': () => answers.targetCheck,
  'sites.moveStoragePlan': () => answers.plan,
  'sites.moveStorage': () => queued('site.move-storage'),
  'sites.storageMove': () => ({ site: 'my-site', move: nextMove() }),
  'sites.stopStorageMove': () => answers.stopped,
  'sites.resumeStorageMove': () => queued('site.move-storage'),
  'sites.cancelStorageMove': () => queued('site.cancel-storage-move'),
  'sites.removePreviousStoragePlan': () => answers.removePlan,
  'sites.removePreviousStorage': () => queued('site.remove-old-storage'),
  'operations.get': (input) => (input.id === 'op_cancel' ? answers.cancelOperation : answers.moveOperation),
  'operations.wait': () => answers.sideOperation,
};

describe('storage commands against a server', () => {
  let fake;
  let home;
  let env;
  before(async () => {
    fake = await startFakeCoreServer({ handlers: { ...HANDLERS } });
    home = await cliHome();
    env = {
      ...home.env,
      FOLIWAKE_SERVER: fake.origin,
      FOLIWAKE_TOKEN: FAKE_TOKEN,
      NEW_R2_SECRET: SECRET_VALUE,
      MY_SITE_R2_SECRET: SECRET_VALUE,
    };
  });
  after(async () => {
    await fake.close();
    await home.cleanup();
  });
  beforeEach(() => {
    answers = freshAnswers();
    fake.requests.length = 0;
  });
  const cli = (args) => runCli(args, { env, cwd: home.cwd });
  const lastInput = (procedure) => fake.rpcCalls(procedure).at(-1)?.input;

  /** No answer or request holds the secret value of the CLI's environment. */
  function assertNoSecret(run) {
    assert.ok(!run.stdout.includes(SECRET_VALUE) && !run.stderr.includes(SECRET_VALUE), 'printed a secret');
    assert.ok(!JSON.stringify(fake.requests).includes(SECRET_VALUE), 'sent a secret');
  }

  test('site storage: where, keys by name, usage, last check, the old copy and why it cannot move', async () => {
    const run = await cli(['site', 'storage']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(run.stdout.split('\n').slice(0, 2), [
      'Storage of site my-site: Cloudflare R2',
      '  Bucket     my-site-r2',
    ]);
    assert.match(run.stdout, /^ {2}Keys {7}MY_SITE_R2_KEY_ID: set · MY_SITE_R2_SECRET: missing$/m);
    assert.match(run.stdout, /^ {2}Usage {6}1,200 file\(s\), 50\.0 MiB/m);
    assert.match(run.stdout, /^ {2}Old copy {3}this server's disk \(folder \/data\/storage\/my-site\): 1,100 file/m);
    assert.match(run.stdout, /cannot move now: STORAGE_PREVIOUS_KEPT: The old copy is kept\./);
    assert.deepEqual(lastInput('sites.storageSummary'), { site: 'my-site' });
    assertNoSecret(run);
    const json = await cli(['site', 'storage', '--json']);
    assert.deepEqual(json.json, { summary: storage.summary, move: null });
  });

  test('site storage: an organisation admin sees no bucket or keys', async () => {
    answers.summary = { site: 'my-site', kind: 'r2', details: 'hidden', keys: null, usage: null, lastCheck: null };
    Object.assign(answers.summary, { previous: null, canMove: true });
    const run = await cli(['site', 'storage']);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /Where {6}shown to the installation's owner only/);
    assert.doesNotMatch(run.stdout, /Bucket|Keys/);
  });

  test('site storage --check: each step of Check now; a failed check exits 1', async () => {
    const run = await cli(['site', 'storage', '--check']);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^Check of the site's storage \(Cloudflare R2\): passed/m);
    assert.match(run.stdout, /^ {2}ok {6}conditional$/m);
    assert.deepEqual(lastInput('sites.checkStorage'), { site: 'my-site' });
    answers.check = { ...storage.storageCheck, ok: false, usage: null };
    answers.check.steps = [{ id: 'env', ok: false, variable: 'secretEnv' }];
    const failed = await cli(['site', 'storage', '--check', '--json']);
    assert.equal(failed.code, 1);
    assert.equal(failed.json.check.ok, false);
  });

  test('site storage shows an unfinished move; --wait follows it to its end', async () => {
    answers.moves = [storage.moveView('running')];
    const shown = await cli(['site', 'storage']);
    assert.match(
      shown.stdout,
      new RegExp(`^Storage move ${MOVE_ID} \\(this server's disk → Cloudflare R2\\): running`, 'm'),
    );
    assert.match(
      shown.stdout,
      /^ {2}running, step copy: 600 of 1,200 file\(s\) copied, 500 checked, 25\.0 MiB of 50\.0 MiB$/m,
    );
    assert.match(shown.stdout, /Next: stop it: `foliwake site move-storage --stop`\./);
    answers.moves = [storage.moveView('running'), storage.moveView('done')];
    const followed = await cli(['site', 'storage', '--wait']);
    assert.equal(followed.code, 0, followed.stderr);
    assert.match(followed.stdout, /^Moved: site my-site now uses Cloudflare R2; 1,200 file\(s\) checked/m);
  });

  test('site storage --wait judges a move that has already ended: only done or cancelled exits 0', async () => {
    const cases = [
      [storage.moveView('failed'), 1],
      [storage.moveView('stopped'), 1],
      [storage.moveView('failed', { stalled: true }), 1],
      [storage.moveView('done'), 0],
      [storage.moveView('cancelled'), 0],
    ];
    for (const [view, code] of cases) {
      answers.moves = [view];
      const run = await cli(['site', 'storage', '--wait']);
      assert.equal(run.code, code, `${view.state} (stalled: ${view.stalled}): ${run.stderr}`);
      assert.doesNotMatch(run.stdout, /Following the move/);
    }
  });

  test('site storage --wait stops on a cancel whose operation ended without cancelling the move', async () => {
    const cancelling = storage.moveView('cancelling', {
      operation: 'op_cancel',
      can: { stop: false, resume: false, cancel: true },
    });
    const error = { code: 'STORAGE_CANCEL_INTERRUPTED', category: 'internal', retryable: true, message: 'Gone.' };
    answers.moves = [cancelling];
    const failed = storage.storageOperation('site.cancel-storage-move', undefined, 'failed');
    answers.cancelOperation = { ...failed, id: 'op_cancel', error };
    const stuck = await cli(['site', 'storage', '--wait']);
    assert.equal(stuck.code, 1);
    assert.deepEqual(lastInput('operations.get'), { site: 'my-site', id: 'op_cancel' });
    const head = `^The cancel of storage move ${MOVE_ID} did not finish`;
    assert.match(stuck.stdout, new RegExp(`${head} \\(operation op_cancel failed: STORAGE_CANCEL_INTERRUPTED`, 'm'));
    assert.match(stuck.stdout, /^Cancel again to go on: `foliwake site cancel-move-storage`\.$/m);
    assert.equal(fake.rpcCalls('sites.storageMove').length, 2, 'the move is read again before it is called stuck');
    answers.moves = [cancelling, storage.moveView('cancelled')];
    answers.cancelOperation = storage.storageOperation('site.cancel-storage-move', undefined, 'running');
    const ended = await cli(['site', 'storage', '--wait']);
    assert.equal(ended.code, 0, ended.stderr);
    assert.match(ended.stdout, /^The move was cancelled; the site keeps its storage\.$/m);
  });

  test('site storage --wait: a cancel that succeeds between the two reads is a success, not stuck', async () => {
    const cancelling = storage.moveView('cancelling', { operation: 'op_cancel' });
    answers.moves = [cancelling, storage.moveView('cancelled', { operation: 'op_cancel' })];
    const succeeded = storage.storageOperation('site.cancel-storage-move', storage.cancelResult);
    answers.cancelOperation = { ...succeeded, id: 'op_cancel' };
    const run = await cli(['site', 'storage', '--wait']);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^The move was cancelled; the site keeps its storage\.$/m);
    assert.doesNotMatch(run.stdout, /Cancel again/);
    assert.equal(fake.rpcCalls('sites.storageMove').length, 2);
  });

  test('publishing: PAUSED while a paused move runs, open again while it is cancelled', async () => {
    answers.moves = [storage.moveView('running', { pausePublishing: true })];
    const running = await cli(['site', 'storage']);
    assert.match(running.stdout, /^ {2}Publishing is PAUSED until the move ends or stops\.$/m);
    answers.moves = [storage.moveView('cancelling', { pausePublishing: true })];
    const cancelling = await cli(['site', 'storage']);
    assert.match(
      cancelling.stdout,
      /^ {2}Publishing was paused for this move; it is open again while the move is cancelled\.$/m,
    );
    assert.doesNotMatch(cancelling.stdout, /PAUSED/);
  });

  test('site move-storage --dry-run: checks the target and prints the plan; nothing moves', async () => {
    const run = await cli(['site', 'move-storage', ...R2_FLAGS, '--dry-run']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastInput('sites.checkStorageTarget'), { site: 'my-site', target: R2_TARGET });
    assert.deepEqual(lastInput('sites.moveStoragePlan'), { site: 'my-site', target: R2_TARGET });
    assert.match(run.stdout, /^Check of the new storage \(Cloudflare R2\) with the key in NEW_R2_KEY_ID: passed$/m);
    assert.match(run.stdout, /^ {2}To {9}Cloudflare R2 \(bucket new-r2-bucket, https:/m);
    assert.match(run.stdout, /^ {2}Includes {3}live, preview, 2 branch preview\(s\), 300 media file\(s\)/m);
    assert.match(run.stdout, /^ {2}Warning WORKER_MAY_READ_OLD_BUCKET: /m);
    assert.match(run.stdout, /^ {2}Publishing goes on during the copy/m);
    assert.equal(fake.rpcCalls('sites.moveStorage').length, 0);
    assertNoSecret(run);
  });

  test('site move-storage: flags that do not name a target exit 2 before any request', async () => {
    const missing = await cli(['site', 'move-storage', '--to', 'r2', '--bucket', 'b-1']);
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /--to r2 needs --account-id, --access-key-env, --secret-key-env\./);
    const stray = await cli(['site', 'move-storage', '--to', 'local', '--region', 'eu-central-1']);
    assert.equal(stray.code, 2);
    assert.match(stray.stderr, /--region does not apply to --to local\./);
    const none = await cli(['site', 'move-storage']);
    assert.equal(none.code, 2);
    assert.match(none.stderr, /Name the new storage with --to, or use --back, --resume or --stop\./);
    const both = await cli(['site', 'move-storage', '--stop', '--to', 'local']);
    assert.equal(both.code, 2);
    assert.equal(fake.rpcCalls('sites.checkStorageTarget').length, 0);
  });

  test('site move-storage: a failed check or a refused plan exits 1 and moves nothing', async () => {
    answers.targetCheck = storage.failedTargetCheck;
    const failed = await cli(['site', 'move-storage', '--to', 'local', '--yes']);
    assert.equal(failed.code, 1);
    assert.match(failed.stdout, /^ {2}FAILED {2}reach STORAGE_TARGET_CHECK_FAILED: The bucket refused the key\.$/m);
    assert.match(failed.stdout, /^ {2}not run {1}list$/m);
    assert.equal(fake.rpcCalls('sites.moveStoragePlan').length, 0);
    answers.targetCheck = storage.targetCheck;
    answers.plan = storage.refusedPlan;
    const refused = await cli(['site', 'move-storage', '--to', 'local', '--yes', '--json']);
    assert.equal(refused.code, 1);
    assert.deepEqual(refused.json, storage.refusedPlan);
    assert.equal(fake.rpcCalls('sites.moveStorage').length, 0);
  });

  test('site move-storage without a terminal needs --confirm or --yes', async () => {
    const run = await cli(['site', 'move-storage', '--to', 'local']);
    assert.equal(run.code, 2);
    assert.match(run.stderr, /Not a terminal: pass --confirm <site-id> or --yes to go on/);
    assert.equal(fake.rpcCalls('sites.moveStorage').length, 0);
  });

  test('site move-storage --pause-publishing: moves by the plan, follows to done; --json: the last view', async () => {
    answers.moves = [storage.moveView('done', { pausePublishing: true })];
    const args = ['site', 'move-storage', ...R2_FLAGS, '--confirm', 'my-site', '--pause-publishing'];
    const run = await cli(args);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastInput('sites.moveStorage'), {
      site: 'my-site',
      target: R2_TARGET,
      confirm: 'my-site',
      expect: { from: 'fp_local_0123' },
      pausePublishing: true,
    });
    assert.match(run.stdout, /^ {2}Publishing PAUSED for the whole move \(--pause-publishing\)/m);
    assert.match(
      run.stdout,
      /^Moved: site my-site now uses Cloudflare R2; 1,200 file\(s\) checked \(1,150 copied, 50/m,
    );
    assert.match(run.stdout, /^ {2}Publishing was paused for this move and is open again\.$/m);
    assert.match(run.stdout, /^ {2}Cache refresh failed for: cloudflare\./m);
    assert.match(run.stdout, /remove it with `foliwake site remove-old-storage`, or move back/);
    assert.deepEqual(lastInput('operations.get'), { site: 'my-site', id: 'op_move' });
    assertNoSecret(run);
    const json = await cli([...args, '--json']);
    assert.deepEqual(json.json, { site: 'my-site', move: answers.moves[0] });
  });

  test('site move-storage --yes confirms with the plan; publishing goes on unless asked', async () => {
    answers.moves = [storage.moveView('done')];
    const run = await cli(['site', 'move-storage', '--to', 'local', '--yes']);
    assert.equal(run.code, 0, run.stderr);
    const input = lastInput('sites.moveStorage');
    assert.equal(input.confirm, 'my-site');
    assert.equal('pausePublishing' in input, false);
  });

  test('site move-storage: a move that stops or fails exits 1 with what to do next', async () => {
    const error = {
      step: 'verify',
      code: 'STORAGE_MOVE_VERIFY_FAILED',
      message: 'A file differs.',
      at: 'T',
      attempts: 3,
    };
    answers.moves = [storage.moveView('failed', { error })];
    const run = await cli(['site', 'move-storage', '--to', 'local', '--yes']);
    assert.equal(run.code, 1);
    assert.match(run.stdout, /^The move did not finish\.$/m);
    assert.match(run.stdout, /^ {2}Error at verify \(T, 3 attempts\): STORAGE_MOVE_VERIFY_FAILED: A file differs\.$/m);
    assert.match(run.stdout, /resume it: `foliwake site move-storage --resume`/);
  });

  test('site move-storage --no-wait answers the operation', async () => {
    const run = await cli(['site', 'move-storage', '--to', 'local', '--yes', '--no-wait', '--json']);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.kind, 'site.move-storage');
    assert.equal(fake.rpcCalls('sites.storageMove').length, 0);
  });

  test('site move-storage --back moves to the kept old copy', async () => {
    answers.plan = { ...storage.plan, ontoPrevious: true };
    answers.moves = [storage.moveView('done')];
    const run = await cli(['site', 'move-storage', '--back', '--yes']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastInput('sites.moveStorage').target, { kind: 'previous' });
    assert.match(run.stdout, /Move back: only what the old copy lacks is copied/);
  });

  test('site move-storage --resume and --stop act on the site move', async () => {
    answers.moves = [storage.moveView('stopped'), storage.moveView('done')];
    const resumed = await cli(['site', 'move-storage', '--resume']);
    assert.equal(resumed.code, 0, resumed.stderr);
    assert.deepEqual(lastInput('sites.resumeStorageMove'), { site: 'my-site', move: MOVE_ID });
    answers.moves = [storage.moveView('running')];
    const stopped = await cli(['site', 'move-storage', '--stop']);
    assert.equal(stopped.code, 0, stopped.stderr);
    assert.deepEqual(lastInput('sites.stopStorageMove'), { site: 'my-site', move: MOVE_ID });
    assert.match(stopped.stdout, /^Stopping: the move stops after the files in flight, before its switch\./m);
    const flags = await cli(['site', 'move-storage', '--resume', '--pause-publishing']);
    assert.equal(flags.code, 2);
    answers.moves = [null];
    const none = await cli(['site', 'move-storage', '--stop']);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /Site my-site has no storage move\./);
  });

  test('site cancel-move-storage --yes cancels the move and says what was deleted', async () => {
    answers.moves = [storage.moveView('stopped')];
    const run = await cli(['site', 'cancel-move-storage', '--yes']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastInput('sites.cancelStorageMove'), { site: 'my-site', move: MOVE_ID });
    assert.match(run.stdout, new RegExp(`^Storage move ${MOVE_ID} cancelled: 600 file\\(s\\) it had copied`, 'm'));
    const asked = await cli(['site', 'cancel-move-storage']);
    assert.equal(asked.code, 2);
    assert.match(asked.stderr, /Not a terminal: pass --yes/);
  });

  test('site remove-old-storage: the plan, the typed site id, the old copy removed', async () => {
    answers.sideOperation = storage.storageOperation('site.remove-old-storage', storage.removeResult);
    const dry = await cli(['site', 'remove-old-storage', '--dry-run']);
    assert.equal(dry.code, 0, dry.stderr);
    assert.match(dry.stdout, /^ {2}Files {6}1,100 \(48\.0 MiB\) as copied at .*: all DELETED\.$/m);
    assert.equal(fake.rpcCalls('sites.removePreviousStorage').length, 0);
    const run = await cli(['site', 'remove-old-storage', '--confirm', 'my-site']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastInput('sites.removePreviousStorage'), {
      site: 'my-site',
      confirm: 'my-site',
      previous: OLD_MOVE_ID,
    });
    assert.match(run.stdout, /^Old copy of site my-site removed: 1,100 file\(s\) deleted from this server's disk\.$/m);
    answers.removePlan = { ...storage.removePlan, problem: storage.refusedPlan.problem };
    const refused = await cli(['site', 'remove-old-storage', '--confirm', 'my-site']);
    assert.equal(refused.code, 1);
    assert.match(refused.stdout, /^Refused now: STORAGE_MOVING: /m);
  });
});

test('a server without storage moves: the command says it is older than the CLI', async () => {
  const manifest = { ...PROCEDURES };
  delete manifest['sites.storageSummary'];
  const fake = await startFakeCoreServer({ handlers: { ...HANDLERS }, manifest });
  const home = await cliHome();
  try {
    const env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    answers = freshAnswers();
    const run = await runCli(['site', 'storage', '--site', 'my-site'], { env, cwd: home.cwd });
    assert.equal(run.code, 1);
    assert.match(run.stderr, /PROCEDURE_UNKNOWN: /);
    assert.match(run.stderr, /The server is older than this CLI/);
  } finally {
    await fake.close();
    await home.cleanup();
  }
});
