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
import { png } from './helpers/pictures.js';

const picture = (seed) => Buffer.concat([Buffer.from('\x89PNG', 'latin1'), Buffer.alloc(500, seed)]);
const [ONE, TWO, THREE] = [1, 2, 3].map(picture);
const [SOUND, OTHER_SOUND] = [Buffer.alloc(300, 8), Buffer.alloc(300, 9)];
const REQUEST = /^rq_\d{8}T\d{6}Z_[0-9a-hjkmnp-tv-z]{12}$/;
const COMMANDS = new URL('../packages/cli/dist/commands/asset/', import.meta.url);

const refusal = (code, category, retryable = false) => ({ code, category, retryable, message: `Said ${code}.` });
const LOCKED = refusal('STATE_LOCKED', 'busy', true);
const NOT_BOUND = refusal('SITE_NOT_ADOPTED', 'conflict');
const MOVED = refusal('STORAGE_MOVED', 'unavailable', true);
const NO_ANSWER = refusal('MEDIA_ANSWER_UNAVAILABLE', 'unavailable', true);
const TOO_LONG = refusal('INVALID_INPUT', 'invalid');

let lists = 0;
/** The list of an export of one picture, `pictures/a.png`; another export each time. */
const exportList = () =>
  JSON.stringify({
    schema: 'foliwake-media-export/1',
    server: 'https://foliwake.example',
    site: 'other',
    takenAt: `2026-01-05T10:00:0${(lists += 1)}.000Z`,
    items: [
      {
        ...{ name: 'a', id: 'as_1', title: 'a', alt: null, tags: [], formerNames: [] },
        ...{ version: 1, sha256: sha256Of(ONE), bytes: ONE.length, ext: 'png', file: 'a.png' },
      },
    ],
  });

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

/** A picture where `command` (trash or restore) has something to do. */
function seedBefore(api, command) {
  seed(api, 'a', ONE);
  if (command === 'restore') api.state.catalog.find('a').state = 'trashed';
}

const files = (...names) => names.map((name) => `content/${name}`);
const refusePut = (bytes, status, code) => (request) =>
  request.startsWith('PUT ') && request.includes(sha256Of(bytes))
    ? { status, body: { error: { code, message: `Said ${code}.` } } }
    : undefined;

