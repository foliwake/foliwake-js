// `foliwake source remove` against a fake server: what the plan shows, what is asked and sent, and where it goes on
// after an interruption, a lost answer or a plan that changed. A terminal is played by pipes (as-terminal.mjs).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, describe, test } from 'node:test';

import { PROCEDURES } from '@foliwake/core-contract';

import { BIN, CLEAN_ENV, cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN } from './helpers/fake-core-server.js';
import { REMOVABLE, SITE, SOURCE, planOf, removalServer } from './helpers/fake-source-removal.js';

const AS_TERMINAL = new URL('./fixtures/as-terminal.mjs', import.meta.url).href;
const REMOVE = 'sources.remove';
const PREVIEW = 'channels.preview';
const WHOLE = [REMOVE, PREVIEW, REMOVE];
const TYPE_ID = /Type the source id/;
const WRITE_BACK = /Type "write back" to repair the lost removals of/;
const CONFIRM = ['--confirm', SOURCE];
const RETIRED = { retired: '2026-12-28T10:00:00.000Z', inSettings: false };
/** What a terminal obeys: an escape sequence, its one-character form, and a change of the text's direction. */
const STEERING = /[\u001b\u009b\u202e]/;

let home;
before(async () => {
  home = await cliHome();
});
after(() => home?.cleanup());

const lineOf = (server, args) => ['source', 'remove', SOURCE, '--site', SITE, '--server', server.origin, ...args];
const envOf = (server) => ({ ...home.env, FOLIWAKE_SERVER: server.origin, FOLIWAKE_TOKEN: FAKE_TOKEN });

async function siteFor(t, options) {
  const server = await removalServer(options);
  t.after(() => server.close());
  return server;
}

const run = (server, ...args) => runCli(lineOf(server, args), { cwd: home.cwd, env: envOf(server) });

/** The command in a terminal; `answers`: [question, what is typed], in their order. */
function typed(server, answers, ...args) {
  const child = spawn(process.execPath, ['--import', AS_TERMINAL, BIN, ...lineOf(server, args)], {
    cwd: home.cwd,
    env: { ...CLEAN_ENV, ...envOf(server) },
    timeout: 20_000,
  });
  const left = [...answers];
  let stdout = '';
  let stderr = '';
  let read = 0;
  let atQuestion = null;
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    if (left.length === 0 || !left[0][0].test(stderr.slice(read))) return;
    read = stderr.length;
    const [, text] = left.shift();
    const isLast = left.length === 0;
    // The command waits now: what is on stdout stood there before the first question was answered.
    setTimeout(() => (atQuestion ??= stdout), 50);
    setTimeout(() => (isLast ? child.stdin.end(text) : child.stdin.write(text)), 50);
  });
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, stdout, stderr, left, atQuestion })));
}

const blockedBy = (code, message) => ({ code, message, pages: [{ id: 'a1', path: '/old/a' }], more: 4 });

