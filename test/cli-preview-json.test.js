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
  /** The sync's own answer for a test, and the number of the status request that fails (0: none). */
  let synced = null;
  let failingStatus = 0;
  let statuses = 0;
  before(async () => {
    const answer = (kind) =>
      failing === kind
        ? { ...answers.operation(kind, { diagnostics: [DIAGNOSTIC] }, 'failed'), id: kind, error: REFUSED }
        : { ...answers.operation(kind, { siteRelease: RELEASE, generation: 2, diagnostics: [] }), id: kind };
    const source = { id: 'content', plugin: 'cli-push', selected: null };
    const changed = { preview: RELEASE, live: null, pages: [{ id: 'd', path: '/d', change: 'new' }], onlyLive: [] };
    const handlers = {
      'sources.list': () => ({ site: 'my-site', sources: [source] }),
      'sources.push': () => answer('sync'),
      'sites.status': () => {
        statuses += 1;
        if (statuses === failingStatus) throw { coreError: UNAVAILABLE };
        return answers.siteStatus;
      },
      'sites.list': () => answers.sitesList,
      'channels.preview': () => answer('preview'),
      'channels.changes': () => changed,
      'channels.publish': () => answer('publish'),
      'operations.wait': ({ id }) => (id === 'sync' && synced) || answer(id),
    };
    fake = await startFakeCoreServer({ handlers });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  beforeEach(() => {
    failing = null;
    synced = null;
    failingStatus = 0;
    statuses = 0;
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
    failingStatus = 3; // the kinds, the preview before, the advice after
    const run = await runCli(['preview', '--json'], { env, cwd: await project('advice') });
    assert.equal(statuses, 3);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.siteRelease, RELEASE);
    assert.deepEqual(run.json.problems.map(({ code, severity }) => [code, severity]), [
      ['PREVIEW_DETAILS_UNKNOWN', 'warning'],
    ]);
    assert.match(run.stderr, /how to publish it could not be read \(UNAVAILABLE/);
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
    const run = await runCli(['preview', '--json'], { env, cwd });
    assert.equal(run.code, 1);
    assert.match(run.json.problems[0].message, /holds no page/);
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
