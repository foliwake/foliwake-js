// `foliwake preview` of a commit whose code names a table for the first time (packages/cli/src/unread-tables.ts). The
// server reads the tables of a source as its live code names them, so the release of that code can go live without
// the table: the command says so before anybody publishes, and what to do after. It asks the server nothing more for
// it, and never replaces a preview that somebody built after it started. `--json` has the sitemap that the text prints.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, failure, startFakeCoreServer } from './helpers/fake-core-server.js';

const NEW_CODE = `cd_${'7'.repeat(64)}`;
const BUILT = `sr_${'1'.repeat(32)}`;
const PLAIN = 'version: 1\n';
const redirectsFrom = (...files) =>
  `${PLAIN}redirects:\n  from:\n${files.map((file) => `    - path: ${file}\n`).join('')}`;
const REDIRECTS = { accepted: true, rows: 1, omitted: 0, errors: 0, notes: 0, examples: [] };
const SITEMAP = { target: '/sitemap.xml', urls: 3, none: null, changes: { added: 1, removed: 0 } };
const WARNING =
  'moves.csv may not go live with the new site code: the server reads the tables that the live code names. If ' +
  'anything is missing after you publish that code, run `foliwake preview` and `foliwake publish --redirects` once more.';
const REQUESTS = [
  'sources.list',
  'sites.status',
  'sources.push',
  'operations.wait',
  'channels.preview',
  'operations.wait',
  'sites.list',
  'sites.status',
];

