// A `foliwake asset` command always tells what it changed or may have changed, however it ends. One table: each command,
// each point at which its work can fail, run once for people and once with --json. A change whose answer never came is
// called unknown, with its request id; a first step that is saved is told when the second one fails; work on several
// files that an error ends still reports the files before it. And the command line is read as it was meant.
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { assetHome } from './helpers/asset-project.js';
import { sha256Of, startFilesApi } from './helpers/fake-files-api.js';

const picture = (seed) => Buffer.concat([Buffer.from('\x89PNG', 'latin1'), Buffer.alloc(500, seed)]);
const [ONE, TWO, THREE] = [1, 2, 3].map(picture);
const [SOUND, OTHER_SOUND] = [Buffer.alloc(300, 8), Buffer.alloc(300, 9)];
const REQUEST = /^rq_\d{8}T\d{6}Z_[0-9a-hjkmnp-tv-z]{12}$/;
const COMMANDS = new URL('../packages/cli/dist/commands/asset/', import.meta.url);

const refusal = (code, category, retryable = false) => ({ code, category, retryable, message: `Said ${code}.` });
const LOCKED = refusal('STATE_LOCKED', 'busy', true);
const NOT_BOUND = refusal('SITE_NOT_ADOPTED', 'conflict');
const TOO_LONG = refusal('INVALID_INPUT', 'invalid');

/** Plans for the calls of one procedure: the answers in turn, the last one for every later call. */
const calls = (name, ...plans) => {
  let at = 0;
  return (called) => (called === name ? plans[Math.min(at++, plans.length - 1)] : undefined);
};

/** An item that the catalog has before the command runs, and whether the store has its bytes. */
function seed(api, itemPath, bytes, { stored = true } = {}) {
  const key = `${sha256Of(bytes)}.png`;
  api.state.stored.set(key, bytes);
  const file = { sha256: sha256Of(bytes), bytes: bytes.length, ext: 'png' };
  api.state.catalog.call('media.create', { request: `seed-${itemPath}`, path: itemPath, file });
  if (!stored) api.state.stored.delete(key);
}

const files = (...names) => names.map((name) => `content/${name}`);
const refusePut = (bytes, status, code) => (request) =>
  request.startsWith('PUT ') && request.includes(sha256Of(bytes))
    ? { status, body: { error: { code, message: `Said ${code}.` } } }
    : undefined;

