// Models and collections of structured content (`models/<name>.json`, `collections/<name>.json`): refused by the
// engine's own checks, copied from the engine (tools/structured-content-sync.mjs), with its codes, messages and JSON
// paths, plus the engine's rule that a name is a reference kind or a collection, never both.
// The Australia fixture is the models and collections of the engine's Australia demo.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

import { checkCodeRelease } from '@foliwake/site-check';
import { checkCollections, pointerOfPath } from '@foliwake/site-check/collections';
import { isCapturedInput } from '@foliwake/site-check/formats/layout';
import { original, sha256 } from '../tools/indexed-file-sync.mjs';
import {
  ENGINE_DIR,
  REWRITES,
  changedDependencies,
  changedModules,
  collectModules,
  copiedFiles,
  importsOf,
  readRecord,
  specifiersOf,
} from '../tools/structured-content-sync.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUSTRALIA = path.join(ROOT, 'test/fixtures/site-check/australia');

/** The files of a folder under `root`, as release paths → bytes. */
function folderFiles(root, folder) {
  const names = readdirSync(path.join(root, folder));
  return names.map((name) => [`${folder}/${name}`, readFileSync(path.join(root, folder, name))]);
}

const australia = () => new Map([...folderFiles(AUSTRALIA, 'models'), ...folderFiles(AUSTRALIA, 'collections')]);

/** Captured files: path → JSON value (written as JSON, two spaces) or text. */
function filesOf(entries) {
  const text = (value) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  return new Map(Object.entries(entries).map(([file, value]) => [file, Buffer.from(text(value))]));
}

const THING = {
  schema: 'foliwake-model/1',
  key: 'id',
  fields: [
    { name: 'id', type: 'string', public: true },
    { name: 'note', type: 'string' },
  ],
  display: { label: 'id' },
};

const THINGS = {
  schema: 'foliwake-collection/1',
  model: 'thing',
  from: { source: 'content', path: 'data/things.json' },
  rows: { acknowledge: 'every row of things is public' },
};

/** A site with the model `thing` and the collection `things`, with `changes` on top. */
const site = (changes = {}) => filesOf({ 'models/thing.json': THING, 'collections/things.json': THINGS, ...changes });

/** The diagnostics as `file line:column CODE field: message`. */
function shown(result) {
  const line = (d) => `${d.file} ${d.line}:${d.column} ${d.code} ${d.field ?? '-'}: ${d.message}`;
  return result.diagnostics.map(line);
}

describe('the copy of the engine', () => {
  test('the copied modules are the ones of the recorded engine commit, never edited by hand', () => {
    const record = readRecord();
    assert.match(record.commit, /^[0-9a-f]{40}$/);
    assert.equal(record.source, `https://github.com/foliwake/foliwake/tree/${record.commit}`);
    assert.equal(record.license, 'Apache-2.0');
    assert.deepEqual(record.changes, REWRITES);
    assert.deepEqual(copiedFiles(), Object.keys(record.modules).sort());
    for (const file of copiedFiles()) {
      const text = readFileSync(path.join(ENGINE_DIR, file), 'utf8');
      assert.equal(sha256(original(file, text, REWRITES)), record.modules[file], file);
    }
  });

  test('site-check depends on the versions of the packages the engine uses', () => {
    const { dependencies } = JSON.parse(readFileSync(path.join(ROOT, 'packages/site-check/package.json'), 'utf8'));
    const record = readRecord();
    assert.deepEqual(changedDependencies(record, dependencies), []);
    assert.deepEqual(changedDependencies(record, { ...dependencies, re2js: '0.0.1' }), ['re2js']);
  });

  test('the check before a release names the modules the engine has changed, added or removed', () => {
    const engineText = (file) => original(file, readFileSync(path.join(ENGINE_DIR, file), 'utf8'), REWRITES);
    const texts = copiedFiles().map((file) => [file, engineText(file)]);
    assert.deepEqual(changedModules({ texts }), []);
    const [first, second] = texts;
    assert.deepEqual(changedModules({ texts: [[first[0], `${first[1]}// changed`], ...texts.slice(1)] }), [first[0]]);
    assert.deepEqual(changedModules({ texts: [...texts, ['tabular-core/new.ts', '']] }), ['tabular-core/new.ts']);
    assert.deepEqual(changedModules({ texts: texts.filter((entry) => entry !== second) }), [second[0]]);
  });
});