describe('preview: the tables that new site code names', () => {
  let fake;
  let home;
  let env;
  /** The state of the fake site, and how the server answers in a test. */
  let site;
  let asked;

  function previewVersion() {
    const newCode = site.waiting ? { preview_update: 'migration' } : { prepared_for_code: NEW_CODE };
    return {
      site_release: site.preview,
      generation: 1,
      pages: ['d'],
      inputs: { content: { snapshot: 'ss_pushed', sequence: 1 } },
      code_release: site.waiting ? NEW_CODE : answers.CD,
      live_code_release: answers.CD,
      ...(site.newCode ? newCode : {}),
    };
  }

  const status = () => ({
    ...answers.siteStatus,
    live: { ...answers.siteStatus.live, source_revision: site.liveRevision },
    preview: site.preview ? { site_release: site.preview } : null,
    previewVersion: site.preview ? previewVersion() : null,
    operations: site.operations,
  });

  function push() {
    if (site.replacedWhileSending) site.preview = answers.SR_OLD;
    return { ...answers.operation('sync', { results: [] }), id: 'push' };
  }

  function preview({ expect }) {
    if (expect.preview !== site.preview)
      throw failure('PREVIEW_CHANGED', 'conflict', 'Another preview came first.', 409);
    site.preview = BUILT;
    return { ...answers.operation('preview', null, 'queued'), id: 'preview' };
  }

  const finished = ({ id }) =>
    id === 'push'
      ? answers.operation('sync', { results: [] })
      : answers.operation('preview', { siteRelease: BUILT, diagnostics: [], ...site.result });

  function handlers() {
    const selected = { snapshot: 'ss_initial' };
    const all = {
      'sources.list': () => ({ site: 'my-site', sources: [{ id: 'content', plugin: 'cli-push', selected }] }),
      'sources.push': push,
      'sites.status': status,
      'sites.list': () => answers.sitesList,
      'channels.preview': preview,
      'operations.wait': finished,
    };
    const recorded = (name) => (input) => {
      asked.push(name);
      return all[name](input);
    };
    return Object.fromEntries(Object.keys(all).map((name) => [name, recorded(name)]));
  }

  before(async () => {
    fake = await startFakeCoreServer();
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  beforeEach(() => {
    asked = [];
    site = { newCode: true, preview: null, liveRevision: null, operations: [], result: {} };
    Object.assign(fake.handlers, handlers());
  });
  after(async () => {
    await fake?.close();
    await home?.cleanup();
  });

  function commitOf(cwd) {
    const identity = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
    const git = (...args) => execFileSync('git', [...identity, ...args], { cwd, encoding: 'utf8' });
    git('add', '--', 'site.yaml', 'collections');
    git('commit', '--quiet', '--allow-empty', '-m', 'code');
    return git('rev-parse', 'HEAD').trim();
  }

  /** The files of the code in the folder: `site.yaml`, and a collection that reads `table` when one is named. */
  async function writeCode(cwd, siteYaml, table) {
    await writeFile(path.join(cwd, 'site.yaml'), siteYaml);
    const collection = table ? JSON.stringify({ from: { path: table } }) : '{}';
    await writeFile(path.join(cwd, 'collections', table ? 'events.json' : '.draft.json'), collection);
  }

  /** A linked project whose last commit has this code; content/ has a page and three tables. */
  async function project(name, siteYaml, table = null) {
    const cwd = path.join(home.root, name);
    for (const folder of ['content', 'collections', '.foliwake'])
      await mkdir(path.join(cwd, folder), { recursive: true });
    await writeFile(path.join(cwd, 'content', 'index.md'), '---\nid: d\n---\n\n# Home\n');
    for (const file of ['moves.csv', 'more.csv', 'events.csv'])
      await writeFile(path.join(cwd, 'content', file), 'Source,Destination,Status\n/old,/,301\n');
    const link = { server: fake.origin, site: 'my-site', org: 'acme-org' };
    await writeFile(path.join(cwd, '.foliwake', 'connection.json'), JSON.stringify(link));
    execFileSync('git', ['init', '--quiet'], { cwd });
    await writeCode(cwd, siteYaml, table);
    return { cwd, commit: commitOf(cwd) };
  }

  async function previewed(cwd, ...flags) {
    const run = await runCli(['preview', ...flags], { env, cwd });
    assert.equal(run.code, 0, run.stderr);
    return run;
  }
  const spoken = (run) => run.stderr.replace(/\s+/g, ' ');

  test('a redirect table that only the new code names: told before publishing, with one build', async () => {
    const { cwd } = await project('first-day', redirectsFrom('moves.csv'));
    const text = await previewed(cwd);
    assert.ok(spoken(text).includes(WARNING), text.stderr);
    assert.deepEqual(asked, REQUESTS);
    const json = await previewed(cwd, '--json');
    assert.deepEqual(
      json.json.problems.map(({ code, severity, message }) => [code, severity, message]),
      [['PREVIEW_TABLES_UNREAD', 'warning', WARNING]],
    );
  });

  test('live code, or a commit that names no table: the same requests and no warning', async () => {
    const plain = await project('no-table', PLAIN);
    assert.doesNotMatch((await previewed(plain.cwd)).stderr, /may not go live/);
    assert.deepEqual(asked, REQUESTS);
    site.newCode = false;
    const live = await project('live-code', redirectsFrom('moves.csv'));
    assert.doesNotMatch((await previewed(live.cwd)).stderr, /may not go live/);
  });

  test('code that a migration left waiting in the preview: a sync reads its tables, so no warning', async () => {
    site.waiting = true;
    const { cwd } = await project('waiting', redirectsFrom('moves.csv'));
    assert.doesNotMatch((await previewed(cwd)).stderr, /may not go live/);
  });

  test('when the live commit is not known, a preview with redirects is not warned about', async () => {
    site.result = { redirects: REDIRECTS };
    const { cwd } = await project('shown', redirectsFrom('moves.csv'), 'events.csv');
    assert.doesNotMatch((await previewed(cwd)).stderr, /may not go live/);
    site.liveRevision = `git:${'0'.repeat(40)}`;
    assert.doesNotMatch((await previewed(cwd)).stderr, /may not go live/, 'a commit that this clone lacks');
  });

  test('when the live commit is known, only the tables that it does not name are told', async () => {
    const { cwd, commit } = await project('second-table', redirectsFrom('moves.csv'));
    site.operations = [{ ...answers.openWrite, code_release: answers.CD, source_revision: `git:${commit}` }];
    site.result = { redirects: REDIRECTS };
    await writeCode(cwd, redirectsFrom('moves.csv', 'more.csv'), 'events.csv');
    commitOf(cwd);
    const both = spoken(await previewed(cwd));
    assert.match(both, /events\.csv, more\.csv may not go live/);
    assert.match(both, /run `foliwake preview`, `foliwake publish` and `foliwake publish --redirects` once more\./);

    site.liveRevision = `git:${commitOf(cwd)}`;
    assert.doesNotMatch((await previewed(cwd)).stderr, /may not go live/);
  });

  test('a new table of a collection alone needs a plain publish', async () => {
    const { cwd, commit } = await project('collection', PLAIN);
    site.liveRevision = `git:${commit}`;
    await writeCode(cwd, PLAIN, 'events.csv');
    commitOf(cwd);
    assert.match(spoken(await previewed(cwd)), /events\.csv may not go live.* and `foliwake publish` once more\./);
  });

  test('a preview that somebody built while the pages were being sent is not replaced', async () => {
    site.replacedWhileSending = true;
    const { cwd } = await project('sending', PLAIN);
    const run = await runCli(['preview', '--json'], { env, cwd });
    assert.equal(run.code, 1, run.stderr);
    assert.equal(run.json.siteRelease, null);
    assert.match(run.json.problems[0].message, /Another preview came first/);
    assert.equal(site.preview, answers.SR_OLD);
    await assert.rejects(readFile(path.join(cwd, '.foliwake', 'last-preview.json')), { code: 'ENOENT' });
  });

  test('--json has the sitemap of the result, which the text prints as a line', async () => {
    site.newCode = false;
    site.result = { sitemap: SITEMAP };
    const { cwd } = await project('sitemap', PLAIN);
    assert.match(
      (await previewed(cwd)).stdout,
      /Sitemap \/sitemap\.xml: 3 addresses\. Against live: 1 would come, 0 would go\./,
    );
    assert.deepEqual((await previewed(cwd, '--json')).json.sitemap, SITEMAP);
    site.result = {};
    assert.equal('sitemap' in (await previewed(cwd, '--json')).json, false);
  });
});