describe('source remove --dry-run', () => {
  test('shows what goes, what stays, the warnings and the next step, and writes nothing', async (t) => {
    const server = await siteFor(t);
    const { code, stdout, stderr } = await run(server, '--dry-run');
    assert.equal(code, 0, stderr);
    assert.match(stdout, /What goes:\n {2}its entry in the settings\n {2}3 pages from the preview\n/);
    assert.match(stdout, /2 snapshots, 2\.0 KB; about a week after the removal/);
    assert.match(stdout, /What stays:[^]*never used again[^]*OLD_DOCS_TOKEN/);
    assert.match(stdout, /! SOURCE_REMOVE_FINAL: A removal cannot be undone\./);
    assert.match(stdout, /Next: take the source out/);
    assert.match(stdout, /Nothing was changed\. `foliwake source remove old-docs --site my-site --server http/);
    assert.deepEqual(server.written(), []);
  });

  test('every reason that blocks it, with its pages: exit 1, with and without --confirm', async (t) => {
    const refusals = [
      blockedBy('SOURCE_REMOVE_PAGES_LIVE', 'Take them off live first: foliwake page unpublish a1'),
      blockedBy('SOURCE_REMOVE_CODE_WAITS', 'Release it first.'),
    ];
    const server = await siteFor(t, { state: { refusals } });
    for (const args of [['--dry-run'], CONFIRM, []]) {
      const { code, stdout } = await run(server, ...args);
      assert.equal(code, 1);
      assert.match(stdout, /SOURCE_REMOVE_PAGES_LIVE: Take them off live first: foliwake page unpublish a1/);
      assert.match(stdout, /\/old\/a {2}\(a1\)\n {4}and 4 more\n {2}SOURCE_REMOVE_CODE_WAITS/);
      assert.match(stdout, /Blocked: settle what is named above/);
    }
    assert.deepEqual(server.written(), []);
  });

  test('--json is one object with the plan', async (t) => {
    const server = await siteFor(t);
    const { code, json } = await run(server, '--dry-run', '--json');
    assert.equal(code, 0);
    assert.deepEqual(json, {
      site: SITE,
      source: SOURCE,
      outcome: 'planned',
      steps: [],
      preview: null,
      plan: planOf(server.state),
    });
  });
});

describe('source remove: the yes', () => {
  test('without a terminal and without --confirm, or with another id: exit 2, nothing written', async (t) => {
    const server = await siteFor(t);
    const plain = await run(server);
    assert.equal(plain.code, 2);
    assert.match(plain.stdout, /What goes:/);
    assert.match(plain.stderr.replace(/\s*›?\s+/g, ' '), /pass --confirm old-docs to remove the source/);
    const asJson = await run(server, '--json');
    assert.equal(asJson.code, 2);
    assert.match(asJson.json.error.message, /pass --confirm old-docs/);
    const other = await run(server, '--confirm', 'docs');
    assert.equal(other.code, 2);
    assert.deepEqual(server.written(), []);
  });

  test('in a terminal the id is typed after the plan; another word changes nothing', async (t) => {
    const server = await siteFor(t);
    const wrong = await typed(server, [[TYPE_ID, 'yes\r']]);
    assert.equal(wrong.code, 1, wrong.stderr);
    assert.match(wrong.atQuestion, /What goes:[^]*What stays:[^]*Next:/, 'the plan stands before the question');
    assert.doesNotMatch(wrong.atQuestion, /Nothing was changed/);
    assert.match(wrong.stderr, /Type the source id/);
    assert.match(wrong.stdout, /What goes:[^]*Nothing was changed\./);
    assert.deepEqual(server.written(), []);
    const right = await typed(server, [[TYPE_ID, `${SOURCE}\r`]]);
    assert.equal(right.code, 0, right.stderr);
    assert.deepEqual(server.written(), WHOLE);
    assert.deepEqual(right.left, []);
  });

  test('a closed terminal is no yes, and no success', async (t) => {
    const lost = ['older'];
    for (const [state, answers, written] of [
      [{}, [[TYPE_ID, '']], []],
      [{ lost }, [[WRITE_BACK, '']], []],
      [
        { lost },
        [
          [WRITE_BACK, 'write back\r'],
          [TYPE_ID, ''],
        ],
        [REMOVE],
      ],
    ]) {
      const server = await siteFor(t, { state });
      const { code, left } = await typed(server, answers);
      assert.equal(code, 1);
      assert.deepEqual(left, []);
      assert.deepEqual(server.written(), written);
    }
  });

  test('neither the source id nor a stray key agrees to a repair', async (t) => {
    for (const answer of [`${SOURCE}\r`, 'repair\r', 'y\r', 'l\r', '\r']) {
      const server = await siteFor(t, { state: { lost: ['older'] } });
      const { code } = await typed(server, [[WRITE_BACK, answer]]);
      assert.equal(code, 1);
      assert.deepEqual(server.written(), [], answer);
    }
  });
});

describe('source remove: the steps', () => {
  test('remove, a preview of every page, compare; each `expect` is that of the plan; never a publication', async (t) => {
    const server = await siteFor(t);
    const { code, json, stderr } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 0, stderr);
    assert.deepEqual(json.steps, ['remove', 'preview', 'compare']);
    assert.equal(json.outcome, 'waiting');
    assert.equal(json.plan.files.removableAfter, REMOVABLE);
    assert.deepEqual(server.writes, [
      {
        name: REMOVE,
        input: { site: SITE, source: SOURCE, expect: { revision: 'sha256:1', preview: 'sr_1', repair: [] } },
      },
      { name: PREVIEW, input: { site: SITE, pages: null, expect: { preview: 'sr_1' } } },
      {
        name: REMOVE,
        input: { site: SITE, source: SOURCE, expect: { revision: 'sha256:2', preview: 'sr_op_1', repair: [] } },
      },
    ]);
    const called = new Set(server.requests.map(({ path }) => path.replace('/api/rpc/', '')));
    const publishing = [...called].filter((name) => /publish|release|rollback/.test(name));
    assert.deepEqual(publishing, []);
  });

  test('a preview that differs stops it, with the difference; it is made once', async (t) => {
    const difference = 'The preview does not hold 1 page(s) it should: home.';
    const server = await siteFor(t, { state: { difference } });
    const { code, stdout } = await run(server, ...CONFIRM);
    assert.equal(code, 1);
    assert.match(stdout, /Stopped, the preview is not as it should be: The preview does not hold 1 page\(s\).*home/);
    assert.deepEqual(server.written(), [REMOVE, PREVIEW]);
    const asJson = await run(server, ...CONFIRM, '--json');
    assert.equal(asJson.code, 1);
    assert.equal(asJson.json.outcome, 'differs');
    assert.equal(asJson.json.plan.preview.problem, difference);
  });

  test('a preview that fails ends it with the reason and what was done', async (t) => {
    const previewError = { code: 'BUILD_FAILED', category: 'refused', retryable: false, message: 'A page is broken.' };
    const server = await siteFor(t, { state: { previewError } });
    const { code, json } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 1);
    assert.equal(json.error.code, 'BUILD_FAILED');
    assert.match(json.error.message, /A page is broken\./);
    assert.deepEqual(json.steps, ['remove']);
    assert.equal(json.outcome, null);
    assert.deepEqual(server.written(), [REMOVE, PREVIEW]);
  });

  test('a step the server cannot finish is not tried for ever', async (t) => {
    const server = await siteFor(t, { state: { isStuck: true } });
    const { code, json } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 1);
    assert.equal(json.outcome, 'incomplete');
    assert.deepEqual(server.written(), [REMOVE]);
  });
});

describe('source remove: lost removals', () => {
  const lost = ['older'];

  test('--confirm agrees to the repair alone: it stops after it, with the new plan', async (t) => {
    const server = await siteFor(t, { state: { lost } });
    const { code, stdout } = await run(server, ...CONFIRM);
    assert.equal(code, 1);
    assert.match(stdout, /This is a repair, not the removal of source old-docs/);
    assert.match(
      stdout,
      /Stopped after the repair: a yes to it is no yes to the removal\. Go on with `foliwake source/,
    );
    assert.ok(stdout.indexOf('What goes:') > stdout.indexOf('were written back'), 'the new plan is shown');
    assert.deepEqual(server.written(), [REMOVE]);
    assert.deepEqual(server.writes[0].input.expect.repair, lost);
    assert.equal(server.state.retired, null);
    const again = await run(server, ...CONFIRM, '--json');
    assert.equal(again.code, 0);
    assert.deepEqual(again.json.steps, ['remove', 'preview', 'compare']);
  });

  test('in a terminal it asks for the repair, then again for the removal', async (t) => {
    const server = await siteFor(t, { state: { lost } });
    const onlyRepair = await typed(server, [
      [WRITE_BACK, 'write back\r'],
      [TYPE_ID, 'y\r'],
    ]);
    assert.equal(onlyRepair.code, 1, onlyRepair.stderr);
    assert.deepEqual(onlyRepair.left, [], 'asked twice');
    assert.deepEqual(server.written(), [REMOVE]);
    assert.equal(server.state.retired, null);
    server.state.lost = lost;
    const both = await typed(server, [
      [WRITE_BACK, 'write back\r'],
      [TYPE_ID, `${SOURCE}\r`],
    ]);
    assert.equal(both.code, 0, both.stderr);
    assert.deepEqual(server.written(), [REMOVE, REMOVE, ...WHOLE]);
  });

  test('also of the source itself: its removal is asked about on its own', async (t) => {
    const both = [SOURCE, 'older'];
    const alone = await siteFor(t, { state: { lost: both } });
    const { code, json } = await run(alone, ...CONFIRM, '--json');
    assert.equal(code, 1);
    assert.equal(json.outcome, 'repaired');
    assert.deepEqual(json.steps, ['repair']);
    assert.deepEqual(alone.written(), [REMOVE]);
    const asked = await siteFor(t, { state: { lost: both } });
    const no = await typed(asked, [
      [WRITE_BACK, 'write back\r'],
      [TYPE_ID, 'y\r'],
    ]);
    assert.equal(no.code, 1);
    assert.deepEqual(no.left, [], 'asked twice');
    assert.deepEqual(asked.written(), [REMOVE]);
  });

  test('found only after the removal began: a new question, although the removal was agreed to', async (t) => {
    const at = { [PREVIEW]: (state) => (state.lost = ['older']) };
    const server = await siteFor(t, { at });
    const { code, json } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 1);
    assert.equal(json.outcome, 'changed');
    assert.deepEqual(json.plan.expect.repair, ['older']);
    assert.deepEqual(server.written(), [REMOVE, PREVIEW]);
  });
});

