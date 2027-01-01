// `foliwake preview` of a commit whose code names a table for the first time (packages/cli/src/new-code-tables.ts).
// The server reads the tables of a source as its live code names them, so the snapshot of the push has none of the
// tables of the new code, and its release went live without the redirects. The command has the server read the source
// for the new code and builds the preview again on what it read. And `--json` has the sitemap that the text prints.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const NEW_CODE = `cd_${'7'.repeat(32)}`;
const REDIRECTS = 'version: 1\nredirects:\n  from:\n    - path: moves.csv\n';
const UNAVAILABLE = { code: 'UNAVAILABLE', message: 'Try again.', category: 'unavailable', retryable: true };
const SITEMAP = { target: '/sitemap.xml', urls: 3, none: null, changes: { added: 1, removed: 0 } };

describe('preview: the tables that new site code names', () => {
  let fake;
  let home;
  let env;
  /** What the server does in a test: whether the commit is new code, and what its reading for that code does. */
  let server;
  /** The state of the fake site, and what was asked of it. */
  let site;

  const previewVersion = () => ({
    site_release: site.preview,
    generation: site.previews.length,
    pages: ['d'],
    inputs: { content: { snapshot: site.builtFrom } },
    code_release: answers.CD,
    live_code_release: answers.CD,
    ...(server.newCode ? { prepared_for_code: NEW_CODE } : {}),
  });
  const done = (kind, id, result) => ({ ...answers.operation(kind, { diagnostics: [], ...result }), id });

  function preview(input) {
    site.previews.push(input);
    site.preview = `sr_${String(site.previews.length).repeat(32)}`;
    site.builtFrom = site.selected;
    const result = { siteRelease: site.preview, generation: site.previews.length, ...server.result };
    return done('preview', `preview-${site.previews.length}`, result);
  }

  function syncForCode(input) {
    site.syncs.push(input);
    if (server.reading === 'fails') throw { coreError: UNAVAILABLE };
    if (server.reading === 'selects') site.selected = 'ss_with_tables';
    return done('sync', 'code-sync', {});
  }

  function handlers() {
    const finished = new Map();
    const kept = (operation) => (finished.set(operation.id, operation), operation);
    return {
      'sources.list': () => ({
        site: 'my-site',
        sources: [{ id: 'content', plugin: 'cli-push', selected: { snapshot: site.selected } }],
      }),
      'sources.push': () => kept(done('sync', 'push', {})),
      'sources.sync': (input) => kept(syncForCode(input)),
      'sites.status': () => ({
        ...answers.siteStatus,
        preview: site.preview ? { site_release: site.preview } : null,
        previewVersion: site.preview ? previewVersion() : null,
      }),
      'sites.list': () => answers.sitesList,
      'channels.preview': (input) => kept(preview(input)),
      'operations.wait': ({ id }) => finished.get(id),
    };
  }

  before(async () => {
    fake = await startFakeCoreServer();
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  beforeEach(() => {
    server = { newCode: true, reading: 'selects', result: {} };
    site = { selected: 'ss_pushed', preview: null, builtFrom: null, previews: [], syncs: [] };
    Object.assign(fake.handlers, handlers());
  });
  after(async () => {
    await fake?.close();
    await home?.cleanup();
  });

  /** A linked project whose last commit has `siteYaml`; content/ has a page and the table moves.csv. */
  async function project(name, siteYaml = REDIRECTS) {
    const cwd = path.join(home.root, name);
    await mkdir(path.join(cwd, 'content'), { recursive: true });
    await mkdir(path.join(cwd, '.foliwake'));
    await writeFile(path.join(cwd, 'content', 'index.md'), '---\nid: d\n---\n\n# Home\n');
    await writeFile(path.join(cwd, 'content', 'moves.csv'), 'Source,Destination,Status\n/old,/,301\n');
    await writeFile(path.join(cwd, 'site.yaml'), siteYaml);
    const link = { server: fake.origin, site: 'my-site', org: 'acme-org' };
    await writeFile(path.join(cwd, '.foliwake', 'connection.json'), JSON.stringify(link));
    const identity = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
    const git = (args) => execFileSync('git', [...identity, ...args], { cwd });
    git(['init', '--quiet']);
    git(['add', 'site.yaml']);
    git(['commit', '--quiet', '-m', 'code']);
    return cwd;
  }
  const lastPreview = async (cwd) =>
    JSON.parse(await readFile(path.join(cwd, '.foliwake', 'last-preview.json'), 'utf8')).siteRelease;

  test('the server reads the source for the new code, and the preview is built again on what it read', async () => {
    const cwd = await project('first-day');
    const run = await runCli(['preview'], { env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(site.syncs, [{ site: 'my-site', target: { source: 'content' }, validationCode: NEW_CODE }]);
    assert.equal(site.previews.length, 2);
    assert.deepEqual(site.previews[1].expect, { preview: `sr_${'1'.repeat(32)}` });
    assert.equal(site.builtFrom, 'ss_with_tables');
    assert.equal(await lastPreview(cwd), `sr_${'2'.repeat(32)}`);
    assert.match(run.stdout, /Reading moves\.csv for the new site code, which names it…/);
    assert.match(run.stdout, /Building the preview again on what the server read…/);
    assert.match(run.stdout, new RegExp(`Preview sr_${'2'.repeat(32)} is ready`));
    assert.match(run.stdout, /Redirects: the new site code reads moves\.csv, and the live code names no table\./);
  });

  test('--json answers the preview that was built last', async () => {
    const run = await runCli(['preview', '--json'], { env, cwd: await project('json') });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.json.siteRelease, `sr_${'2'.repeat(32)}`);
    assert.deepEqual(run.json.problems, []);
  });

  test('a snapshot that has the tables already is kept: one preview', async () => {
    server.reading = 'keeps';
    const run = await runCli(['preview'], { env, cwd: await project('kept') });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(site.syncs.length, 1);
    assert.equal(site.previews.length, 1);
    assert.doesNotMatch(run.stdout, /Building the preview again/);
  });

  test('code that is live already, or a commit that names no table: nothing is read again', async () => {
    server.newCode = false;
    const live = await runCli(['preview'], { env, cwd: await project('live-code') });
    assert.equal(live.code, 0, live.stderr);
    server.newCode = true;
    const plain = await runCli(['preview'], { env, cwd: await project('no-table', 'version: 1\n') });
    assert.equal(plain.code, 0, plain.stderr);
    assert.deepEqual(site.syncs, []);
    assert.equal(site.previews.length, 2, 'one preview for each of the two runs');
    assert.doesNotMatch(live.stdout + plain.stdout, /Redirects: the new site code/);
  });

  test('a preview that shows redirects is not told that it shows none', async () => {
    server.reading = 'keeps';
    server.result = { redirects: { accepted: true, rows: 1, omitted: 0, errors: 0, notes: 0, examples: [] } };
    const run = await runCli(['preview'], { env, cwd: await project('shown') });
    assert.equal(run.code, 0, run.stderr);
    assert.doesNotMatch(run.stdout, /Redirects: the new site code/);
  });

  test('the tables were not read: the first preview stands, and a warning says what a release would lack', async () => {
    server.reading = 'fails';
    const cwd = await project('unread');
    const run = await runCli(['preview', '--json'], { env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(site.previews.length, 1);
    assert.equal(run.json.siteRelease, `sr_${'1'.repeat(32)}`);
    assert.deepEqual(
      run.json.problems.map(({ code, severity }) => [code, severity]),
      [['PREVIEW_TABLES_UNREAD', 'warning']],
    );
    assert.match(run.stderr, /did not read moves\.csv for the new site code \(UNAVAILABLE: Try again\.\)/);
    assert.match(run.stderr, /would go live without that table: run `foliwake preview` again first/);
  });

  test('--json has the sitemap of the result, which the text prints as a line', async () => {
    server.newCode = false;
    server.result = { sitemap: SITEMAP };
    const cwd = await project('sitemap');
    const text = await runCli(['preview'], { env, cwd });
    assert.match(text.stdout, /Sitemap \/sitemap\.xml: 3 addresses\. Against live: 1 would come, 0 would go\./);
    const json = await runCli(['preview', '--json'], { env, cwd });
    assert.equal(json.code, 0, json.stderr);
    assert.deepEqual(json.json.sitemap, SITEMAP);
    server.result = {};
    const none = await runCli(['preview', '--json'], { env, cwd });
    assert.equal('sitemap' in none.json, false);
  });
});
