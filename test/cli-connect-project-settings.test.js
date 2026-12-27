// `foliwake connect --create` and `site create` with the project's own settings (foliwake.config.json): the new site
// takes the ones that say how content/ is read, and what it cannot take stops the command before anything is sent.
// Settings nobody knows: cli-connect-unknown-settings.test.js.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';

import { connectStep } from '../packages/cli/dist/create-connect.js';
import { runCli } from './helpers/cli.js';
import {
  GIT_IDENTITY,
  RULES,
  connect,
  contentSource,
  createdEntry,
  creations,
  newSite,
  project,
  site,
  updates,
} from './helpers/new-site.js';

describe('a new site and the settings of foliwake.config.json', () => {
  test('the address rules, owned paths and site settings are on the new site, and the output says so', async () => {
    const settings = { media: { loading: 'eager' }, files: { allow: ['text'] } };
    const sources = [contentSource({ mappings: RULES, owns: ['=/', '/notes'] })];
    const cwd = await project('rules', [site('rules', { sources, ...settings })]);
    const run = await connect(cwd, 'rules');
    assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
    assert.deepEqual(newSite.entry, {
      ...createdEntry('rules'),
      ...settings,
      sources: [{ ...createdEntry('rules').sources[0], owns: ['=/', '/notes'], mappings: RULES }],
    });
    assert.deepEqual(updates('rules')[0].input.expect, { revision: 7 });
    assert.match(run.stdout, /Settings from \S+ of commit [0-9a-f]{7}: owns, mappings \(2 rules\), media, files\./);
  });

  test('`collections: {}` is on the new site: it reads the tables of the collections', async () => {
    const cwd = await project('tables', [site('tables', { sources: [contentSource()], collections: {} })]);
    const run = await connect(cwd, 'tables');
    assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
    const [update] = updates('tables');
    assert.deepEqual(update.input.entry, { ...createdEntry('tables'), collections: {} });
    assert.deepEqual(newSite.entry.collections, {});
    assert.match(run.stdout, /Settings from \S+ of commit [0-9a-f]{7}: collections\./);
  });

  test('`site create` takes them too', async () => {
    const settings = { sources: [contentSource({ mappings: RULES })], collections: {} };
    const cwd = await project('direct', [site('direct', settings)]);
    const run = await runCli(['site', 'create', 'direct'], { env: newSite.env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(newSite.entry.sources[0].mappings, RULES);
    assert.deepEqual(newSite.entry.collections, {});
  });

  /** A collection file of the code that reads `from`. */
  const collectionReading = (from) => JSON.stringify({ schema: 'foliwake-collection/1', model: 'link', from });

  test('collections that read content/ under another source id stop the command, with how to align them', async () => {
    const sources = [contentSource({ id: 'pages' })];
    const files = {
      'collections/links.json': collectionReading({ source: 'pages', path: 'data/links.json' }),
      'collections/terms.json': collectionReading({ source: 'nowhere', path: 'data/terms.csv' }),
      'collections/kept.json': collectionReading({ path: 'data/kept.csv' }),
    };
    const cwd = await project('renamed', [site('renamed', { sources, collections: {} })], files);
    const run = await connect(cwd, 'renamed');
    assert.equal(run.code, 1);
    assert.equal(creations('renamed').length, 0);
    assert.match(run.stderr, /collections\/links\.json reads the source "pages", the source of content\/ in /);
    assert.match(run.stderr, /collections\/terms\.json reads the source "nowhere", which no source has/);
    assert.match(run.stderr, /the new site reads content\/ as the source "content"/);
    assert.match(run.stderr, /"id": "content" for the source of content\//);
    assert.doesNotMatch(run.stderr, /kept\.json/);
    assert.match(run.stderr, /COLLECTION_SOURCE_UNKNOWN/);
    assert.match(run.stderr, /Nothing was created/);

    const skipped = await connect(cwd, 'renamed', '--skip-settings');
    assert.equal(skipped.code, 0, skipped.stderr);
    assert.match(skipped.stderr, /collections\/links\.json reads the source "pages"/);
    assert.deepEqual(newSite.entry.collections, {});
  });

  test('a collection that reads another source of the file is named with that source only', async () => {
    const sources = [contentSource(), { id: 'drive', plugin: 'google-drive', owns: ['/d'], settings: {} }];
    const files = { 'collections/sheet.json': collectionReading({ source: 'drive', path: 'Data/Sheet' }) };
    const cwd = await project('drive-table', [site('drive-table', { sources })], files);
    const run = await connect(cwd, 'drive-table');
    assert.equal(run.code, 1);
    assert.match(run.stderr, /source drive \(google-drive\).*foliwake source add/);
    assert.doesNotMatch(run.stderr, /sheet\.json/);
  });

  test('in a terminal, settings that stop a new site stop it before a server is asked or signed in to', async () => {
    const cwd = await project('preflight', [site('preflight', { sources: [contentSource()], collections: true })]);
    const signIns = [];
    const err = [];
    const step = {
      target: cwd,
      siteId: 'preflight',
      committed: true,
      interactive: true,
      createSite: true,
      linkSite: undefined,
      server: 'https://foliwake.invalid',
      relink: false,
      prompts: { input: process.stdin, output: process.stdout },
      signIn: async (origin) => signIns.push(origin) > 0,
    };
    const io = { out: () => {}, err: (line) => err.push(line) };
    assert.equal(await connectStep(step, io), 1);
    assert.deepEqual(signIns, []);
    assert.match(err.join('\n'), /collections: must be \{\}/);
    assert.equal(creations('preflight').length, 0);
  });

  test('the collections are those of the commit that is sent', async () => {
    const files = { 'collections/links.json': collectionReading({ source: 'pages', path: 'data/links.json' }) };
    const cwd = await project('fixed-later', [site('fixed-later', { sources: [contentSource()] })], files);
    await writeFile(path.join(cwd, 'collections/links.json'), collectionReading({ path: 'data/links.json' }));
    const run = await connect(cwd, 'fixed-later');
    assert.equal(run.code, 1);
    assert.match(run.stderr, /collections\/links\.json reads the source "pages"/);
    execFileSync('git', ['commit', '--quiet', '-am', 'align'], { cwd, env: { ...process.env, ...GIT_IDENTITY } });
    const fixed = await connect(cwd, 'fixed-later');
    assert.equal(fixed.code, 0, fixed.stderr);
  });

  test('a project without settings of its own changes nothing on the new site', async () => {
    const cwd = await project('plain', [site('plain', { sources: [contentSource()] })]);
    const run = await connect(cwd, 'plain');
    assert.equal(run.code, 0, run.stderr);
    assert.equal(updates('plain').length, 0);
    assert.equal(newSite.fake.rpcCalls('sites.get').filter((call) => call.input.site === 'plain').length, 0);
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
    assert.deepEqual(newSite.entry.sources[0].mappings, RULES, 'what it can take is still taken');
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
    assert.deepEqual(newSite.entry.sources[0].mappings, RULES);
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
    const run = await runCli(['site', 'create', 'nocode', '--no-code'], { env: newSite.env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(newSite.entry.sources[0].mappings, RULES);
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
    assert.deepEqual(newSite.entry.sources, [{ ...createdEntry('both').sources[0], mappings: RULES }]);
  });

  test('the folder of draft pictures is of this computer: neither sent nor refused', async () => {
    const cwd = await project('drafts', [
      site('drafts', { sources: [contentSource()], draftPicturesDir: '../drafts' }),
    ]);
    const run = await connect(cwd, 'drafts');
    assert.equal(run.code, 0, run.stderr);
    assert.equal(updates('drafts').length, 0);
    assert.doesNotMatch(run.stdout + run.stderr, /draftPicturesDir/);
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
    assert.deepEqual(newSite.entry.sources[0].mappings, RULES);
  });

  test('settings the server refuses: exit 1, the site is there, and the commands that set them', async () => {
    newSite.refuseUpdate = {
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
    assert.deepEqual(json.json, { server: newSite.fake.origin, site: 'refused', created: true });
    assert.match(json.stderr, /SITE_CONFIG_INVALID/, 'the reason also with --json');
    const direct = await runCli(['site', 'create', 'refused', '--relink', '--json'], { env: newSite.env, cwd });
    assert.equal(direct.code, 1);
    assert.equal(direct.json.operation.state, 'succeeded', 'the creation itself');
    assert.equal(direct.json.result.site, 'refused');
    assert.match(direct.stderr, /SITE_CONFIG_INVALID[\s\S]*foliwake site set --site refused/);
    assert.ok(run.stderr.includes(`foliwake site set --site refused sources.0.mappings '${JSON.stringify(RULES)}'`));
  });
});