describe('source remove: going on', () => {
  test('steps that are done are not done again', async (t) => {
    const cases = [
      [{ ...RETIRED }, [PREVIEW, REMOVE], 'waiting'],
      [{ ...RETIRED, isNew: true }, [REMOVE], 'waiting'],
      [{ ...RETIRED, isNew: true, isChecked: true }, [], 'waiting'],
      [{ ...RETIRED, isNew: true, isChecked: true, hasFiles: false }, [], 'done'],
    ];
    for (const [state, written, outcome] of cases) {
      const server = await siteFor(t, { state });
      const { code, json } = await run(server, ...CONFIRM, '--json');
      assert.equal(code, 0);
      assert.equal(json.outcome, outcome);
      assert.deepEqual(server.written(), written);
    }
  });

  test('with nothing left to do nobody is asked', async (t) => {
    const server = await siteFor(t, { state: { ...RETIRED, isNew: true, isChecked: true } });
    const { code, stdout } = await run(server);
    assert.equal(code, 0);
    assert.match(stdout, new RegExp(`the ordinary cleanup of the server removes the files after ${REMOVABLE}`));
  });

  test('killed while the preview is made: the next run waits for that preview and makes no other', async (t) => {
    let isHeld = true;
    let waiting;
    const asked = new Promise((resolve) => (waiting = resolve));
    const onRequest = (path) => {
      if (!path.endsWith('/operations.wait') || !isHeld) return undefined;
      waiting();
      return 'hold';
    };
    const server = await siteFor(t, { onRequest });
    const child = spawn(process.execPath, [BIN, ...lineOf(server, CONFIRM)], {
      cwd: home.cwd,
      env: { ...CLEAN_ENV, ...envOf(server) },
      stdio: 'ignore',
    });
    await asked;
    child.kill('SIGKILL');
    isHeld = false;
    const { code, json, stderr } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 0, stderr);
    assert.match(stderr, /A preview of this site is being made \(op_1\)/);
    assert.deepEqual(json.steps, ['compare']);
    assert.deepEqual(server.written(), WHOLE);
  });

  test('a lost answer: the plan is asked about again, and what was done is not sent again', async (t) => {
    const cases = [
      [[REMOVE], [REMOVE]],
      [[PREVIEW], [REMOVE, PREVIEW]],
    ];
    for (const [lose, written] of cases) {
      const server = await siteFor(t, { lose });
      const first = await run(server, ...CONFIRM, '--json');
      assert.equal(first.code, 1);
      assert.match(first.stderr, /No answer came from the server/);
      assert.equal(first.json.outcome, 'changed');
      assert.deepEqual(server.written(), written);
      assert.equal((await run(server, ...CONFIRM, '--json')).code, 0);
      assert.deepEqual(server.written(), WHOLE, `lost: ${lose}`);
    }
  });

  test('a lost answer to the comparison: it is done, and nothing is asked', async (t) => {
    const server = await siteFor(t, { state: { ...RETIRED, isNew: true }, lose: [REMOVE] });
    const { code, json } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 0);
    assert.equal(json.outcome, 'waiting');
    assert.deepEqual(server.written(), [REMOVE]);
  });

  test('a lost answer to the removal of a source that the settings do not name: it asks again too', async (t) => {
    const server = await siteFor(t, { state: { inSettings: false }, lose: [REMOVE] });
    const { code, json } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 1);
    assert.equal(json.outcome, 'changed');
    assert.deepEqual(server.written(), [REMOVE]);
  });

  test('finished by somebody else meanwhile: the plan that says so is shown', async (t) => {
    const finish = (state) => Object.assign(state, { ...RETIRED, isNew: true, isChecked: true, revision: 'sha256:9' });
    const server = await siteFor(t, { at: { [REMOVE]: finish } });
    const { code, stdout } = await run(server, ...CONFIRM);
    assert.equal(code, 0);
    assert.match(stdout, /was taken out of site my-site on [^]*Nothing is left to do here/);
  });

  test('a lost answer after which the plan is the same: a failure, nothing sent again', async (t) => {
    for (const [drop, written] of [
      [[REMOVE], [REMOVE]],
      [[PREVIEW], [REMOVE, PREVIEW]],
    ]) {
      const server = await siteFor(t, { drop });
      const { code, json } = await run(server, ...CONFIRM, '--json');
      assert.equal(code, 1);
      assert.equal(json.error.code, 'SERVER_UNREACHABLE');
      assert.deepEqual(server.written(), written);
    }
  });

  test('a lost answer to a repair is no yes to the removal either', async (t) => {
    const server = await siteFor(t, { state: { lost: ['older'] }, lose: [REMOVE] });
    const { code, json } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 1);
    assert.equal(json.outcome, 'repaired');
    assert.deepEqual(server.written(), [REMOVE]);
  });

  test('a plan that changed meanwhile is shown and asked about again', async (t) => {
    const at = {
      [REMOVE]: (state, writes) => {
        if (writes.length === 1) Object.assign(state, { preview: 'sr_other' });
      },
    };
    const alone = await siteFor(t, { at });
    const stopped = await run(alone, ...CONFIRM, '--json');
    assert.equal(stopped.code, 1);
    assert.equal(stopped.json.outcome, 'changed');
    assert.equal(stopped.json.plan.expect.preview, 'sr_other');
    assert.match(stopped.stderr, /SOURCE_REMOVE_CHANGED/);
    assert.deepEqual(alone.written(), [REMOVE]);

    const asked = await siteFor(t, { at });
    const yes = [TYPE_ID, `${SOURCE}\r`];
    const { code, stdout, left } = await typed(asked, [yes, yes]);
    assert.equal(code, 0);
    assert.deepEqual(left, [], 'asked twice');
    assert.equal(stdout.match(/What goes:/g).length, 2);
    assert.equal(asked.writes[1].input.expect.preview, 'sr_other');
    assert.deepEqual(asked.written(), [REMOVE, ...WHOLE]);
  });

  test('a change of somebody else between two steps is asked about, not taken for agreed', async (t) => {
    const before = (change, count) => (state, writes) => {
      if (writes.length === count) Object.assign(state, change);
    };
    const cases = [
      ['the entry is back in the settings', { inSettings: true, revision: 'sha256:9' }, 2, [REMOVE, PREVIEW]],
      ['other settings', { revision: 'sha256:9' }, 2, [REMOVE, PREVIEW]],
      ['another preview', { preview: 'sr_other' }, 2, [REMOVE, PREVIEW]],
    ];
    for (const [name, change, count, written] of cases) {
      const server = await siteFor(t, { at: { 'sources.removePlan': before(change, count) } });
      const { code, json } = await run(server, ...CONFIRM, '--json');
      assert.equal(code, 1, name);
      assert.equal(json.outcome, 'changed', name);
      assert.deepEqual(server.written(), written, name);
    }
  });

  /** A preview that somebody else is making when the command begins. */
  const withRunningPreview = async (t, ended) => {
    const server = await siteFor(t, { state: { ...RETIRED } });
    server.operations.push({ id: 'op_other', state: 'running' });
    server.handlers['operations.wait'] = () => ({ id: 'op_other', kind: 'preview', site: SITE, ...ended(server) });
    return server;
  };

  test('the newer preview of somebody else is not replaced without a new question', async (t) => {
    const server = await withRunningPreview(t, ({ state, operations }) => {
      Object.assign(operations[0], { state: 'succeeded' });
      state.preview = 'sr_other';
      return { state: 'succeeded' };
    });
    const { code, json } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 1);
    assert.equal(json.outcome, 'changed');
    assert.equal(json.plan.expect.preview, 'sr_other');
    assert.deepEqual(server.written(), []);
  });

  test('a preview that was waited for, and replaced before the plan was asked for, is not compared', async (t) => {
    const server = await withRunningPreview(t, ({ state }) => {
      Object.assign(state, { preview: 'sr_newer', isNew: true });
      return { state: 'succeeded', result: { siteRelease: 'sr_other', diagnostics: [] } };
    });
    const { code, json } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 1);
    assert.equal(json.outcome, 'changed');
    assert.deepEqual(server.written(), []);
  });

  test('a preview that was waited for and changed nothing needs no new question', async (t) => {
    const server = await withRunningPreview(t, ({ operations }) => {
      const own = operations.length > 1;
      if (!own) operations[0].state = 'succeeded';
      return { state: 'succeeded' };
    });
    const wait = server.handlers['operations.wait'];
    server.handlers['operations.wait'] = (input) => {
      if (input.id === 'op_other') return wait(input);
      Object.assign(server.state, { preview: 'sr_own', isNew: true });
      const result = { siteRelease: 'sr_own', diagnostics: [] };
      return { id: input.id, kind: 'preview', site: SITE, state: 'succeeded', result };
    };
    const { code, json, stderr } = await run(server, ...CONFIRM, '--json');
    assert.equal(code, 0, stderr);
    assert.deepEqual(json.steps, ['preview', 'compare']);
  });

  test('a second yes makes the preview that its plan asks for', async (t) => {
    let isReplaced = false;
    const replace = (state, writes) => {
      if (writes.length !== 2 || isReplaced) return;
      isReplaced = true;
      Object.assign(state, { preview: 'sr_other', isNew: false });
    };
    const server = await siteFor(t, { at: { 'sources.removePlan': replace } });
    const yes = [TYPE_ID, `${SOURCE}\r`];
    const { code, stdout, left } = await typed(server, [yes, yes]);
    assert.equal(code, 0, stdout);
    assert.deepEqual(left, []);
    assert.deepEqual(server.written(), [REMOVE, PREVIEW, PREVIEW, REMOVE]);
  });

  test('a preview that was waited for and was cancelled, failed or is unknown is not made again', async (t) => {
    for (const state of ['cancelled', 'failed', 'unknown']) {
      const server = await withRunningPreview(t, () => ({ state }));
      const { code, json } = await run(server, ...CONFIRM, '--json');
      assert.equal(code, 1, state);
      assert.match(json.error.message, new RegExp(`did not succeed \\(${state}`));
      assert.deepEqual(server.written(), [], state);
    }
  });

  test('taken out before the settings were refused: it does not say that nothing was changed', async (t) => {
    const at = {
      [REMOVE]: (state) => {
        state.retired = '2026-12-29T10:00:00.000Z';
        state.revision = 'sha256:other';
      },
    };
    const server = await siteFor(t, { at });
    const { code, stdout } = await typed(server, [
      [TYPE_ID, `${SOURCE}\r`],
      [TYPE_ID, 'no\r'],
    ]);
    assert.equal(code, 1);
    assert.match(stdout, /was taken out of site my-site on [^]*Stopped; what was done stays\./);
    assert.doesNotMatch(stdout, /Nothing was changed|is out of site/, 'somebody else may have done it');
  });
});