const UNKNOWN = { error: { outcome: 'unknown', request: REQUEST } };
const MAY_BE_SAVED = [/may have been saved all the same \(request rq_/, /`foliwake asset request rq_\S+ --site docs/];
const NOT_UNKNOWN = /may have been saved/;

/**
 * `args` the command; `project` its files; `arrange` what the server has and how it fails; `stderr`, `stdout` what a
 * person reads; `never` what nobody may read; `json` what the answer holds (a RegExp matches, a function checks).
 */
const ROWS = [
  {
    name: 'add: no answer to the new item',
    args: ['add', 'content/a.png'],
    arrange: (api) => (api.state.catalog.intercept = calls('media.create', undefined, 'lost')),
    stderr: [...MAY_BE_SAVED, new RegExp(`${ONE.length} bytes sent`)],
    json: { added: [], failed: [{ outcome: 'unknown', request: REQUEST, sent: ONE.length }], ...UNKNOWN },
    saved: { a: 1 },
  },
  {
    name: 'add: a server that fails without a verdict each time',
    args: ['add', 'content/a.png'],
    arrange: (api) => (api.state.catalog.intercept = calls('media.create', refusal('INTERNAL', 'internal'))),
    stderr: MAY_BE_SAVED,
    json: { added: [], ...UNKNOWN },
  },
  {
    name: 'add: a server that says each time that it wrote nothing',
    args: ['add', 'content/a.png'],
    arrange: (api) => (api.state.catalog.intercept = calls('media.create', LOCKED)),
    stderr: [/STATE_LOCKED/],
    never: NOT_UNKNOWN,
    json: { added: [], error: { code: 'STATE_LOCKED', outcome: undefined, request: undefined } },
  },
  {
    name: 'add: a lost answer, then a refusal of the same request',
    args: ['add', 'content/a.png'],
    arrange: (api) => {
      const plans = [undefined, refusal('CATALOG_BUSY', 'busy', true), refusal('CATALOG_NAME_TAKEN', 'conflict')];
      api.state.catalog.intercept = calls('media.create', ...plans);
    },
    stderr: [/CATALOG_NAME_TAKEN/],
    never: NOT_UNKNOWN,
    json: { added: [], failed: [{ code: 'CATALOG_NAME_TAKEN', outcome: undefined }], error: undefined },
  },
  {
    name: 'add --update: no answer to the new version',
    args: ['add', 'content/a.png', '--update'],
    arrange: (api) => {
      seed(api, 'a', TWO);
      api.state.catalog.intercept = calls('media.addVersion', undefined, 'lost');
    },
    stderr: MAY_BE_SAVED,
    json: { added: [], ...UNKNOWN },
    saved: { a: 2 },
  },
  {
    name: 'add --update: the version is saved, its texts are refused',
    args: ['add', 'content/a.png', '--update', '--alt', 'New'],
    arrange: (api) => {
      seed(api, 'a', TWO);
      api.state.catalog.intercept = calls('media.edit', TOO_LONG);
    },
    stderr: [/INVALID_INPUT/, /This much is saved: .*a is updated, now at version 2/],
    never: NOT_UNKNOWN,
    json: { added: [], failed: [{ code: 'INVALID_INPUT', changed: { path: 'a', version: 2 } }], error: undefined },
    saved: { a: 2 },
  },
  {
    name: 'add --update: the version is saved, no answer to its texts',
    args: ['add', 'content/a.png', '--update', '--alt', 'New'],
    arrange: (api) => {
      seed(api, 'a', TWO);
      api.state.catalog.intercept = calls('media.edit', 'lost');
    },
    stderr: [...MAY_BE_SAVED, /This much is saved: .*now at version 2/],
    json: { failed: [{ outcome: 'unknown', changed: { version: 2 }, sent: ONE.length }], ...UNKNOWN },
    saved: { a: 2 },
  },
  {
    name: 'add: the picture is sent, its item is refused',
    args: ['add', 'content/a.png'],
    arrange: (api) => seed(api, 'other', ONE, { stored: false }),
    stderr: [/MEDIA_DUPLICATE/, new RegExp(`a\\.png: ${ONE.length} bytes sent`)],
    json: { added: [], failed: [{ code: 'MEDIA_DUPLICATE', sent: ONE.length }] },
  },
  {
    name: 'add: the server reads the picture and refuses it',
    args: ['add', 'content/a.png'],
    arrange: (api) => (api.state.intercept = refusePut(ONE, 422, 'CONTENT_DATA_INVALID')),
    stderr: [/CONTENT_DATA_INVALID/, new RegExp(`a\\.png: ${ONE.length} bytes sent`)],
    json: { added: [], failed: [{ code: 'CONTENT_DATA_INVALID', sent: ONE.length }] },
  },
  {
    name: 'add: an error ends the work at the second of three pictures',
    args: ['add', ...files('a.png', 'b.png', 'c.png')],
    project: { 'content/b.png': TWO, 'content/c.png': THREE },
    arrange: (api) => {
      const plans = [undefined, undefined, NOT_BOUND];
      api.state.catalog.intercept = calls('media.create', ...plans);
    },
    stdout: [/a\.png: added as a/],
    stderr: [/b\.png: SITE_NOT_ADOPTED/, /1 more file\(s\) not tried/],
    json: {
      added: [{ path: 'a', outcome: 'created' }],
      failed: [{ file: 'content/b.png', code: 'SITE_NOT_ADOPTED' }],
      notTried: files('c.png'),
      error: { code: 'SITE_NOT_ADOPTED' },
    },
    saved: { a: 1 },
  },
  {
    name: 'add: a data file is done, then the server has no catalog for the picture',
    args: ['add', ...files('s.mp3', 'a.png')],
    project: { 'content/s.mp3': SOUND },
    arrange: (api) => (api.state.catalog = null),
    stdout: [/s\.mp3\.ptr: /],
    stderr: [/has no media catalog/],
    json: { added: [{ pointer: 'content/s.mp3.ptr' }], error: { code: 'PROCEDURE_UNKNOWN' } },
    written: ['content/s.mp3.ptr'],
  },
  {
    name: 'add: the .gitignore line is written, the pointer cannot be',
    args: ['add', 'content/s.mp3'],
    project: { 'content/s.mp3': SOUND, 'content/s.mp3.ptr/in-the-way': 'x' },
    stderr: [/its line in \.gitignore is written already/],
    json: { added: [], failed: [{ problem: /its line in \.gitignore is written already/, sent: SOUND.length }] },
    written: ['content/.gitignore'],
  },
  {
    name: 'push: an error ends the work at the second of three data files',
    args: ['push', '--assets-over', '1'],
    project: { 'content/a.mp3': SOUND, 'content/b.mp3': OTHER_SOUND, 'content/c.mp3': Buffer.alloc(300, 10) },
    arrange: (api) => (api.state.intercept = refusePut(OTHER_SOUND, 403, 'ROLE_FORBIDS')),
    stdout: [/1 of 2 file\(s\) stored; 300 bytes uploaded/],
    stderr: [/b\.mp3: not stored \(ROLE_FORBIDS\)/, /1 more file\(s\) not tried/, /Error: ROLE_FORBIDS/],
    json: {
      outcomes: [
        { blob: { path: 'a.mp3' }, state: 'uploaded' },
        { blob: { path: 'b.mp3' }, state: 'failed', code: 'ROLE_FORBIDS' },
      ],
      sent: SOUND.length,
      hashed: (bytes) => bytes === 900,
      notTried: ['c.mp3'],
      error: { code: 'ROLE_FORBIDS' },
    },
  },
  {
    name: 'push --images: data files are done, then the server has no catalog',
    args: ['push', '--images', '--assets-over', '1'],
    project: { 'content/s.mp3': SOUND },
    arrange: (api) => (api.state.catalog = null),
    stdout: [/wrote content\/s\.mp3\.ptr/, /1 of 1 file\(s\) stored/, /0 of 1 picture\(s\)/],
    stderr: [/has no media catalog/],
    json: {
      outcomes: [{ state: 'uploaded' }],
      written: ['content/s.mp3.ptr'],
      pictures: { added: [], failed: [{ file: 'a.png' }] },
      error: { code: 'PROCEDURE_UNKNOWN' },
    },
    written: ['content/s.mp3.ptr'],
  },
  {
    name: 'push --images: no answer to the second of three pictures',
    args: ['push', '--images'],
    project: { 'content/b.png': TWO, 'content/c.png': THREE },
    arrange: (api) => (api.state.catalog.intercept = calls('media.create', undefined, undefined, undefined, 'lost')),
    stdout: [/a\.png: added as a/, /1 of 3 picture\(s\)/],
    stderr: [...MAY_BE_SAVED, /1 more file\(s\) not tried/],
    json: { pictures: { added: [{ path: 'a' }], failed: [{ outcome: 'unknown' }], notTried: ['c.png'] }, ...UNKNOWN },
    saved: { a: 1, b: 1 },
  },
  {
    name: 'mv: no answer',
    args: ['mv', 'a', 'b'],
    arrange: (api) => {
      seed(api, 'a', ONE);
      api.state.catalog.intercept = calls('media.move', 'lost');
    },
    stderr: MAY_BE_SAVED,
    json: UNKNOWN,
    saved: { b: 1 },
  },
  {
    name: 'tag: no answer',
    args: ['tag', 'a', 'road'],
    arrange: (api) => {
      seed(api, 'a', ONE);
      api.state.catalog.intercept = calls('media.edit', 'lost');
    },
    stderr: MAY_BE_SAVED,
    json: UNKNOWN,
  },
  {
    name: 'fetch: an error ends the work at the second of three files',
    args: ['fetch'],
    pointers: { 'content/a.mp3': SOUND, 'content/b.mp3': OTHER_SOUND, 'content/c.mp3': Buffer.alloc(300, 11) },
    arrange: (api) => {
      const forbidden = { status: 403, body: { error: { code: 'ROLE_FORBIDS', message: 'Said ROLE_FORBIDS.' } } };
      api.state.intercept = (request) => (request.includes(sha256Of(OTHER_SOUND)) ? forbidden : undefined);
    },
    stdout: [/^a\.mp3: downloaded$/m],
    stderr: [/b\.mp3: ROLE_FORBIDS/, /1 more file\(s\) not tried/],
    json: { fetched: [{ path: 'a.mp3', downloaded: true }], notTried: ['c.mp3'], error: { code: 'ROLE_FORBIDS' } },
  },
  ...[
    ['ls', [], 'media.list'],
    ['show', ['a'], 'media.get'],
    ['request', ['rq_20260105T100000Z_2c3d4e5f6a7b'], 'media.request'],
  ].map(([command, more, procedure]) => ({
    name: `${command}: a refusal of a command that changes nothing`,
    args: [command, ...more],
    arrange: (api) => (api.state.catalog.intercept = calls(procedure, NOT_BOUND)),
    stderr: [/SITE_NOT_ADOPTED/],
    never: NOT_UNKNOWN,
    json: { error: { code: 'SITE_NOT_ADOPTED' } },
  })),
  {
    name: 'status: a refusal of a command that changes nothing',
    args: ['status'],
    pointers: { 'content/a.mp3': SOUND },
    arrange: (api) => {
      const body = { error: { code: 'ROLE_FORBIDS', message: 'Said ROLE_FORBIDS.' } };
      api.state.intercept = (request) => (request.endsWith('/batch') ? { status: 403, body } : undefined);
    },
    stderr: [/ROLE_FORBIDS/],
    json: { error: { code: 'ROLE_FORBIDS' } },
  },
];

/** Whether `actual` holds what `expected` says: a RegExp matches, a function checks, `undefined` is absent. */
function assertHolds(actual, expected, at = 'answer') {
  if (expected instanceof RegExp) return assert.match(String(actual), expected, at);
  if (typeof expected === 'function') return assert.ok(expected(actual), `${at}: ${actual}`);
  if (expected === null || typeof expected !== 'object') return assert.deepEqual(actual, expected, at);
  assert.ok(actual !== null && typeof actual === 'object', `${at} is missing`);
  if (Array.isArray(expected)) assert.equal(actual.length, expected.length, `${at}: ${JSON.stringify(actual)}`);
  for (const [key, value] of Object.entries(expected)) assertHolds(actual[key], value, `${at}.${key}`);
}

describe('foliwake asset tells what it did', { timeout: 900_000 }, () => {
  let api;
  let home;
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
  });
  beforeEach(() => api.reset());

  /** The project of a row, with the pointers made by the command itself, and the server failing as the row says. */
  async function arranged({ project = {}, pointers, arrange }) {
    const folder = await home.folder({ 'content/a.png': ONE, ...project, ...pointers });
    const cache = { FOLIWAKE_CACHE_DIR: path.join(home.root, 'caches', path.basename(folder.cwd)) };
    const made = { ...folder, asset: (args) => folder.asset(args, cache) };
    if (pointers !== undefined) {
      const added = await made.asset(['add', ...Object.keys(pointers)]);
      assert.equal(added.code, 0, added.stderr);
    }
    arrange?.(api);
    return made;
  }

  for (const row of ROWS) {
    test(`${row.name}, for people`, async () => {
      const project = await arranged(row);
      const run = await project.asset(row.args);
      assert.equal(run.code, 1, run.stderr);
      for (const pattern of row.stderr) assert.match(run.stderr, pattern);
      for (const pattern of row.stdout ?? []) assert.match(run.stdout, pattern);
      if (row.never) assert.doesNotMatch(run.stderr, row.never);
      for (const file of row.written ?? []) assert.ok(await project.has(file), file);
      for (const [name, version] of Object.entries(row.saved ?? {})) {
        assert.equal(api.state.catalog.find(name)?.current, version, `the catalog has ${name}`);
      }
      const request = /asset request (rq_\S+)/.exec(run.stderr)?.[1];
      if (request === undefined || row.saved === undefined) return;
      api.state.catalog.intercept = () => undefined;
      assert.match((await project.asset(['request', request])).stdout, /: the change is saved\./);
      const again = await project.asset(row.args);
      assert.equal(again.code, 0, `the same command again is safe: ${again.stderr}`);
    });

    test(`${row.name}, with --json`, async () => {
      const project = await arranged(row);
      const run = await project.asset([...row.args, '--json']);
      assert.equal(run.code, 1, run.stderr);
      assert.ok(run.json, `one JSON answer on stdout: ${run.stdout}`);
      assertHolds(run.json, row.json);
    });
  }

  test('every command has a row', async () => {
    const names = (await readdir(COMMANDS)).filter((name) => name.endsWith('.js'));
    const commands = names.map((name) => name.slice(0, -'.js'.length)).sort();
    assert.deepEqual([...new Set(ROWS.map(({ args }) => args[0]))].sort(), commands);
  });
});

describe('the command line of foliwake asset', { timeout: 180_000 }, () => {
  let api;
  let home;
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
  });
  beforeEach(() => api.reset());

  test('add: a file after --tag is a file', async () => {
    const project = await home.folder({ 'content/a.png': ONE, 'content/b.png': TWO });
    const run = await project.asset(['add', 'content/a.png', '--tag', 'road', 'content/b.png', '--tag', 'x']);
    assert.equal(run.code, 0, run.stderr);
    const found = api.state.catalog.items.map((item) => [item.path, item.tags]);
    assert.deepEqual(found, [
      ['a', ['road', 'x']],
      ['b', ['road', 'x']],
    ]);
  });

  test('tag: a tag after --remove is added', async () => {
    seed(api, 'a', ONE);
    const project = await home.folder({});
    await project.asset(['tag', 'a', 'old', 'older']);
    const run = await project.asset(['tag', 'a', '--remove', 'old', 'new', '--remove', 'older']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(api.state.catalog.find('a').tags, ['new']);
  });

  test('ls: a word after --tag is refused, not taken as a second tag', async () => {
    const project = await home.folder({});
    const run = await project.asset(['ls', '--tag', 'road', 'signs']);
    assert.equal(run.code, 2, run.stdout);
    assert.match(run.stderr, /Unexpected argument: signs/);
    assert.deepEqual(api.state.catalog.requests, []);
  });

  test('no flag of any asset command takes more than one word', async () => {
    const greedy = [];
    for (const name of (await readdir(COMMANDS)).filter((file) => file.endsWith('.js'))) {
      const { default: command } = await import(new URL(name, COMMANDS));
      for (const [flag, { multiple, multipleNonGreedy }] of Object.entries(command.flags)) {
        if (multiple && !multipleNonGreedy) greedy.push(`${path.parse(name).name} --${flag}`);
      }
    }
    assert.deepEqual(greedy, []);
  });
});
