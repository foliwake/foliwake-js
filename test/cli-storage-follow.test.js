// @foliwake/cli: following a storage move (reads until it ends, progress on change or every 30 s) and the
// target that `site move-storage` flags make.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  PROGRESS_EVERY_MS,
  followMove,
  moveEnded,
  progressReporter,
} from '../packages/cli/dist/storage-move-follow.js';
import { namesTarget, targetFromFlags } from '../packages/cli/dist/storage-target-flags.js';

import { moveView } from './fixtures/storage-answers.js';

test('a move has ended when it is done, stopped, failed, cancelled, gone or stalled', () => {
  for (const state of ['done', 'stopped', 'failed', 'cancelled']) assert.equal(moveEnded(moveView(state)), true);
  for (const state of ['running', 'stopping', 'finishing', 'cancelling'])
    assert.equal(moveEnded(moveView(state)), false);
  assert.equal(moveEnded(null), true);
  assert.equal(moveEnded(moveView('running', { stalled: true })), true);
});

test('followMove reads until the move ends, waiting between reads', async () => {
  const views = [moveView('running'), moveView('running'), moveView('done')];
  const seen = [];
  const sleeps = [];
  const read = async () => ({ site: 'my-site', move: views.shift() });
  const options = { pollMs: 5, sleep: async (ms) => sleeps.push(ms) };
  const answer = await followMove(read, (view) => seen.push(view.state), options);
  assert.equal(answer.move.state, 'done');
  assert.deepEqual(seen, ['running', 'running', 'done']);
  assert.deepEqual(sleeps, [5, 5]);
});

test('followMove also ends when stopWhen says so', async () => {
  const read = async () => ({ site: 'my-site', move: moveView('cancelling') });
  const stopWhen = async (view) => view.state === 'cancelling';
  const answer = await followMove(read, () => {}, { stopWhen, sleep: async () => assert.fail('no wait expected') });
  assert.equal(answer.move.state, 'cancelling');
});

test('progress is reported on a new state or step, else at most every 30 s', () => {
  let now = 0;
  const reported = [];
  const report = progressReporter(
    (view) => reported.push(`${view.state}/${view.step}`),
    () => now,
  );
  report(moveView('running'));
  now = 1_000;
  report(moveView('running'));
  report(moveView('running', { step: 'verify' }));
  now += PROGRESS_EVERY_MS;
  report(moveView('running', { step: 'verify' }));
  report(moveView('done'));
  assert.deepEqual(reported, ['running/copy', 'running/verify', 'running/verify', 'done/caches']);
});

test('the target flags make each kind; missing and stray flags are named', () => {
  const keys = { bucket: 'b-1', 'access-key-env': 'KEY_ID', 'secret-key-env': 'SECRET' };
  const target = { bucket: 'b-1', keyIdEnv: 'KEY_ID', secretEnv: 'SECRET' };
  assert.deepEqual(targetFromFlags({ to: 'local' }), { target: { kind: 'local' } });
  assert.deepEqual(targetFromFlags({ to: 's3', region: 'eu-central-1', ...keys }), {
    target: { kind: 's3', region: 'eu-central-1', ...target },
  });
  const other = { to: 'other', endpoint: 'https://s3.example.test', region: 'us-east-1', ...keys };
  assert.deepEqual(targetFromFlags(other), {
    target: { kind: 'other', endpoint: 'https://s3.example.test', region: 'us-east-1', ...target },
  });
  assert.deepEqual(targetFromFlags({ to: 's3', ...keys }), { problem: '--to s3 needs --region.' });
  assert.deepEqual(targetFromFlags({ to: 'r2', 'account-id': 'a', region: 'x', ...keys }), {
    problem: '--region does not apply to --to r2.',
  });
  assert.equal(namesTarget({ bucket: 'b-1' }), true);
  assert.equal(namesTarget({}), false);
});
