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
    assert.match(run.stdout, /Settings from \S+ of commit [0-9a-f]{7}: owns, mappings \(2 rules\), media, files\./);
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
    assert.match(run.stderr, /because the server's owner sets them: cache\./);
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

  const configFile = (cwd) => path.join(cwd, 'foliwake.config.json');
  const fileWith = (id, mappings) => {
    const sites = [site(id, { sources: [contentSource(mappings ? { mappings } : {})] })];
    return JSON.stringify({ version: 1, sites });
  };

  test('an uncommitted change of the file is not taken: code and settings are of one commit', async () => {
    const cwd = await project('changed', fileWith('changed', RULES));
    await writeFile(configFile(cwd), fileWith('changed', [{ match: 'index.md', path: '/draft' }]));
    const run = await connect(cwd, 'changed');
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(entry.sources[0].mappings, RULES);
    assert.match(run.stderr, /The settings come from \S+ of commit [0-9a-f]{7}, not from the changed file/);
    assert.match(run.stderr, /Uncommitted changes are not sent/);
  });

  test('a file that the commit lacks stops the command; --skip-settings goes without it', async () => {
    const cwd = await project('untracked', fileWith('untracked'));
    const git = (args) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_IDENTITY } });
    git(['rm', '--quiet', '--cached', 'foliwake.config.json']);
    git(['commit', '--quiet', '-m', 'without the file']);
    await writeFile(configFile(cwd), fileWith('untracked', RULES));
    const run = await connect(cwd, 'untracked');
    assert.equal(run.code, 1);
    assert.match(run.stderr, /it is not in commit [0-9a-f]{7}; commit it first/);
    assert.equal(creations('untracked').length, 0);
    const skipped = await connect(cwd, 'untracked', '--skip-settings');
    assert.equal(skipped.code, 0, skipped.stderr);
    assert.equal(updates('untracked').length, 0);
  });

  test('without code the settings are those of the folder, and the output says so', async () => {
    const cwd = await project('nocode', fileWith('nocode'));
    await writeFile(configFile(cwd), fileWith('nocode', RULES));
    const run = await runCli(['site', 'create', 'nocode', '--no-code'], { env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(entry.sources[0].mappings, RULES);
    assert.match(run.stdout, /Settings from foliwake\.config\.json in this folder: mappings/);
  });

  test('a disabled source lends nothing, also with --skip-settings', async () => {
    const off = { enabled: false, mappings: [{ match: 'x.md', path: '/off' }], owns: ['/off'], displayName: 'Off' };
    const alone = await project('off', [site('off', { sources: [contentSource(off)] })]);
    const refused = await connect(alone, 'off');
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /source content \(local-markdown\): it is disabled here/);
    const skipped = await connect(alone, 'off', '--skip-settings');
    assert.equal(skipped.code, 0, skipped.stderr);
    assert.equal(updates('off').length, 0);

    const enabled = contentSource({ id: 'pages', mappings: RULES });
    const both = await project('both', [site('both', { sources: [contentSource(off), enabled] })]);
    const run = await connect(both, 'both');
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(entry.sources, [{ ...createdEntry('both').sources[0], mappings: RULES }]);
  });

  test('unknown settings stop the command by name, wherever they are', async () => {
    const source = contentSource({ mapings: RULES, settings: { root: './content', deep: true } });
    const sites = [site('unknown', { sources: [source], code: { root: '.', deployBrnch: 'main' }, medai: {} })];
    const cwd = await project('unknown', JSON.stringify({ version: 1, sites, listners: {} }));
    const run = await connect(cwd, 'unknown');
    assert.equal(run.code, 1);
    assert.equal(creations('unknown').length, 0);
    for (const key of ['mapings', 'settings.deep', 'code.deployBrnch', 'medai', 'listners'])
      assert.ok(run.stderr.includes(`unknown setting "${key}"`), `${key}: ${run.stderr}`);
  });

  test('unknown keys inside a setting: refused before creation, left out alone with --skip-settings', async () => {
    const extra = {
      media: { loading: 'eager', reszie: 'engine' },
      sitemap: { origin: 'https://docs.example', orign: 'x' },
      files: { allow: ['text'], alow: [], limits: { audio: { maxBytes: 5, max: 6 } } },
    };
    const cwd = await project('nested', [site('nested', { sources: [contentSource({ mappings: RULES })], ...extra })]);
    const run = await connect(cwd, 'nested');
    assert.equal(run.code, 1);
    assert.equal(creations('nested').length, 0);
    for (const key of ['media.reszie', 'sitemap.orign', 'files.alow', 'files.limits.audio.max'])
      assert.ok(run.stderr.includes(`unknown setting "${key}"`), `${key}: ${run.stderr}`);
    const skipped = await connect(cwd, 'nested', '--skip-settings');
    assert.equal(skipped.code, 0, skipped.stderr);
    assert.deepEqual(entry.sources[0].mappings, RULES);
    assert.deepEqual(entry.media, { loading: 'eager' });
    assert.deepEqual(entry.sitemap, { origin: 'https://docs.example' });
    assert.deepEqual(entry.files, { allow: ['text'], limits: { audio: { maxBytes: 5 } } });
  });

  test('address rules with an unknown key are refused, and skipped together', async () => {
    const mappings = [...RULES, { match: 'x.md', pth: '/x' }];
    const sources = [contentSource({ mappings, owns: ['=/', '/notes'] })];
    const cwd = await project('rule-key', [site('rule-key', { sources })]);
    const run = await connect(cwd, 'rule-key');
    assert.equal(run.code, 1);
    assert.match(run.stderr, /unknown setting "mappings\[2\]\.pth"/);
    const skipped = await connect(cwd, 'rule-key', '--skip-settings');
    assert.equal(skipped.code, 0, skipped.stderr);
    assert.equal(entry.sources[0].mappings, undefined);
    assert.deepEqual(entry.sources[0].owns, ['=/', '/notes']);
  });

  test('a file without a usable list of sites or sources stops the command, also with --skip-settings', async () => {
    const files = {
      'no-sites': [{ version: 1, siets: [{ id: 'demo' }] }, /has no list "sites".*unknown settings siets/],
      'map-sites': [{ version: 1, sites: { id: 'x' } }, /has no list "sites"/],
      'odd-sites': [{ version: 1, sites: ['x'] }, /has no list "sites"/],
      'none-sites': [{ version: 1, sites: [] }, /has no list "sites"/],
      'no-sources': [{ version: 1, sites: [site('x', { souces: [] })] }, /site x, has no list "sources".*souces/],
    };
    for (const [name, [file, said]] of Object.entries(files)) {
      const cwd = await project(name, JSON.stringify(file));
      for (const flags of [[], ['--skip-settings']]) {
        const run = await connect(cwd, name, ...flags);
        assert.equal(run.code, 1, name);
        assert.match(run.stderr, said);
      }
      assert.equal(creations(name).length, 0, name);
    }
  });

  test('after --skip-settings exactly the taken settings are sent; nothing else of the file', async () => {
    const source = contentSource({
      mappings: RULES,
      operator: { allowPrivateHosts: ['10.0.0.1'] },
      credentials: { token: 'MY_TOKEN' },
      settings: { root: './content', within: '.' },
    });
    const file = {
      version: 1,
      listeners: { livePort: 8080 },
      cache: { url: 'http://cache.example' },
      sites: [
        {
          id: 'exact',
          org: 'another-org',
          code: { root: '.', repository: 'https://git.example/x', deployBranch: 'release', buildPrefix: 'b-' },
          sources: [source],
          media: { loading: 'eager' },
          storage: { endpoint: 'http://127.0.0.1:1', bucket: 'local', accessKeyEnv: 'KEY', secretKeyEnv: 'SECRET' },
          stateDir: './.foliwake',
          previewTokenEnv: 'LOCAL_TOKEN',
          liveHosts: ['docs.example.com'],
          previewBaseHost: 'preview.example.com',
          branchHostDomain: 'example.com',
          cache: { provider: 'cloudflare', zoneIdEnv: 'ZONE', purgeTokenEnv: 'PURGE' },
        },
      ],
    };
    const cwd = await project('exact', JSON.stringify(file));
    const run = await connect(cwd, 'exact', '--skip-settings');
    assert.equal(run.code, 0, run.stderr);
    const before = createdEntry('exact');
    const sent = {
      ...before,
      media: { loading: 'eager' },
      sources: [{ ...before.sources[0], mappings: RULES }],
    };
    assert.deepEqual(updates('exact')[0].input, { site: 'exact', expect: { revision: 7 }, entry: sent });
    const hosts = ['liveHosts', 'previewBaseHost', 'branchHostDomain'];
    const named = [...hosts, 'cache', 'code.deployBranch', 'code.buildPrefix'];
    for (const key of named) assert.ok(run.stderr.includes(key), key);
    assert.match(run.stderr, /: operator\n/);
    assert.match(run.stderr, /: credentials\n/);
    assert.doesNotMatch(run.stderr, /MY_TOKEN|SECRET|10\.0\.0\.1/, 'names of settings, never their values');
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
    assert.match(run.stderr, /foliwake\.config\.json of commit [0-9a-f]{7} is not valid JSON/);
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
    assert.match(json.stderr, /SITE_CONFIG_INVALID/, 'the reason also with --json');
    const direct = await runCli(['site', 'create', 'refused', '--relink', '--json'], { env, cwd });
    assert.equal(direct.code, 1);
    assert.equal(direct.json.operation.state, 'succeeded', 'the creation itself');
    assert.equal(direct.json.result.site, 'refused');
    assert.match(direct.stderr, /SITE_CONFIG_INVALID[\s\S]*foliwake site set --site refused/);
    assert.ok(run.stderr.includes(`foliwake site set --site refused sources.0.mappings '${JSON.stringify(RULES)}'`));
  });
});
