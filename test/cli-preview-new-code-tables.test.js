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

const NEW_CODE = `cd_${'7'.repeat(64)}`;
const A = { pages: 'ss_pushed', tables: 'ss_with_tables' };
const B = { pages: 'ss_other', tables: 'ss_other_with_tables' };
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
    inputs: {
      content: { snapshot: site.builtFrom, sequence: site.builtAt },
      news: { snapshot: 'ss_news', sequence: 7 },
    },
    code_release: answers.CD,
    live_code_release: answers.CD,
    ...(server.newCode ? { prepared_for_code: NEW_CODE } : {}),
  });
  const done = (kind, id, result) => ({ ...answers.operation(kind, { diagnostics: [], ...result }), id });

  // A sync reads the latest push, even when another folder sent it after the first build.
  function synced(id, tables = false) {
    const snapshot = tables ? site.latest.tables : site.latest.pages;
    site.selected = snapshot;
    const attempt = ++site.attempt;
    const selected = { snapshot, sequence: attempt };
    const result = { source: 'content', accepted: true, snapshot, selected, attempt };
    if (server.omitAttempt === id) delete result.attempt;
    return done('sync', id, { results: [result] });
  }

  function push(files) {
    site.latest = files;
    if (server.race === 'sending') site.preview = answers.SR_OLD;
    return synced('push');
  }

  function preview(input) {
    site.previews.push(input);
    if (input.expect.preview !== site.preview) {
      throw { coreError: { ...UNAVAILABLE, code: 'PREVIEW_CHANGED', message: 'Another preview came first.' } };
    }
    if (site.previews.length === 1) {
      if (server.race === 'before-build') push(B);
      if (server.race === 'resync') synced('automatic');
    } else if (site.previews.length === 2) {
      if (server.failBuild) return { ...done('preview', 'failed', {}), state: 'failed', error: UNAVAILABLE };
      if (server.race === 'building') push(B);
    }
    site.preview = `sr_${String(site.previews.length).repeat(32)}`;
    site.builtFrom = site.selected;
    site.builtAt = site.attempt;
    const result = { siteRelease: site.preview, generation: site.previews.length, ...server.result };
    if (server.replaceAfter === site.previews.length) site.preview = answers.SR_OLD;
    return done('preview', `preview-${site.previews.length}`, result);
  }

  function syncForCode(input) {
    site.syncs.push(input);
    if (server.reading === 'fails') throw { coreError: UNAVAILABLE };
    if (server.race === 'before-sync') push(B);
    const operation = synced('code-sync', server.reading === 'selects');
    if (server.race === 'preview') site.preview = answers.SR_OLD;
    if (server.race === 'source') push(B);
    if (server.race === 'result') operation.result.results[0].selected.snapshot = 'ss_other';
    if (server.race === 'missing') operation.result.results = [];
    return operation;
  }

  function handlers() {
    const finished = new Map();
    const kept = (operation) => {
      finished.set(operation.id, operation);
      return operation;
    };
    return {
      'sources.list': () => {
        if (server.failList && site.syncs.length) throw { coreError: UNAVAILABLE };
        const selected = { snapshot: site.selected };
        return { site: 'my-site', sources: [{ id: 'content', plugin: 'cli-push', selected }] };
      },
      'sources.push': () => kept(push(A)),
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
    fake.requests.length = 0;
    server = { newCode: true, reading: 'selects', result: {} };
    site = { attempt: 40, selected: 'ss_initial', preview: null, builtFrom: null, previews: [], syncs: [] };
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

  async function refused(name, message, siteYaml) {
    const cwd = await project(name, siteYaml);
    const run = await runCli(['preview', '--json'], { env, cwd });
    assert.equal(run.code, 1, run.stderr);
    assert.equal(run.json.siteRelease, null);
    assert.match(run.json.problems[0].message, message);
    assert.doesNotMatch(run.stdout + run.stderr, /is ready/);
    await assert.rejects(lastPreview(cwd), { code: 'ENOENT' });
  }

  for (const build of [1, 2]) {
    test(`a replacement after build ${build} is refused before saving`, async () => {
      server.replaceAfter = build;
      await refused(`replaced-${build}`, /The preview changed/);
      assert.equal(site.preview, answers.SR_OLD);
      assert.equal(site.previews.length, build);
      assert.equal(site.syncs.length, build - 1);
    });
  }

  test('a competing preview survives the second build', async () => {
    server.race = 'preview';
    await refused('competing-preview', /Another preview came first/);
    assert.equal(site.previews[1].expect.preview, `sr_${'1'.repeat(32)}`);
    assert.equal(site.preview, answers.SR_OLD);
  });

  test('a preview built while the pages are being sent survives a plain preview', async () => {
    server.race = 'sending';
    await refused('sending', /Another preview came first/, 'version: 1\n');
    assert.equal(site.previews[0].expect.preview, null);
    assert.equal(site.preview, answers.SR_OLD);
  });

  for (const [name, yaml] of [
    ['tables', REDIRECTS],
    ['plain', 'version: 1\n'],
  ]) {
    test(`B pushes before the first build (${name}): refuse B's pages before saving`, async () => {
      server.race = 'before-build';
      await refused(`before-build-${name}`, /does not use the snapshot of content/, yaml);
      assert.equal(site.builtFrom, B.pages);
      assert.equal(site.previews.length, 1);
      assert.equal(site.syncs.length, 0);
    });
  }

  test('B pushes between the first build and the sync for the code: stop before rebuilding', async () => {
    server.race = 'before-sync';
    await refused('before-sync', /content.*changed/);
    assert.equal(site.previews.length, 1);
    assert.equal(site.builtFrom, A.pages);
    assert.equal(site.syncs.length, 1);
    assert.equal(site.selected, B.tables);
    assert.equal(site.attempt, 43);
  });

  for (const scenario of ['resync', 'older-server']) {
    test(`a plain preview accepts the pushed snapshot without another request (${scenario})`, async () => {
      if (scenario === 'resync') server.race = 'resync';
      else server.omitAttempt = 'push';
      const cwd = await project(scenario, 'version: 1\n');
      const run = await runCli(['preview'], { env, cwd });
      assert.equal(run.code, 0, run.stderr);
      assert.equal(site.builtAt, scenario === 'resync' ? 42 : 41);
      assert.equal(site.builtFrom, A.pages);
      assert.equal(await lastPreview(cwd), site.preview);
      assert.equal(fake.rpcCalls('sites.status').length, 2);
      assert.equal(fake.rpcCalls('sources.list').length, 1);
      assert.equal(site.syncs.length, 0);
    });
  }

  for (const id of ['push', 'code-sync']) {
    test(`a missing attempt on the ${id} cannot establish consecutive reads`, async () => {
      server.omitAttempt = id;
      await refused(`missing-${id}`, /attempt/);
      assert.equal(site.previews.length, 1);
    });
  }

  test('B pushes after the sync for the code: refuse the new selection before rebuilding', async () => {
    server.race = 'source';
    await refused('source', /snapshot of content changed/);
    assert.equal(site.previews.length, 1);
    assert.equal(site.syncs.length, 1);
    assert.equal(site.builtFrom, A.pages);
    assert.equal(site.selected, B.pages);
  });

  for (const race of ['result', 'missing']) {
    test(`a sync with no matching selection stops before rebuilding (${race})`, async () => {
      server.race = race;
      await refused(race, /snapshot of content changed|did not identify a snapshot for content/);
      assert.equal(site.previews.length, 1);
    });
  }

  test('a push after the selection check cannot become the saved preview', async () => {
    server.race = 'building';
    await refused('during-build', /does not use the snapshot of content/);
    assert.equal(site.previews.length, 2);
    assert.equal(site.builtFrom, 'ss_other');
  });

  test('a failed second build leaves the first on the server and saves neither locally', async () => {
    server.failBuild = true;
    await refused('failed-rebuild', /The preview did not succeed/);
    assert.equal(site.previews.length, 2);
    assert.equal(site.preview, `sr_${'1'.repeat(32)}`);
    assert.equal(site.builtFrom, 'ss_pushed');
    assert.equal(site.selected, 'ss_with_tables');
  });

  test('a failed selection lookup after a successful sync reports uncertainty', async () => {
    server.failList = true;
    const cwd = await project('list-unavailable');
    const run = await runCli(['preview', '--json'], { env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(site.selected, 'ss_with_tables');
    assert.equal(site.previews.length, 1);
    assert.equal(await lastPreview(cwd), site.preview);
    assert.match(run.json.problems[0].message, /Could not verify moves\.csv/);
    assert.doesNotMatch(run.stderr, /did not read|would go live without/);
  });

  test('a failed sync leaves the first preview and a warning to retry', async () => {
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
    assert.match(run.stderr, /Could not verify moves\.csv for the new site code \(UNAVAILABLE: Try again\.\)/);
    assert.match(run.stderr, /Run `foliwake preview` again before publishing/);
    assert.doesNotMatch(run.stderr, /did not read|would go live without/);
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
