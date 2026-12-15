// `foliwake connect --create` and `site create` with the project's own settings (foliwake.config.json): the new site
// takes the ones that say how content/ is read, and what it cannot take stops the command before anything is sent.
// Against a fake server that keeps the entry of the site it creates.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const RULES = [{ match: 'index.md', path: '/' }, { match: '{page}.md', path: '/notes/{page}' }];
const contentSource = (extra = {}) => ({
  id: 'content',
  plugin: 'local-markdown',
  owns: ['/'],
  settings: { root: './content' },
  ...extra,
});

/** The entry a server gives a new site (the fields an organisation admin sees). */
const createdEntry = (id) => ({
  id,
  org: 'acme-org',
  sources: [
    { id: 'content', displayName: 'Project pages', plugin: 'cli-push', owns: ['/'], settings: { root: 'pushed' } },
  ],
  previewTokenEnv: 'X__PREVIEW_TOKEN',
});

describe('a new site and the settings of foliwake.config.json', () => {
  let fake;
  let home;
  let env;
  let entry;
  let refuseUpdate;
  const created = (id) => ({ ...answers.siteCreateResult, site: id });
  before(async () => {
    const handlers = {
      'sites.list': () => answers.sitesList,
      'sites.create': ({ site }) => {
        entry = createdEntry(site);
        return { ...answers.operation('create', null, 'queued'), site };
      },
      'operations.wait': ({ site }) => ({ ...answers.operation('create', created(site)), site }),
      'sites.get': ({ site }) => ({
        site,
        org: 'acme-org',
        revision: 7,
        updatedAt: '2026-12-15T00:00:00Z',
        entry,
        serverFields: 'hidden',
      }),
      'sites.update': (input) => {
        if (refuseUpdate) throw { coreError: refuseUpdate };
        entry = input.entry;
        return { site: input.site, revision: 8 };
      },
    };
    fake = await startFakeCoreServer({ handlers });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  beforeEach(() => {
    entry = null;
    refuseUpdate = null;
  });
  after(async () => {
    await fake?.close();
    await home?.cleanup();
  });

  /** A project with one commit; `config`: foliwake.config.json as text or as sites. */
  async function project(name, config) {
    const cwd = path.join(home.root, name);
    await mkdir(path.join(cwd, 'content'), { recursive: true });
    await writeFile(path.join(cwd, 'content', 'index.md'), '---\nid: home\n---\n\n# Home\n');
    const text = typeof config === 'string' ? config : JSON.stringify({ version: 1, sites: config });
    await writeFile(path.join(cwd, 'foliwake.config.json'), text);
    const git = (args) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_IDENTITY } });
    git(['init', '--quiet', '--initial-branch', 'main']);
    git(['add', '.']);
    git(['commit', '--quiet', '-m', 'first']);
    return cwd;
  }

  const site = (id, extra) => ({ id, code: { root: '.' }, ...extra });
  const updates = (id) => fake.rpcCalls('sites.update').filter((call) => call.input.site === id);
  const creations = (id) => fake.rpcCalls('sites.create').filter((call) => call.input.site === id);
  const connect = (cwd, id, ...flags) => runCli(['connect', '--create', id, ...flags], { env, cwd });

  test('the address rules, owned paths and site settings are on the new site, and the output says so', async () => {
    const settings = { media: { loading: 'eager' }, files: { allow: ['text'] } };
    const sources = [contentSource({ mappings: RULES, owns: ['=/', '/notes'] })];
    const cwd = await project('rules', [site('rules', { sources, ...settings })]);
    const run = await connect(cwd, 'rules');
    assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
    assert.deepEqual(entry, {
      ...createdEntry('rules'),
      ...settings,
      sources: [{ ...createdEntry('rules').sources[0], owns: ['=/', '/notes'], mappings: RULES }],
    });
    assert.deepEqual(updates('rules')[0].input.expect, { revision: 7 });
    assert.match(run.stdout, /Settings from foliwake\.config\.json: owns, mappings \(2 rules\), media, files\./);
  });

  test('`site create` takes them too', async () => {
    const cwd = await project('direct', [site('direct', { sources: [contentSource({ mappings: RULES })] })]);
    const run = await runCli(['site', 'create', 'direct'], { env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(entry.sources[0].mappings, RULES);
  });

  test('a project without settings of its own changes nothing on the new site', async () => {
    const cwd = await project('plain', [site('plain', { sources: [contentSource()] })]);
    const run = await connect(cwd, 'plain');
    assert.equal(run.code, 0, run.stderr);
    assert.equal(updates('plain').length, 0);
    assert.equal(fake.rpcCalls('sites.get').filter((call) => call.input.site === 'plain').length, 0);
    assert.doesNotMatch(run.stdout, /Settings from/);
  });

  test('what a new site cannot take stops the command before anything is sent, with every name', async () => {
    const sources = [
      contentSource({ mappings: RULES, operator: { maxDiskBytes: 1 } }),
      { id: 'other', plugin: 'local-markdown', owns: ['/o'], settings: { root: '../other' } },
      { id: 'drive', plugin: 'google-drive', owns: ['/d'], settings: {} },
    ];
    const cwd = await project('several', [site('several', { sources, cache: { plan: 'pro' } })]);
    const run = await connect(cwd, 'several');
    assert.equal(run.code, 1);
    assert.equal(creations('several').length, 0);
    assert.match(run.stderr, /source other \(local-markdown\): only content\/ is sent/);
    assert.match(run.stderr, /source drive \(google-drive\).*foliwake source add/);
    assert.match(run.stderr, /source content \(local-markdown\): operator/);
    assert.match(run.stderr, /The server sets these itself.*: cache \(/);
    assert.match(run.stderr, /Nothing was created/);
    assert.match(run.stderr, /--skip-settings/);

    const skipped = await connect(cwd, 'several', '--skip-settings');
    assert.equal(skipped.code, 0, skipped.stderr);
    assert.deepEqual(entry.sources[0].mappings, RULES, 'what it can take is still taken');
    assert.match(skipped.stderr, /Not on the new site/);
  });

  test('the settings a server or this computer has of its own are no reason to stop', async () => {
    const own = { stateDir: './.foliwake', storage: { endpoint: 'http://127.0.0.1:1', bucket: 'x' } };
    const hosts = { liveHosts: ['own.localhost'], previewBaseHost: 'preview.own.localhost' };
    const cwd = await project('own', [site('own', { sources: [contentSource()], ...own, ...hosts })]);
    const run = await connect(cwd, 'own');
    assert.equal(run.code, 0, run.stderr);
    assert.equal(updates('own').length, 0);
  });

  test('several sites in the file: the one with the new id, else a refusal that lists them', async () => {
    const sites = [
      site('first', { sources: [contentSource()] }),
      site('second', { sources: [contentSource({ mappings: RULES })] }),
    ];
    const cwd = await project('multi', sites);
    const unknown = await connect(cwd, 'third');
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /first, second/);
    assert.equal(creations('third').length, 0);
    const known = await connect(cwd, 'second');
    assert.equal(known.code, 0, known.stderr);
    assert.deepEqual(entry.sources[0].mappings, RULES);
  });

  test('a file that is no JSON is refused before anything is sent', async () => {
    const cwd = await project('broken', '{ "version": 1, ');
    const run = await connect(cwd, 'broken');
    assert.equal(run.code, 1);
    assert.match(run.stderr, /foliwake\.config\.json is not valid JSON/);
    assert.equal(creations('broken').length, 0);
  });

  test('settings the server refuses: exit 1, the site is there, and the commands that set them', async () => {
    refuseUpdate = {
      code: 'SITE_CONFIG_INVALID',
      category: 'invalid',
      retryable: false,
      message: 'The site settings have problems; nothing was saved.',
      fields: [{ path: '', message: 'mappings[0]: "match" is wrong' }],
    };
    const cwd = await project('refused', [site('refused', { sources: [contentSource({ mappings: RULES })] })]);
    const run = await connect(cwd, 'refused');
    assert.equal(run.code, 1);
    assert.match(run.stderr, /site refused exists and this folder is linked to it, but it does not have/);
    assert.match(run.stderr, /SITE_CONFIG_INVALID.*"match" is wrong/s);
    const json = await connect(cwd, 'refused', '--force', '--json');
    assert.equal(json.code, 1);
    assert.deepEqual(json.json, { server: fake.origin, site: 'refused', created: true });
    assert.ok(run.stderr.includes(`foliwake site set --site refused sources.0.mappings '${JSON.stringify(RULES)}'`));
  });
});