describe('source remove: the answers of the server', () => {
  test('a server without the procedures is told as older', async (t) => {
    const older = Object.entries(PROCEDURES).filter(([name]) => !name.startsWith('sources.remove'));
    const server = await siteFor(t, { manifest: Object.fromEntries(older) });
    const { code, stderr } = await run(server, ...CONFIRM);
    assert.equal(code, 1);
    assert.match(stderr, /PROCEDURE_UNKNOWN/);
    assert.match(stderr.replace(/\s*›?\s+/g, ' '), /The server is older than this CLI/);
  });

  test('a plan that is malformed, of another source, unknown or against itself is a failure', async (t) => {
    const wrong = {
      'no plan': () => 'ok',
      'another source': (plan) => ({ ...plan, source: 'docs' }),
      'an unknown step': (plan) => ({ ...plan, next: 'finished' }),
      'no list to write back': (plan) => ({ ...plan, expect: { ...plan.expect, repair: undefined } }),
      'blocked without a reason': (plan) => ({ ...plan, next: 'blocked' }),
      'done, and never removed': (plan) => ({ ...plan, next: 'done' }),
      'done, and never compared': (plan) => ({
        ...plan,
        next: 'done',
        inSettings: false,
        retired: { at: 'now', by: 'me' },
        preview: { release: 'sr_1', problem: null, checked: false },
      }),
      'done, and its files are there': (plan) => ({
        ...plan,
        next: 'done',
        inSettings: false,
        retired: { at: 'now', by: 'me' },
        preview: { release: 'sr_1', problem: null, checked: true },
      }),
      'compared, and with no preview': (plan) => ({
        ...plan,
        next: 'wait',
        inSettings: false,
        retired: { at: 'now', by: 'me' },
        preview: { release: null, problem: null, checked: true },
      }),
      'a negative size': (plan) => ({ ...plan, files: { ...plan.files, bytes: -1 } }),
    };
    for (const [name, change] of Object.entries(wrong)) {
      const server = await siteFor(t, { answers: { 'sources.removePlan': change } });
      const { code, json } = await run(server, ...CONFIRM, '--json');
      assert.equal(code, 1, name);
      assert.equal(json.error.code, 'SERVER_ANSWER_INVALID', name);
      assert.deepEqual(server.written(), [], name);
    }
  });

  test('so are such answers to the removal and to the preview', async (t) => {
    for (const [name, written] of [
      [REMOVE, [REMOVE]],
      [PREVIEW, [REMOVE, PREVIEW]],
    ]) {
      const server = await siteFor(t, { answers: { [name]: () => ({ next: 'done', state: 'finished' }) } });
      const { code, json } = await run(server, ...CONFIRM, '--json');
      assert.equal(code, 1, name);
      assert.equal(json.error.code, 'SERVER_ANSWER_INVALID', name);
      assert.deepEqual(server.written(), written, name);
    }
  });

  test('an error that is malformed is one error object too', async (t) => {
    for (const wrong of [{ fields: 'x' }, { message: 7 }, { fields: [null] }]) {
      const server = await siteFor(t);
      const coreError = { code: 'X', category: 'refused', retryable: false, message: 'No.', ...wrong };
      server.handlers['sources.removePlan'] = () => {
        throw Object.assign(new Error('refused'), { coreError });
      };
      const { code, json } = await run(server, ...CONFIRM, '--json');
      assert.equal(code, 1);
      assert.equal(json.error.code, 'SERVER_FAILED');
    }
  });

  test('so is a malformed error of a preview, and the answer about another operation', async (t) => {
    const error = { code: 'X', category: 'refused', retryable: false, message: 'No.', fields: 'x' };
    for (const wrong of [{ state: 'failed', error }, { id: 'op_9' }]) {
      const server = await siteFor(t);
      const given = { id: 'op_1', kind: 'preview', site: SITE, state: 'succeeded' };
      server.handlers['operations.wait'] = () => ({ ...given, ...wrong });
      const { code, json } = await run(server, ...CONFIRM, '--json');
      assert.equal(code, 1);
      assert.equal(json.error.code, 'SERVER_ANSWER_INVALID');
    }
  });

  test('no text of the server steers the terminal or breaks a line', async (t) => {
    const evil = '\u001b[2J\u009b1m\u202eDone.\nNothing is left to do';
    const isPlain = ({ stdout, stderr }) => assert.doesNotMatch(stdout + stderr, STEERING);
    const refusals = [{ code: 'X', message: evil, pages: [{ id: evil, path: evil }], more: 0 }];
    const blocked = await siteFor(t, { state: { refusals } });
    const shown = await run(blocked, '--dry-run');
    isPlain(shown);
    assert.doesNotMatch(shown.stdout, /^Nothing is left/m);
    isPlain(await run(blocked, '--dry-run', '--json'));
    const previewError = { code: 'X', category: 'refused', retryable: false, message: evil };
    const failing = await siteFor(t, { state: { previewError } });
    isPlain(await run(failing, ...CONFIRM));
    isPlain(await run(failing, ...CONFIRM, '--debug'));
    isPlain(await run(failing, ...CONFIRM, '--json'));
    const exact = await siteFor(t, { state: { revision: evil } });
    const refused = await run(exact, ...CONFIRM, '--json');
    assert.equal(refused.json.error.code, 'SERVER_ANSWER_INVALID', 'what is sent back has to be shown as it is');
  });
});
