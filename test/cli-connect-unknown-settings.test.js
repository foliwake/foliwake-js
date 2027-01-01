// Keys of foliwake.config.json that the engine does not know, at every level, and files without usable lists: refused
// before a site is created. With --skip-settings only they are left out, and what is sent is still valid.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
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

describe('unknown settings of foliwake.config.json', () => {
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
      files: { allow: ['text'], alow: [], limits: { audio: { maxBytes: 5, max: 6 } } },
    };
    const cwd = await project('nested', [site('nested', { sources: [contentSource({ mappings: RULES })], ...extra })]);
    const run = await connect(cwd, 'nested');
    assert.equal(run.code, 1);
    assert.equal(creations('nested').length, 0);
    for (const key of ['media.reszie', 'files.alow', 'files.limits.audio.max'])
      assert.ok(run.stderr.includes(`unknown setting "${key}"`), `${key}: ${run.stderr}`);
    const skipped = await connect(cwd, 'nested', '--skip-settings');
    assert.equal(skipped.code, 0, skipped.stderr);
    assert.deepEqual(newSite.entry.sources[0].mappings, RULES);
    assert.deepEqual(newSite.entry.media, { loading: 'eager' });
    assert.deepEqual(newSite.entry.files, { allow: ['text'], limits: { audio: { maxBytes: 5 } } });
  });

  test('a setting that loses all its keys is left out with --skip-settings; the others are still taken', async () => {
    const empty = {
      media: { reszie: 'engine' },
      files: { limits: { audio: { max: 5 } } },
    };
    const sources = [contentSource({ mappings: RULES })];
    const cwd = await project('emptied', [site('emptied', { sources, ...empty })]);
    const run = await connect(cwd, 'emptied', '--skip-settings');
    assert.equal(run.code, 0, run.stderr);
    const before = createdEntry('emptied');
    const taken = { ...before, files: {}, sources: [{ ...before.sources[0], mappings: RULES }] };
    const [update] = updates('emptied');
    assert.deepEqual(update.input.entry, taken, 'no empty media or limits');
  });

  test('the retired site setting `sitemap` is never sent, whatever it holds, and the command says so', async () => {
    const values = { origin: { origin: 'https://docs.example' }, typo: { orign: 'x' }, text: 'yes' };
    for (const [name, sitemap] of Object.entries(values)) {
      const id = `old-${name}`;
      const media = { loading: 'eager' };
      const cwd = await project(id, [site(id, { sources: [contentSource({ mappings: RULES })], media, sitemap })]);
      const run = await connect(cwd, id);
      assert.equal(run.code, 0, run.stderr);
      assert.equal(Object.hasOwn(newSite.entry, 'sitemap'), false, name);
      assert.deepEqual(newSite.entry.media, media, 'the other settings are taken');
      const said = `${run.stdout}${run.stderr}`;
      assert.match(said, /"sitemap" is not a setting of a site any more.*write `sitemap: true` in site\.yaml/, name);
      assert.doesNotMatch(said, /unknown setting "sitemap/, name);
    }
    const without = await project('old-none', [site('old-none', { sources: [contentSource()] })]);
    const quiet = await connect(without, 'old-none');
    assert.doesNotMatch(`${quiet.stdout}${quiet.stderr}`, /sitemap/);
  });

  test('a setting that needs another one is left out with it: a resizing CDN without its address', async () => {
    const pairs = {
      'no-cdn-base': [{ resize: 'cdn', cdnBsae: 'https://media.example' }, /media\.resize: needs media\.cdnBase/],
      'no-resize': [{ reszie: 'cdn', cdnBase: 'https://media.example' }, /media\.cdnBase: needs media\.resize "cdn"/],
    };
    for (const [name, [pair, leftOut]] of Object.entries(pairs)) {
      const media = { ...pair, loading: 'eager' };
      const cwd = await project(name, [site(name, { sources: [contentSource({ mappings: RULES })], media })]);
      const run = await connect(cwd, name, '--skip-settings');
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(newSite.entry.media, { loading: 'eager' }, name);
      assert.match(run.stderr, leftOut, 'the known setting that is lost is named too');
      assert.deepEqual(newSite.entry.sources[0].mappings, RULES);
    }
  });

  test('a setting the project left empty itself is taken as it is', async () => {
    const cwd = await project('own-empty', [site('own-empty', { sources: [contentSource()], files: {} })]);
    const run = await connect(cwd, 'own-empty');
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(newSite.entry.files, {}, 'it turns data files on');
  });

  test('`collections` is `{}` or nothing: another value is named before creation, and left out whole', async () => {
    const values = {
      'tables-on': [true, /collections: must be \{\} \(it turns the reading of collection tables on\)/, undefined],
      'tables-null': [null, /collections: must be \{\}/, undefined],
      'tables-typo': [{ tabels: true }, /unknown setting "collections\.tabels"/, undefined],
      'tables-off': [{ enabled: false }, /unknown setting "collections\.enabled"/, undefined],
    };
    for (const [name, [collections, said, taken]] of Object.entries(values)) {
      const cwd = await project(name, [site(name, { sources: [contentSource({ mappings: RULES })], collections })]);
      const run = await connect(cwd, name);
      assert.equal(run.code, 1, name);
      assert.equal(creations(name).length, 0, name);
      assert.match(run.stderr, said, name);
      const skipped = await connect(cwd, name, '--skip-settings');
      assert.equal(skipped.code, 0, skipped.stderr);
      assert.deepEqual(newSite.entry.collections, taken, name);
      assert.deepEqual(newSite.entry.sources[0].mappings, RULES, 'the others are still taken');
    }
  });

  test('`data`, the older name of `files`: its own keys, extensions in allow', async () => {
    const data = { allow: ['.csv'], maxReleaseBytes: 1000, limits: { audio: { maxBytes: 5 } } };
    const cwd = await project('alias', [site('alias', { sources: [contentSource()], data })]);
    const run = await connect(cwd, 'alias');
    assert.equal(run.code, 1);
    assert.equal(creations('alias').length, 0);
    assert.match(run.stderr, /unknown setting "data\.limits"/);
    const skipped = await connect(cwd, 'alias', '--skip-settings');
    assert.equal(skipped.code, 0, skipped.stderr);
    assert.deepEqual(newSite.entry.data, { allow: ['.csv'], maxReleaseBytes: 1000 });
    assert.equal(newSite.entry.files, undefined);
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
    assert.equal(newSite.entry.sources[0].mappings, undefined);
    assert.match(skipped.stderr, /mappings: an address rule has an unknown setting, so none is taken/);
    assert.deepEqual(newSite.entry.sources[0].owns, ['=/', '/notes']);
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

  test('a file that is no JSON is refused before anything is sent', async () => {
    const cwd = await project('broken', '{ "version": 1, ');
    const run = await connect(cwd, 'broken');
    assert.equal(run.code, 1);
    assert.match(run.stderr, /foliwake\.config\.json of commit [0-9a-f]{7} is not valid JSON/);
    assert.equal(creations('broken').length, 0);
  });
});
