// The decision of a one-step rollback (packages/cli/src/rollback-decision.ts), in process with a fake core and a
// fake terminal question: it acts only on a yes (or --yes), never asks for --json alone, checks the role before
// asking, and the input it returns expects the live release the plan was read for. It never calls
// channels.rollback itself: the fake core has no such procedure, so any call would throw.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { StepBackNeedsYes, decideStepBack } from '../packages/cli/dist/rollback-decision.js';
import { StepBackRefused } from '../packages/cli/dist/rollback-step.js';

const LIVE = `sr_${'a'.repeat(32)}`;
const BEFORE = `sr_${'e'.repeat(32)}`;
const CD = `cd_${'b'.repeat(32)}`;
const PAGE = { id: 'about', path: '/about', title: 'About', change: 'changed', livePath: '/about', shared: null };
const PLAN = { live: LIVE, to: BEFORE, code: { changes: false, live: CD, to: CD }, pages: [PAGE], pagesAfter: 2 };
const STATUS = { live: { generation: 5, site_release: LIVE, parent: BEFORE } };

/** A core with the three reads of a step back; `calls` records them in order. */
function fakeCore({ plan = PLAN, allowed = true } = {}) {
  const calls = [];
  const core = {
    sites: {
      status: async (input) => (calls.push(['status', input]), STATUS),
      access: async () => (calls.push(['access']), { actions: { 'release.rollback': allowed } }),
    },
    channels: { rollbackChanges: async (input) => (calls.push(['plan', input]), plan) },
  };
  return { core, calls };
}

/** A terminal question that answers `answer` and records that it was asked. */
function terminal(answer, calls) {
  return async (question) => {
    calls.push(['asked', question]);
    return answer;
  };
}

const options = (overrides) => ({ yes: false, json: false, confirm: null, log: () => {}, ...overrides });

describe('one-step rollback: the decision', () => {
  test('a yes in the terminal: act, after the plan, expecting the live release it was read for', async () => {
    const { core, calls } = fakeCore();
    const lines = [];
    const confirm = terminal(true, calls);
    const decision = await decideStepBack(core, 'site', options({ confirm, log: (line) => lines.push(line) }));
    assert.deepEqual(decision, { kind: 'act', input: { site: 'site', to: BEFORE, expect: { live: LIVE } } });
    assert.deepEqual(
      calls.map(([name]) => name),
      ['status', 'plan', 'access', 'asked'],
    );
    assert.deepEqual(calls[1][1], { site: 'site', before: LIVE });
    assert.equal(calls[3][1], `Make ${BEFORE} live again?`);
    assert.match(lines[0], /^One step back on site: release 4/);
  });

  test('a no (or Enter on the default No, or a cancelled question) in the terminal: declined', async () => {
    const { core, calls } = fakeCore();
    const decision = await decideStepBack(core, 'site', options({ confirm: terminal(false, calls) }));
    assert.deepEqual(decision, { kind: 'declined', plan: PLAN });
  });

  test('no terminal and no --yes: refused as needing --yes, without asking', async () => {
    const { core } = fakeCore();
    await assert.rejects(decideStepBack(core, 'site', options()), StepBackNeedsYes);
  });

  test('--yes: act without asking', async () => {
    const { core, calls } = fakeCore();
    const decision = await decideStepBack(core, 'site', options({ yes: true, confirm: terminal(false, calls) }));
    assert.equal(decision.kind, 'act');
    assert.ok(!calls.some(([name]) => name === 'asked'));
  });

  test('--json without --yes: the plan, nothing printed, never asked, even in a terminal', async () => {
    const { core, calls } = fakeCore();
    const lines = [];
    const confirm = terminal(true, calls);
    const decision = await decideStepBack(core, 'site', options({ json: true, confirm, log: (l) => lines.push(l) }));
    assert.deepEqual(decision, { kind: 'shown', plan: PLAN });
    assert.deepEqual(lines, []);
    assert.ok(!calls.some(([name]) => name === 'asked'));
  });

  test('a role that may not roll back: refused before the question', async () => {
    const { core, calls } = fakeCore({ allowed: false });
    const confirm = terminal(true, calls);
    await assert.rejects(decideStepBack(core, 'site', options({ confirm })), StepBackRefused);
    assert.ok(!calls.some(([name]) => name === 'asked'));
  });

  test('nothing would change: shown, not asked, not acted on even with --yes', async () => {
    const { core, calls } = fakeCore({ plan: { ...PLAN, pages: [] } });
    const decision = await decideStepBack(core, 'site', options({ yes: true, confirm: terminal(true, calls) }));
    assert.equal(decision.kind, 'shown');
    assert.ok(!calls.some(([name]) => name === 'asked'));
  });

  test('live moved between the status and the plan: refused before the question', async () => {
    const { core, calls } = fakeCore({ plan: { ...PLAN, live: `sr_${'9'.repeat(32)}` } });
    const confirm = terminal(true, calls);
    await assert.rejects(decideStepBack(core, 'site', options({ confirm })), /Live changed/);
    assert.ok(!calls.some(([name]) => name === 'asked'));
  });
});