describe('the modules a sync copies', () => {
  test('every static import and re-export, whatever its quotes, type-only and side-effect ones too', () => {
    const text = [
      'import { a } from "./a.js";',
      "import type { B } from './b.js';",
      "import './c.js';",
      "export * from './d.js';",
      'export { e } from "./e.js";',
      "export type { F } from './f.js';",
      "import g = require('./g.js');",
      "import {\n  h,\n} from\n  './h.js';",
      "export const local = 1;",
    ].join('\n');
    const expected = ['./a.js', './b.js', './c.js', './d.js', './e.js', './f.js', './g.js', './h.js'];
    assert.deepEqual(specifiersOf('x/m.ts', text), expected);
    assert.deepEqual(importsOf('x/m.ts', "import { n } from '../n.js';"), ['n.ts']);
  });

  test('a module loaded at run time or named in a type is refused', () => {
    for (const text of [
      "const m = await import('./a.js');",
      'const m = import("./a.js");',
      "const m = require('./a.js');",
      "type T = import('./a.js').T;",
    ]) {
      assert.throws(() => specifiersOf('x/m.ts', text), /x\/m\.ts loads a module dynamically/, text);
    }
  });

  test('a package that is not a dependency, and a relative import without ".js", are refused', () => {
    assert.throws(() => importsOf('x/m.ts', 'import "node:fs";'), /imports node:fs: not a dependency/);
    assert.throws(() => importsOf('x/m.ts', "export * from '@foliwake/other';"), /not a dependency/);
    assert.doesNotThrow(() => importsOf('x/m.ts', "import { RE2JS } from 're2js';"));
    assert.throws(() => importsOf('x/m.ts', "import './a';"), /a relative import ends in "\.js"/);
  });

  test('the modules reached from the entries, through every form, outside the copied folders refused', () => {
    const engine = {
      'packages/tabular-core/src/entry.ts': 'import "./a.js";\nexport * from "./structured/b.js";',
      'packages/tabular-core/src/a.ts': "import type { C } from './c.js';",
      'packages/tabular-core/src/structured/b.ts': "export { c } from '../c.js';",
      'packages/tabular-core/src/c.ts': 'export const c = 1;',
    };
    const read = (file) => engine[file];
    const found = collectModules(read, ['tabular-core/entry.ts']).map(([file]) => file);
    const expected = ['a.ts', 'c.ts', 'entry.ts', 'structured/b.ts'].map((file) => `tabular-core/${file}`);
    assert.deepEqual(found, expected);
    const outside = { 'packages/tabular-core/src/entry.ts': "import '../../other/x.js';" };
    assert.throws(() => collectModules((file) => outside[file], ['tabular-core/entry.ts']), /outside the copied/);
  });
});

