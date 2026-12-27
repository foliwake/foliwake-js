// `foliwake preview --json` and `publish --json` as scripts run them, through the real command: stdout is one JSON
// object, and what was left out or refused is in it and on stderr.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const RELEASE = `sr_${'1'.repeat(32)}`;
const REFUSED = { code: 'CONTENT_REFUSED', message: 'The pages were refused.', category: 'refused', retryable: false };
const UNAVAILABLE = { code: 'UNAVAILABLE', message: 'Try again.', category: 'unavailable', retryable: true };
const DIAGNOSTIC = {
  code: 'CONTENT_DATA_INVALID',
  severity: 'error',
  file: 'data.md',
  line: 3,
  column: 1,
  message: 'stops.fwix is not valid.',
  fix: 'Build the file again.',
};

describe('--json of the project commands', () => {
  let fake;
  let home;
  let env;
  let failing = null;
  /** The sync's own answer for a test; the write after which status requests fail, or the number of one that does. */
  let synced = null;
  let statusFailsAfter = null;
  let failingStatus = 0;
  /** What was asked for so far, in order: `status`, `push`, `preview`. */
  let asked = [];
  let pushRefused = false;
  /** Procedures that are unavailable in a test. */
  let unavailable = [];
  before(async () => {
    const answer = (kind) =>
      failing === kind
        ? { ...answers.operation(kind, { diagnostics: [DIAGNOSTIC] }, 'failed'), id: kind, error: REFUSED }
        : { ...answers.operation(kind, { siteRelease: RELEASE, generation: 2, diagnostics: [] }), id: kind };
    const source = { id: 'content', plugin: 'cli-push', selected: null };
    const changed = { preview: RELEASE, live: null, pages: [{ id: 'd', path: '/d', change: 'new' }], onlyLive: [] };
    const handlers = {
      'sources.list': () => ({ site: 'my-site', sources: [source] }),
      'sources.push': () => {
        asked.push('push');
        if (pushRefused) throw { coreError: REFUSED };
        return answer('sync');
      },
      'sites.status': () => {
        asked.push('status');
        const number = asked.filter((each) => each === 'status').length;
        if (asked.includes(statusFailsAfter) || number === failingStatus) throw { coreError: UNAVAILABLE };
        return { ...answers.siteStatus, files: { limits: { text: {}, video: {} } } };
      },
      'sites.list': () => answers.sitesList,
      'channels.preview': () => {
        asked.push('preview');
        return answer('preview');
      },
      'channels.changes': () => changed,
      'channels.publish': () => answer('publish'),
      'operations.wait': ({ id }) => (id === 'sync' && synced) || answer(id),
    };
    const guarded = Object.entries(handlers).map(([procedure, handler]) => {
      const answerOrFail = (input) => {
        if (unavailable.includes(procedure)) throw { coreError: UNAVAILABLE };
        return handler(input);
      };
      return [procedure, answerOrFail];
    });
    fake = await startFakeCoreServer({ handlers: Object.fromEntries(guarded) });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  beforeEach(() => {
    failing = null;
    synced = null;
    statusFailsAfter = null;
    failingStatus = 0;
    asked = [];
    pushRefused = false;
    unavailable = [];
  });
  after(async () => {
    await fake?.close();
    await home?.cleanup();
  });

  async function project(name) {
    const cwd = path.join(home.root, name);
    await mkdir(path.join(cwd, 'content'), { recursive: true });
    await mkdir(path.join(cwd, '.foliwake'));
    await writeFile(path.join(cwd, 'content', 'index.md'), '---\nid: d\n---\n\n# Home\n');
    await writeFile(path.join(cwd, 'content', 'plan.docx'), 'x');
    await writeFile(path.join(cwd, 'styles.css'), 'body{}\n');
    const link = { server: fake.origin, site: 'my-site', org: 'acme-org' };
    await writeFile(path.join(cwd, '.foliwake', 'connection.json'), JSON.stringify(link));
    const identity = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
    const git = (args) => execFileSync('git', [...identity, ...args], { cwd });
    git(['init', '--quiet']);
    git(['add', 'styles.css']);
    git(['commit', '--quiet', '-m', 'code']);
    return cwd;
  }

  test('preview: the command that restores a picture names the linked site and its server', async () => {
    const fix = 'Restore it: `foliwake asset restore logo`.';
    const diagnostics = [{ ...DIAGNOSTIC, code: 'CONTENT_ASSET_TRASHED', fix }];
    synced = { ...answers.operation('sync', { diagnostics }, 'failed'), id: 'sync', error: REFUSED };
    const run = await runCli(['preview', '--json'], { env, cwd: await project('trashed') });
    const [{ hint }] = JSON.parse(run.stdout).problems;
    assert.equal(hint, `Restore it: \`foliwake asset restore logo --site my-site --server ${fake.origin}\`.`);
  });

  test('a preview that leaves a file out: exit 0, the file in notSent and on stderr', async () => {
    const run = await runCli(['preview', '--json'], { env, cwd: await project('left-out') });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.siteRelease, RELEASE);
    assert.deepEqual(run.json.notSent, [{ path: 'plan.docx', reason: 'type' }]);
    assert.deepEqual(run.json.problems, []);
    assert.match(run.stderr, /Not sent[\s\S]*plan\.docx/);
  });

  test('a refused preview: exit 1, notSent and problems in the answer, the reason on stderr', async () => {
    failing = 'preview';
    const run = await runCli(['preview', '--json'], { env, cwd: await project('refused') });
    assert.equal(run.code, 1);
    assert.equal(run.json.siteRelease, null);
    assert.deepEqual(run.json.notSent, [{ path: 'plan.docx', reason: 'type' }]);
    const [problem] = run.json.problems;
    assert.deepEqual([problem.code, problem.file, problem.line], ['CONTENT_DATA_INVALID', 'data.md', 3]);
    assert.match(run.stderr, /CONTENT_REFUSED[\s\S]*data\.md[\s\S]*Build the file again/);
  });

  test('a preview stopped before anything was sent: one problem says why', async () => {
    const cwd = await project('dirty');
    await writeFile(path.join(cwd, 'styles.css'), 'body{color:red}\n');
    const run = await runCli(['preview', '--json'], { env, cwd });
    assert.equal(run.code, 1);
    assert.equal(run.json.problems.length, 1);
    assert.equal(run.json.problems[0].code, 'PREVIEW_REFUSED');
    assert.match(run.json.problems[0].message, /uncommitted changes/);
    assert.match(run.stderr, /uncommitted changes/);
  });

  test('only the last status request fails: the preview stands, exit 0 with a warning and no error', async () => {
    statusFailsAfter = 'preview';
    const run = await runCli(['preview', '--json'], { env, cwd: await project('advice') });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.siteRelease, RELEASE);
    assert.deepEqual(run.json.problems.map(({ code, severity }) => [code, severity]), [
      ['PREVIEW_DETAILS_UNKNOWN', 'warning'],
    ]);
    assert.match(run.stderr, /how to publish it could not be read \(UNAVAILABLE/);
  });

  test('only the address cannot be read: the preview stands, without its address', async () => {
    unavailable = ['sites.list'];
    const run = await runCli(['preview', '--json'], { env, cwd: await project('address') });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.siteRelease, RELEASE);
    assert.equal(run.json.previewUrl, null);
    assert.deepEqual(run.json.problems.map(({ code, severity }) => [code, severity]), [
      ['PREVIEW_DETAILS_UNKNOWN', 'warning'],
    ]);
    assert.match(run.stderr, /its address could not be read \(UNAVAILABLE/);
  });

  test('the kinds of the server cannot be read: a warning beside the reason, never instead of it', async () => {
    const REFUSAL = /CONTENT_REFUSED/;
    // The request for the kinds is the last one before the push: a healthy run tells its number.
    await runCli(['preview', '--json'], { env, cwd: await project('kinds-healthy') });
    failingStatus = asked.slice(0, asked.indexOf('push')).filter((each) => each === 'status').length;
    asked = [];
    failing = 'sync';
    const run = await runCli(['preview', '--json'], { env, cwd: await project('kinds') });
    assert.equal(run.code, 1);
    assert.deepEqual(run.json.problems.map(({ severity }) => severity), ['error', 'warning']);
    assert.equal(run.json.problems[0].code, DIAGNOSTIC.code);
    assert.match(run.stderr, REFUSAL);
    assert.ok(asked.includes('push'), 'the push does not depend on it');
  });

  test('a push that is refused at once: the kinds only the server knows are named all the same', async () => {
    pushRefused = true;
    const run = await runCli(['preview', '--json'], { env, cwd: await project('push-refused') });
    assert.equal(run.code, 1);
    assert.equal(asked.at(-1), 'push', 'nothing is asked after the refusal');
    assert.deepEqual(run.json.problems.map(({ code }) => code), [REFUSED.code]);
    assert.deepEqual(run.json.notSent, [{ path: 'plan.docx', reason: 'type' }]);
    assert.deepEqual(run.json.unknownKinds, ['video']);
    assert.match(run.stderr, /does not know: video/);
  });

  test('a refused sync without diagnostics: the reason of the source, not the general one', async () => {
    const source = { source: 'content', status: 'failed', accepted: false, items: [], diagnostics: [], problems: [] };
    const result = { ...source, code: 'SOURCE_DISABLED', message: 'source "content" is disabled', attempt: null };
    synced = { ...answers.operation('sync', { results: [result] }, 'failed'), id: 'sync', error: REFUSED };
    const cwd = await project('disabled');
    const json = await runCli(['preview', '--json'], { env, cwd });
    assert.equal(json.code, 1);
    const [problem] = json.json.problems;
    assert.deepEqual([problem.code, problem.message], ['SOURCE_DISABLED', 'source "content" is disabled']);
    const plain = await runCli(['preview'], { env, cwd });
    assert.match(plain.stderr, /source "content" is disabled\s+\[SOURCE_DISABLED\]/);
  });

  test('no page at all: the files left out are named with the refusal', async () => {
    const cwd = await project('no-page');
    await rm(path.join(cwd, 'content', 'index.md'));
    await symlink(path.join(cwd, 'styles.css'), path.join(cwd, 'content', 'index.md'));
    unavailable = ['sites.status', 'sources.list'];
    const run = await runCli(['preview', '--json'], { env, cwd });
    assert.equal(run.code, 1);
    assert.equal(run.json.problems.length, 1);
    assert.match(run.json.problems[0].message, /holds no page/, 'known here, whatever the server answers');
    assert.deepEqual(run.json.notSent, [
      { path: 'index.md', reason: 'symlink' },
      { path: 'plan.docx', reason: 'type' },
    ]);
  });

  test('a refused publication: the diagnostics in the operation, the problems on stderr', async () => {
    failing = 'publish';
    const args = ['publish', '--yes', '--expect', RELEASE, '--json'];
    const run = await runCli(args, { env, cwd: await project('publish') });
    assert.equal(run.code, 1);
    assert.deepEqual(run.json.operation.result.diagnostics, [DIAGNOSTIC]);
    assert.match(run.stderr, /data\.md[\s\S]*line 3: stops\.fwix is not valid/);
  });
});