const UNKNOWN = { error: { outcome: 'unknown', request: REQUEST } };
const MAY_BE_SAVED = [
  /may have been saved all the same \(request rq_[\s\S]*first:\n`foliwake asset request rq_\S+ --site docs/,
  /Run the command again only when it is not saved/,
];
const SAVED = { error: { outcome: 'saved', request: REQUEST } };
const IS_SAVED = [/The change is saved \(request rq_\S+\)/, /Do not run the command again/];
const NOT_UNKNOWN = /may have been saved|change is saved/;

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
  ...[
    ['the answer cannot be read each time', [NO_ANSWER], 'MEDIA_ANSWER_UNAVAILABLE'],
    ['then no try is answered', [NO_ANSWER, 'lost'], 'SERVER_UNREACHABLE'],
    ['then the role is taken away', [NO_ANSWER, refusal('ROLE_FORBIDS', 'forbidden')], 'ROLE_FORBIDS'],
  ].flatMap(([how, plans, code]) => [
    {
      name: `add: the item is saved, ${how}`,
      args: ['add', 'content/a.png'],
      arrange: (api) => (api.state.catalog.intercept = calls('media.create', undefined, ...plans)),
      stderr: IS_SAVED,
      never: /may have been saved/,
      json: { added: [], failed: [{ outcome: 'saved', code, sent: ONE.length }], ...SAVED },
      saved: { a: 1 },
    },
    {
      name: `add --update: the version is saved, ${how}; its texts are not tried`,
      args: ['add', 'content/a.png', '--update', '--alt', 'New', '--tag', 'x'],
      arrange: (api) => {
        seed(api, 'a', TWO);
        api.state.catalog.intercept = calls('media.addVersion', undefined, ...plans);
      },
      stderr: [...IS_SAVED, /Not set, or not known to be: alt, tags\./],
      never: /may have been saved/,
      json: { failed: [{ outcome: 'saved', notSet: ['alt', 'tags'] }], ...SAVED },
      saved: { a: 2 },
    },
    {
      name: `mv: saved, ${how}`,
      args: ['mv', 'a', 'b'],
      arrange: (api) => {
        seed(api, 'a', ONE);
        api.state.catalog.intercept = calls('media.move', ...plans);
      },
      stderr: IS_SAVED,
      never: /may have been saved/,
      json: SAVED,
      saved: { b: 1 },
    },
    ...['trash', 'restore'].map((command) => ({
      name: `${command}: saved, ${how}`,
      args: [command, 'a'],
      arrange: (api) => {
        seedBefore(api, command);
        api.state.catalog.intercept = calls(`media.${command}`, ...plans);
      },
      stderr: IS_SAVED,
      never: /may have been saved/,
      json: SAVED,
      saved: { a: 1 },
    })),
    {
      name: `tag: saved, ${how}`,
      args: ['tag', 'a', 'road'],
      arrange: (api) => {
        seed(api, 'a', ONE);
        api.state.catalog.intercept = calls('media.edit', ...plans);
      },
      stderr: IS_SAVED,
      never: /may have been saved/,
      json: SAVED,
      saved: { a: 1 },
    },
  ]),
  ...[
    ['the connection breaks', 'destroy', 'cannot be reached'],
    ['the server fails', { status: 500, body: { error: { code: 'INTERNAL', message: 'Said INTERNAL.' } } }, 'INTERNAL'],
  ].flatMap(([how, answer, said]) =>
    [
      ['a.png', ONE],
      ['s.mp3', SOUND],
    ].map(([name, bytes]) => ({
      name: `add ${name}: its bytes arrive, then ${how}`,
      args: ['add', `content/${name}`],
      project: { 'content/s.mp3': SOUND },
      arrange: (api) => (api.state.intercept = (request) => (request.startsWith('PUT ') ? answer : undefined)),
      stderr: [new RegExp(said), new RegExp(`${name}: \\d+ bytes sent`)],
      never: NOT_UNKNOWN,
      json: { added: [], failed: [{ sent: (sent) => sent >= bytes.length && sent % bytes.length === 0 }] },
    })),
  ),
  {
    name: 'add: a server whose settings of the storage stay old',
    args: ['add', 'content/a.png'],
    arrange: (api) => (api.state.catalog.intercept = calls('media.create', MOVED)),
    stderr: [/STORAGE_MOVED/],
    never: NOT_UNKNOWN,
    json: { added: [], error: { code: 'STORAGE_MOVED', outcome: undefined } },
  },
  {
    name: 'add: a picture that is there, where the server names no item',
    args: ['add', 'content/a.png'],
    arrange: (api) => (api.state.catalog.intercept = calls('media.create', refusal('MEDIA_DUPLICATE', 'conflict'))),
    stderr: [/Use the item that has it, or add --allow-duplicate/],
    json: { failed: [{ code: 'MEDIA_DUPLICATE' }] },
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
    stderr: [/INVALID_INPUT/, /This much is saved: .*a is updated, now at version 2/, /Not set.*: alt\./],
    never: NOT_UNKNOWN,
    json: {
      added: [],
      failed: [{ code: 'INVALID_INPUT', changed: { path: 'a', version: 2 }, notSet: ['alt'] }],
      error: undefined,
    },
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
    stdout: [/1 of 2 file\(s\) stored; 600 bytes uploaded/],
    stderr: [/b\.mp3: not stored \(ROLE_FORBIDS\)/, /1 more file\(s\) not tried/, /Error: ROLE_FORBIDS/],
    json: {
      outcomes: [
        { blob: { path: 'a.mp3' }, state: 'uploaded' },
        { blob: { path: 'b.mp3' }, state: 'failed', code: 'ROLE_FORBIDS' },
      ],
      sent: SOUND.length + OTHER_SOUND.length,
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
  ...['trash', 'restore'].map((command) => ({
    name: `${command}: no answer`,
    args: [command, 'a'],
    arrange: (api) => {
      seedBefore(api, command);
      api.state.catalog.intercept = calls(`media.${command}`, 'lost');
    },
    stderr: MAY_BE_SAVED,
    json: UNKNOWN,
    saved: { a: 1 },
  })),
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
    name: 'import: no answer to the new item, nor to the question about it',
    args: ['import', 'pictures', '--yes'],
    get project() {
      return { 'pictures/_media.json': exportList(), 'pictures/a.png': ONE };
    },
    arrange: (api) => {
      const plan = calls('media.create', undefined, 'lost');
      api.state.catalog.intercept = (name) => (name === 'media.request' ? 'lost' : plan(name));
    },
    stdout: [/^0 file\(s\) confirmed imported\.$/m],
    stderr: [
      /a: the last change may be saved, and no answer said what it left \(request rq_/,
      /Import not confirmed complete: a\./,
    ],
    never: /Run the command again only when|Not imported/,
    json: { items: [{ name: 'a', outcome: 'failed', sent: ONE.length, error: { outcome: 'unknown' } }], ...UNKNOWN },
    saved: { a: 1 },
  },
  {
    name: 'export: an error ends the work at the second of two pictures',
    args: ['export', 'pictures'],
    arrange: (api) => {
      seed(api, 'a', ONE);
      seed(api, 'b', TWO);
      const second = `/items/${api.state.catalog.find('b').id}/`;
      const forbidden = { status: 403, body: { error: { code: 'ROLE_FORBIDS', message: 'Said ROLE_FORBIDS.' } } };
      api.state.intercept = (request) => (request.includes(second) ? forbidden : undefined);
    },
    stderr: [/2 files to fetch/, /ROLE_FORBIDS/],
    written: ['pictures.unfinished/a.png'],
    json: { finished: false, fetched: 1, missing: [], error: { code: 'ROLE_FORBIDS' } },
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
    name: 'drafts: a refusal of a command that changes nothing',
    args: ['drafts'],
    project: { '.foliwake/drafts/a.png': png(1) },
    arrange: (api) => (api.state.catalog.intercept = calls('media.resolve', NOT_BOUND)),
    stdout: [/a\.png: not verified$/m],
    stderr: [/SITE_NOT_ADOPTED/],
    never: NOT_UNKNOWN,
    json: { drafts: [{ name: 'a', state: 'not-verified' }], error: { code: 'SITE_NOT_ADOPTED' } },
  },
  // How `send --list` ends, whose list has the address of the server: cli-asset-send.test.js.
  {
    name: 'send: an error ends the making of a list',
    args: ['send', '--save', 'batch.json'],
    project: { '.foliwake/drafts/a.png': png(1), '.foliwake/drafts/b.png': '' },
    arrange: (api) => {
      seed(api, 'a', ONE);
      api.state.catalog.intercept = calls('media.get', NOT_BOUND);
    },
    stderr: [/Not in the list: \S+b\.png: invalid: it is empty/, /SITE_NOT_ADOPTED/],
    never: NOT_UNKNOWN,
    json: { list: null, items: [], passedOver: [{ name: 'b' }], error: { code: 'SITE_NOT_ADOPTED' } },
  },
  {
    name: 'send: a list with a picture that the server would refuse',
    args: ['send', '--save', 'batch.json'],
    project: { '.foliwake/drafts/a.png': png(1), '.foliwake/drafts/b.png': png(2) },
    arrange: (api) => {
      const problem = { code: 'MEDIA_PLAYED', message: 'No.' };
      api.state.catalog.refuses = (name) => (name === 'b' ? problem : undefined);
    },
    stdout: [/^ {2}b: refused\n {4}MEDIA_PLAYED: No\.$/m, /^Remove these too, or nothing can be sent: b\.$/m],
    stderr: [/^Site docs on /],
    written: ['batch.json'],
    json: {
      list: 'batch.json',
      items: [
        { name: 'a', state: 'new' },
        { name: 'b', state: 'refused' },
      ],
      error: undefined,
    },
  },
  {
    name: 'usage: a refusal of a command that changes nothing',
    args: ['usage', 'a'],
    arrange: (api) => (api.state.catalog.intercept = calls('media.get', NOT_BOUND)),
    stdout: [
      /^No page .* was found, but not everything was looked at\.$/m,
      /pages of the site are not known: SITE_NOT/,
    ],
    stderr: [/SITE_NOT_ADOPTED/],
    never: NOT_UNKNOWN,
    json: { item: null, complete: false, site: { state: 'untold', code: 'SITE_NOT_ADOPTED' } },
  },
  {
    name: 'unused: a refusal is no empty list',
    args: ['unused'],
    arrange: (api) => (api.state.catalog.intercept = calls('media.unused', NOT_BOUND)),
    stderr: [/SITE_NOT_ADOPTED/],
    never: NOT_UNKNOWN,
    json: { candidates: undefined, error: { code: 'SITE_NOT_ADOPTED' } },
  },
  {
    name: 'check: nothing here can read the working files',
    args: ['check'],
    stdout: [/^Working files were not looked at: only the Foliwake engine reads them/m, /\nNothing was checked\.\n$/],
    stderr: [/^Site docs on /m],
    never: NOT_UNKNOWN,
    json: { state: 'unread', reason: 'no-engine', complete: false, problems: undefined },
  },
  {
    name: 'review: a refusal of a command that changes nothing',
    args: ['review', '--no-open'],
    project: { '.foliwake/drafts/a.png': ONE },
    arrange: (api) => (api.state.catalog.intercept = calls('media.resolve', NOT_BOUND)),
    stderr: [/SITE_NOT_ADOPTED/],
    never: /127\.0\.0\.1:\d+\/start/,
    json: { list: null, error: { code: 'SITE_NOT_ADOPTED' } },
  },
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
    });

    test(`${row.name}, with --json`, async () => {
      const project = await arranged(row);
      const run = await project.asset([...row.args, '--json']);
      assert.equal(run.code, 1, run.stderr);
      assert.ok(run.json, `one JSON answer on stdout: ${run.stdout}`);
      assertHolds(run.json, row.json);
    });
  }

  describe('what a server answers and a command gets over', () => {
    const texts = ['--update', '--alt', 'New'];
    const others = (item) => Object.assign(item, { rev: item.rev + 1, title: 'By another' });

    test('storage that moved: changes and reads are asked again, and the bytes go to the new storage', async () => {
      const project = await arranged({});
      let isOld = true;
      api.state.catalog.intercept = (name) => {
        if (name !== 'media.create' || api.state.stored.size === 0 || !isOld) return undefined;
        isOld = false;
        api.state.stored.clear();
        return MOVED;
      };
      const run = await project.asset(['add', 'content/a.png', '--json']);
      assert.equal(run.code, 0, run.stderr);
      assert.equal(run.json.added[0].sent, 2 * ONE.length);
      for (const [procedure, args] of [
        ['media.get', ['show', 'a']],
        ['media.list', ['ls']],
        ['media.request', ['request', 'rq_20260105T100000Z_2c3d4e5f6a7b']],
      ]) {
        api.state.catalog.intercept = calls(procedure, MOVED, undefined);
        const read = await project.asset(args);
        assert.equal(read.code, 0, `${args}: ${read.stderr}`);
      }
    });

    test('a first answer that is older than the item: the texts are set on the item as it is', async () => {
      const project = await arranged({ arrange: () => seed(api, 'a', TWO) });
      const versions = calls('media.addVersion', undefined, 'lost', undefined);
      let isFirst = true;
      api.state.catalog.intercept = (name) => {
        if (name === 'media.edit' && isFirst) {
          isFirst = false;
          others(api.state.catalog.find('a'));
        }
        return versions(name);
      };
      const run = await project.asset(['add', 'content/a.png', ...texts, '--json']);
      assert.equal(run.code, 0, run.stderr);
      const { alt, title, current } = api.state.catalog.find('a');
      assert.deepEqual([alt, title, current, run.json.added[0].version], ['New', 'By another', 2, 2]);
    });

    test('an item that shows another picture by then does not get the texts of this one', async () => {
      const project = await arranged({ arrange: () => seed(api, 'a', TWO) });
      api.state.catalog.intercept = (name) => {
        const item = api.state.catalog.find('a');
        if (name === 'media.edit' && item.current === 2) {
          item.versions.push({ ...item.versions[0], n: 3 });
          others(Object.assign(item, { current: 3 }));
        }
        return undefined;
      };
      const run = await project.asset(['add', 'content/a.png', ...texts, '--json']);
      assert.equal(run.code, 1);
      assert.match(run.stderr, /a shows another picture now; its texts are not set/);
      assertHolds(run.json, { added: [], failed: [{ changed: { version: 2 }, notSet: ['alt'] }] });
      assert.equal(api.state.catalog.find('a').alt, null);
    });

    test('dimensions that are not known are left out; tags that are there twice stay', async () => {
      const project = await arranged({ arrange: () => seed(api, 'a', ONE) });
      const item = api.state.catalog.find('a');
      Object.assign(item, { tags: ['x', 'x'] });
      Object.assign(item.versions[0], { width: null, height: null });
      const shown = await project.asset(['show', 'a']);
      assert.match(shown.stdout, /v1 \(current\): png, 504 B; /);
      assert.equal((await project.asset(['tag', 'a', 'y', 'x'])).code, 0);
      assert.deepEqual(api.state.catalog.find('a').tags, ['x', 'x', 'y']);
    });

    test('ls: a cursor that is not taken any more starts the list again, once', async () => {
      const project = await arranged({
        arrange: () => {
          seed(api, 'a', ONE);
          seed(api, 'b', TWO);
        },
      });
      const invalid = refusal('CURSOR_INVALID', 'invalid');
      api.state.catalog.intercept = calls('media.list', undefined, invalid, undefined);
      const run = await project.asset(['ls', '--json']);
      assert.deepEqual(
        run.json.items.map((item) => item.path),
        ['a', 'b'],
        run.stderr,
      );
      api.state.catalog.intercept = calls('media.list', undefined, invalid, undefined, invalid);
      const never = await project.asset(['ls', '--json']);
      assert.deepEqual([never.code, never.json.error.code], [1, 'CURSOR_INVALID']);
    });
  });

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

  test('add: two files that would be one item are refused before anything is sent', async () => {
    const project = await home.folder({ 'content/a.png': ONE, 'content/A.jpg': TWO, 'content/b.png': THREE });
    const run = await project.asset(['add', 'content/b.png', 'content/a.png', 'content/A.jpg', '--update']);
    assert.equal(run.code, 2);
    assert.match(run.stderr, /content\/a\.png and content\/A\.jpg would both be "a"/);
    assert.deepEqual(api.state.requests, []);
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

  // [the command line, what is said]
  const REFUSED = [
    [['unused', '--type', 'bad'], /Expected --type=bad to be one of/],
    [['unused', '--trash'], /Nonexistent flag: --trash/],
    [['check', '--debug', 'content'], /Unexpected argument: content/],
    [['usage'], /Missing 1 required arg/],
    [['unused', '--content', 'content'], /--content needs the Foliwake engine/],
    [['add', 'nowhere.png'], /nowhere\.png/],
  ];
  for (const [args, said] of REFUSED) {
    test(`${args.join(' ')}: exit 2, and with --json a small answer that says why`, async () => {
      const project = await home.folder({});
      const text = await project.asset(args);
      assert.deepEqual([text.code, text.stdout], [2, ''], text.stderr);
      assert.match(text.stderr, said);
      const { code, json, stdout, stderr } = await project.asset([...args, '--json']);
      assert.equal(code, 2, stderr);
      assert.deepEqual([Object.keys(json), Object.keys(json.error)], [['error'], ['problem', 'code']]);
      assert.equal(json.error.code, 'USAGE');
      assert.match(json.error.problem, said);
      assert.ok(stdout.length < 1000, `${stdout.length} characters`);
      assert.match(stderr, said);
    });
  }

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