describe('models and collections', () => {
  test('are captured from models/ and collections/', () => {
    assert.ok(isCapturedInput('models/event.json'));
    assert.ok(isCapturedInput('collections/events.json'));
  });

  test("the Australia demo's models and collections pass, checked together", () => {
    const { site: checked, diagnostics } = checkCollections(australia());
    assert.deepEqual(diagnostics, []);
    assert.deepEqual([...checked.models.keys()].sort(), ['border', 'event', 'term']);
    assert.deepEqual([...checked.collections.keys()].sort(), ['australia', 'borders', 'events']);
    assert.equal(checked.collections.get('borders').model, 'border');
  });

  test('a code release reports them and gives the checked site', async () => {
    const release = new Map([
      ...australia(),
      ['scripts/components.js', Buffer.from('export const load = () => null;\n')],
      ['styles/styles.css', Buffer.from('body { margin: 0; }\n')],
      ['components/note/note.json', Buffer.from(JSON.stringify({ fields: [{ name: 'text', type: 'text' }] }))],
    ]);
    const result = await checkCodeRelease(release);
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.captured.includes('models/border.json'));
    assert.deepEqual([...result.collections.collections.keys()].sort(), ['australia', 'borders', 'events']);
  });

  test('a field of a model may take videos, as in the engine', () => {
    const withClip = (kind) => ({ ...THING, fields: [...THING.fields, { name: 'clip', type: 'file', kinds: [kind] }] });
    assert.deepEqual(shown(checkCollections(site({ 'models/thing.json': withClip('video') }))), []);
    assert.equal(checkCollections(site({ 'models/thing.json': withClip('film') })).diagnostics.length, 1);
  });

  test('a file with a byte order mark is refused, as the engine reads it', () => {
    const files = australia();
    files.set('models/event.json', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), files.get('models/event.json')]));
    const result = checkCollections(files);
    assert.deepEqual(shown(result), ['models/event.json 1:1 COLLECTION_CONFIG_INVALID -: $: is not JSON']);
    assert.equal(result.site, null);
  });

  test('no files: nothing to check', () => {
    assert.deepEqual(checkCollections(new Map()), { site: null, diagnostics: [] });
  });
});

describe('refusals of one file, with the engine code, message and JSON path', () => {
  const refused = (changes) => shown(checkCollections(site(changes)));

  test('a model', () => {
    const pattern = { ...THING, fields: [{ name: 'id', type: 'string', public: true, pattern: '(' }] };
    assert.deepEqual(refused({ 'models/thing.json': pattern }), [
      'models/thing.json 9:7 COLLECTION_CONFIG_INVALID /fields/0/pattern: $.fields[0].pattern: is not an RE2 pattern ' +
        '(error parsing regexp: missing closing ): `(`)',
    ]);
    assert.deepEqual(refused({ 'models/thing.json': { ...THING, extra: 1 } }), [
      'models/thing.json 18:3 COLLECTION_CONFIG_INVALID /extra: $.extra: is not a known member',
    ]);
  });

  test('a collection', () => {
    const from = { ...THINGS, from: { ...THINGS.from, extra: 1 } };
    assert.deepEqual(refused({ 'collections/things.json': from }), [
      'collections/things.json 7:5 COLLECTION_CONFIG_INVALID /from/extra: $.from.extra: is not a known member',
    ]);
    const rows = { ...THINGS, rows: { acknowledge: 'all public' } };
    assert.deepEqual(refused({ 'collections/things.json': rows }), [
      'collections/things.json 9:5 COLLECTION_CONFIG_INVALID /rows/acknowledge: $.rows.acknowledge: ' +
        'must be "every row of things is public"',
    ]);
  });

  test('a file that is not JSON, and a file name that is not a name', () => {
    assert.deepEqual(refused({ 'models/thing.json': '{ "schema": ' }), [
      'models/thing.json 1:1 COLLECTION_CONFIG_INVALID -: $: is not JSON',
    ]);
    const shownOf = shown(checkCollections(filesOf({ 'models/Thing.json': THING })));
    assert.deepEqual(shownOf, [
      'models/Thing.json 1:1 COLLECTION_CONFIG_INVALID -: $: the model name must be 1 to 32 of a-z, 0-9, "-", ' +
        'starting with a letter',
    ]);
  });

  test('every file reports its first problem; the files are not checked together then', () => {
    const result = checkCollections(site({ 'models/thing.json': { ...THING, extra: 1 }, 'collections/other.json': 1 }));
    assert.deepEqual(
      result.diagnostics.map((d) => d.file),
      ['collections/other.json', 'models/thing.json'],
    );
    assert.equal(result.site, null);
  });
});

describe('refusals of the files together', () => {
  test('a collection of a model that does not exist', () => {
    const result = checkCollections(site({ 'collections/things.json': { ...THINGS, model: 'other' } }));
    assert.deepEqual(shown(result), [
      'collections/things.json 3:3 COLLECTION_CONFIG_INVALID /model: $.model: there is no models/other.json',
    ]);
    assert.equal(result.site, null);
  });

  test('an output of a field that is not public', () => {
    const outputs = [{ format: 'json', target: '/things.json', fields: ['note'] }];
    const result = checkCollections(site({ 'collections/things.json': { ...THINGS, outputs } }));
    assert.equal(result.diagnostics.length, 1);
    const [diagnostic] = result.diagnostics;
    assert.equal(diagnostic.code, 'COLLECTION_NOT_PUBLIC');
    assert.equal(diagnostic.file, 'collections/things.json');
    assert.equal(diagnostic.field, '/outputs/0/fields/0');
    assert.match(diagnostic.message, /^\$\.outputs\[0\]\.fields\[0\]: "note" is exported/);
  });

  test('a ref to a collection whose model has no display', () => {
    const fields = [...THING.fields, { name: 'parent', type: 'ref', collection: 'things', public: true }];
    const { display: _none, ...noDisplay } = { ...THING, fields };
    const result = checkCollections(site({ 'models/thing.json': noDisplay }));
    assert.deepEqual(shown(result), [
      'models/thing.json 17:7 COLLECTION_CONFIG_INVALID /fields/2/collection: $.fields[2].collection: ' +
        'the model of "things" has no display',
    ]);
  });
});

describe('one name is a reference kind or a collection, never both', () => {
  const kind = { schema: 'foliwake-references/1', render: 'term', sets: { '*': {} } };

  test('the Australia demo with its old reference table is refused', () => {
    const files = new Map([...australia(), ['references/australia.json', Buffer.from(JSON.stringify(kind))]]);
    const { site: checked, diagnostics } = checkCollections(files);
    assert.equal(checked, null);
    assert.deepEqual(
      diagnostics.map(({ code, file, message, fix }) => ({ code, file, message, fix })),
      [
        {
          code: 'COLLECTION_CONFIG_INVALID',
          file: 'collections/australia.json',
          message: '"australia" is both a reference kind and a collection; rename one',
          fix: 'Rename collections/australia.json or references/australia.json.',
        },
      ],
    );
  });

  test('a code release with the clash has no checked collections', async () => {
    const release = new Map([
      ...australia(),
      ['references/australia.json', Buffer.from(JSON.stringify(kind))],
      ['scripts/components.js', Buffer.from('export const load = () => null;\n')],
      ['styles/styles.css', Buffer.from('body { margin: 0; }\n')],
    ]);
    const result = await checkCodeRelease(release);
    const clash = result.diagnostics.filter((d) => d.code === 'COLLECTION_CONFIG_INVALID');
    assert.deepEqual(clash.map((d) => d.file), ['collections/australia.json']);
    assert.equal(result.collections, null);
  });

  test('also when the collection is refused for itself; other names and models are no clash', () => {
    const broken = { ...THINGS, rows: 3 };
    const files = site({ 'collections/things.json': broken, 'references/things.json': kind });
    assert.deepEqual(
      checkCollections(files).diagnostics.map((d) => d.field),
      ['/rows', null],
    );
    const other = site({ 'references/thing.json': kind, 'references/other.json': kind });
    assert.deepEqual(checkCollections(other).diagnostics, []);
  });
});

test('a JSON path of the engine as a JSON pointer', () => {
  assert.equal(pointerOfPath('$'), '');
  assert.equal(pointerOfPath('$.fields[2].pattern'), '/fields/2/pattern');
  assert.equal(pointerOfPath('$.outputs[0].fields[1]'), '/outputs/0/fields/1');
  assert.equal(pointerOfPath('$.a/b'), '/a~1b');
  assert.equal(pointerOfPath('$.a~b'), '/a~0b');
});

describe('a JSON path read against the file', () => {
  const json = { 'a.b': 1, 'x[0]': { y: 2 }, '': 3, a: { b: [{ 'c.d': 4 }] }, list: [5, 6] };
  const text = JSON.stringify(json);

  test('a member name with ".", "[" or nothing in it is one segment', () => {
    assert.equal(pointerOfPath('$.a.b', text), '/a.b');
    assert.equal(pointerOfPath('$.x[0].y', text), '/x[0]/y');
    assert.equal(pointerOfPath('$.', text), '/');
    assert.equal(pointerOfPath('$.a.b[0].c.d', JSON.stringify({ a: json.a })), '/a/b/0/c.d');
    assert.equal(pointerOfPath('$.list[1]', text), '/list/1');
  });

  test('a missing last member (a required one), and text that is not JSON, read the path as it is', () => {
    assert.equal(pointerOfPath('$.a.missing', text), '/a/missing');
    assert.equal(pointerOfPath('$.fields[2].name', '{ "fields": '), '/fields/2/name');
  });

  test('the diagnostic of an unknown member with such a name points at its key', () => {
    const lines = (model) => shown(checkCollections(filesOf({ 'models/thing.json': model })));
    assert.deepEqual(lines({ ...THING, 'a.b': 1 }), [
      'models/thing.json 18:3 COLLECTION_CONFIG_INVALID /a.b: $.a.b: is not a known member',
    ]);
    assert.deepEqual(lines({ ...THING, 'f[0]': 1 }), [
      'models/thing.json 18:3 COLLECTION_CONFIG_INVALID /f[0]: $.f[0]: is not a known member',
    ]);
    assert.deepEqual(lines({ ...THING, '': 1 }), [
      'models/thing.json 18:3 COLLECTION_CONFIG_INVALID /: $.: is not a known member',
    ]);
  });
});

describe('collections for apps', () => {
  const RECIPE = {
    schema: 'foliwake-model/1',
    key: 'id',
    fields: [
      { name: 'id', type: 'string', public: true },
      { name: 'title', type: 'string', required: true, public: true, localized: true },
      { name: 'minutes', type: 'int', public: true },
      { name: 'note', type: 'string' },
    ],
  };
  const sections = { title: { en: { heading: 'Title', depth: 1 }, de: { heading: 'Titel', depth: 1 } } };
  const documents = { primaryLanguage: 'en', languages: ['en', 'de'], metadata: { minutes: 'minutes' }, sections };
  const lookup = {
    format: 'lookup',
    target: '/data/recipes',
    fields: ['title', 'minutes'],
    languages: ['en', 'de'],
    defaultLanguage: 'en',
  };
  const recipes = (output = {}) => ({
    schema: 'foliwake-collection/1',
    model: 'recipe',
    from: { path: 'recipes', documents },
    rows: { acknowledge: 'every row of recipes is public' },
    outputs: [{ ...lookup, ...output }],
  });
  const check = (output) =>
    checkCollections(filesOf({ 'models/recipe.json': RECIPE, 'collections/recipes.json': recipes(output) }));

  test('records from documents and a lookup are accepted', () => {
    const result = check();
    assert.deepEqual(shown(result), []);
    assert.notEqual(result.site, null);
  });

  test('a lookup with a private field is refused at that field', () => {
    const result = check({ fields: ['title', 'note'] });
    assert.equal(result.site, null);
    assert.equal(result.diagnostics.length, 1, JSON.stringify(shown(result)));
    assert.equal(result.diagnostics[0].file, 'collections/recipes.json');
    assert.match(result.diagnostics[0].message, /note/);
  });
});
