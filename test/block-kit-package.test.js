// @foliwake/block-kit as a package: a block author's module compiles against its declarations alone (the kit's
// types and the blocks contract's, from one import), the kit's types agree with the contract, the standalone
// declaration needs no other package, the public names are those of 0.3.0, dist/ holds the frozen browser files as
// written (no source map comment), and the kit compiled from src/block-kit.ts is one self-contained module, the
// same bytes on every build: dist/block-kit.debug.js as tsc wrote it (readable), dist/block-kit.js its minified
// copy (what code releases ship), both with the same exports and no top-level side effect.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { standaloneDeclaration } from '../tools/block-kit-declaration.mjs';
import { minifyKit } from '../tools/minify-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE = path.join(ROOT, 'packages/block-kit');
const read = (file) => readFileSync(path.join(PACKAGE, file), 'utf8');

const AUTHOR = `
import { defineBlock, html, readFields } from '@foliwake/block-kit';
import type { BlockHost, BlockInit, ContractBlockInit } from '@foliwake/block-kit';
import type { AssessmentHost, SavedAnswer } from '@foliwake/block-kit';
import type { AssessmentEvents } from '@foliwake/block-kit/assessment';
import type { BlockMeta as ContractMeta } from '@foliwake/blocks-contract';
import type { BlockMeta, HostMembers, KnownShell, MountHandle, ViewAdapter, ViewHandle } from '@foliwake/block-kit';

export const note: BlockInit = defineBlock('note', (fields, ctx) => {
  ctx.render(() => html\`<p>\${String(fields.text ?? '')}</p>\`);
});
declare const root: Element;
const values: Record<string, unknown> = readFields(root);
void values;

// The kit's init is a contract init, for the plain host and for an extended one.
const plain: ContractBlockInit = note;
const assessed: ContractBlockInit<AssessmentHost> = note;
void plain;
void assessed;

// The contract's host is a host of the kit.
declare const contractHost: BlockHost;
const kitHost: HostMembers = contractHost;
void kitHost;

// The kit's BlockMeta is the contract's.
declare const meta: ContractMeta;
const kitMeta: BlockMeta = meta;
const back: ContractMeta = kitMeta;
void back;

// The kit's init declares its name and the contract major; the contract's init may declare a major.
const major: 2 = note.contract;
const declared: number | undefined = (note as ContractBlockInit).contract;
void major;
void declared;
const shell: KnownShell = 'web-component';
void shell;
// ctx.mount's types are views; the contract's MountHandle is the blocks module's.
declare const adapter: ViewAdapter<{ n: number }>;
declare const view: ViewHandle<{ n: number }>;
declare const mounted: MountHandle;
void adapter;
void view.update({ n: 1 });
void mounted.ready;

declare const saved: SavedAnswer;
const correct: boolean | null = saved.correct;
void correct;
type Answer = AssessmentEvents['answer'];
const answer: Answer | null = null;
void answer;
`;

function compile(dir, files, options = {}) {
  mkdirSync(dir, { recursive: true });
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    const program = ts.createProgram(Object.keys(files).map((name) => path.join(dir, name)), {
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
      types: [],
      ...options,
    });
    return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a block module compiles against @foliwake/block-kit alone; its types agree with the blocks contract', () => {
  const dir = path.join(ROOT, 'test', `.block-kit-types-${process.pid}`);
  assert.deepEqual(compile(dir, { 'block.ts': AUTHOR }), []);
});

// A typed block (an entry in `FoliwakeBlocks`, as a generated `.foliwake/types/blocks/<name>.d.ts` adds it) with
// an `items` field whose items hold another `items` field. Each `@ts-expect-error` must be needed.
const TYPED_ITEMS = `
import { defineBlock } from '@foliwake/block-kit';

interface Row {
  label: string;
  children?: Row[];
}

// Two item types that hold each other, and are assignable to each other: each still gives its own names.
interface A {
  label: string;
  bs?: B[];
}

interface B {
  label: string;
  as?: A[];
  leaves?: { caption: string }[];
}

declare module '@foliwake/block-kit' {
  interface FoliwakeBlocks {
    // An item assignable to the block's fields (its \`days\` is optional) still has its own nested items.
    trip: {
      fields: {
        title: string;
        days?: { title: string; stops: { address: string }[] }[];
      };
      events: {};
      ui: never;
    };
    mutual: {
      fields: { rows: A[] };
      events: {};
      ui: never;
    };
    tree: {
      fields: { heading?: string; rows: Row[] };
      events: {};
      ui: never;
    };
    tabs: {
      fields: {
        heading?: string;
        tabs: { title: string; stops?: { label: string; note?: string }[] }[];
        source?: { href: string; text: string };
      };
      events: {};
      ui: never;
    };
  }
}

export default defineBlock('tabs', (fields, ctx) => {
  const top: HTMLElement | null = ctx.field('tabs');
  void top;
  // @ts-expect-error without an item, only the block's own field names
  ctx.field('title');
  ctx.list('tabs', (item, value) => {
    const title: string = value.title;
    void title;
    ctx.field('title', item);
    ctx.field('stops', item);
    ctx.field('label', item);
    ctx.field('note', item);
    // @ts-expect-error a name no item has
    ctx.field('nope', item);
  });
  // The old callback form: map passes the index as the second argument.
  const elements: (HTMLElement | null)[] = (['heading', 'tabs'] as const).map(ctx.field);
  void elements;
  // call, apply and Parameters read the last overload: the root form.
  const called: HTMLElement | null = ctx.field.call(ctx, 'heading');
  const applied: HTMLElement | null = ctx.field.apply(ctx, ['heading']);
  const name: Parameters<typeof ctx.field>[0] = 'heading';
  // @ts-expect-error the root form takes the block's own names
  const wrong: Parameters<typeof ctx.field>[0] = 'label';
  void [called, applied, name, wrong];
  void fields;
});

// An item type that holds itself: its names are read once; root and item forms both compile.
export const tree = defineBlock('tree', (fields, ctx) => {
  const elements: (HTMLElement | null)[] = (['rows'] as const).map(ctx.field);
  ctx.list('rows', (item, row) => {
    const label: string = row.label;
    void label;
    ctx.field('label', item);
    ctx.field('children', item);
    // @ts-expect-error a name no row has
    ctx.field('nope', item);
  });
  const name: Parameters<typeof ctx.field>[0] = 'rows';
  void [elements, name];
  void fields;
});

export const trip = defineBlock('trip', (fields, ctx) => {
  ctx.list('days', (item) => {
    ctx.field('title', item);
    ctx.field('stops', item);
    ctx.field('address', item);
    // @ts-expect-error a name no item has
    ctx.field('nope', item);
  });
  void fields;
});

export const mutual = defineBlock('mutual', (fields, ctx) => {
  ctx.list('rows', (item) => {
    ctx.field('label', item);
    ctx.field('bs', item);
    ctx.field('as', item);
    ctx.field('leaves', item);
    ctx.field('caption', item);
    // @ts-expect-error a name no item has
    ctx.field('nope', item);
  });
  const elements: (HTMLElement | null)[] = (['rows'] as const).map(ctx.field);
  void [elements, fields];
});

// A block without types: any name, with or without an item.
export const plain = defineBlock('plain', (fields, ctx) => {
  ctx.field('anything');
  ctx.field('anything', ctx.root);
  const elements: (HTMLElement | null)[] = ['a', 'b'].map(ctx.field);
  void elements;
  void fields;
});
`;

test('ctx.field types: the block\'s field names at the root, the names inside its items (any depth: item types '
  + 'that hold themselves or each other, or are assignable to an ancestor) with an item; map(ctx.field), call, '
  + 'apply and Parameters still compile', () => {
  const dir = path.join(ROOT, 'test', `.block-kit-types-items-${process.pid}`);
  assert.deepEqual(compile(dir, { 'tabs.ts': TYPED_ITEMS }), []);
});

test('the standalone declaration (for `.foliwake/types/foliwake.d.ts`) imports nothing', () => {
  const declaration = read('dist/foliwake.d.ts');
  assert.doesNotMatch(declaration, /^\s*import\b|\bfrom\s+['"]/m);
  const dir = path.join(ROOT, 'test', `.block-kit-types-standalone-${process.pid}`);
  const user = "import { defineBlock } from './foliwake.js';\nexport default defineBlock('a', () => {});\n";
  assert.deepEqual(compile(dir, { 'foliwake.d.ts': declaration, 'use.ts': user }), []);
});

test('dist/ holds the vendored browser files as written; lit-html without its source map comment', () => {
  for (const file of ['lit-html.js', 'lit-html.LICENSE']) {
    assert.equal(read(`dist/${file}`), read(`src/${file}`), file);
  }
  assert.doesNotMatch(read('dist/lit-html.js'), /sourceMappingURL/);
});

test('dist/block-kit.debug.js is the readable module tsc compiled; dist/block-kit.js is minified', () => {
  const readable = read('dist/block-kit.debug.js');
  const litImport = /^ {4}litHtmlLoading \?\?= import\('\.\/lit-html\.js'\)\.then\(/m;
  assert.match(readable, litImport, 'lit-html.js is imported on the first render');
  assert.match(readable, /^export function readFields\(root\) \{$/m);
  const header = /^\/\/ The file is compiled by tsc from src\/block-kit\.ts of @foliwake\/block-kit: one readable/m;
  assert.match(readable, header, 'the readable header stays');
  const minified = read('dist/block-kit.js');
  assert.ok(minified.includes('import("./lit-html.js")'), 'the URL of lit-html.js is kept as written');
  assert.ok(minified.length * 2 < readable.length, 'block-kit.js is minified');
  assert.match(minified, /^\/\/ Minified; the readable module is block-kit\.debug\.js/m);
});

/** The names each declaration entry exports, sorted (read with the compiler, as a consumer sees them). */
function exportedNames(entries) {
  const files = Object.values(entries).map((file) => path.join(PACKAGE, 'dist', file));
  const program = ts.createProgram(files, {
    noEmit: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
    types: [],
  });
  const checker = program.getTypeChecker();
  const names = {};
  for (const [entry, file] of Object.entries(entries)) {
    const module = checker.getSymbolAtLocation(program.getSourceFile(path.join(PACKAGE, 'dist', file)));
    names[entry] = checker.getExportsOfModule(module).map((symbol) => symbol.name).sort();
  }
  return names;
}

test('the declarations export the names of 0.3.0 (hand-written then, generated from the source now)', () => {
  const snapshot = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/block-kit/public-names.json'), 'utf8'));
  const entries = { '.': 'index.d.ts', './assessment': 'assessment.d.ts', './foliwake.d.ts': 'foliwake.d.ts' };
  assert.deepEqual(exportedNames(entries), snapshot);
});

/** The specifiers of a module's static imports and re-exports (`import … from`, `export … from`). */
function staticImportsOf(text) {
  const file = ts.createSourceFile('block-kit.js', text, ts.ScriptTarget.Latest, true);
  const declarations = file.statements.filter((s) => ts.isImportDeclaration(s) || ts.isExportDeclaration(s));
  return declarations.filter((s) => s.moduleSpecifier).map((s) => s.moduleSpecifier.text);
}

for (const file of ['dist/block-kit.js', 'dist/block-kit.debug.js']) {
  test(`${file} is one module: its only import is the dynamic one of ./lit-html.js; `
    + 'the header and lit-html notice stay', () => {
    const kit = read(file);
    const { importedFiles } = ts.preProcessFile(kit, true, true);
    assert.deepEqual(importedFiles.map((imported) => imported.fileName), ['./lit-html.js']);
    assert.deepEqual(staticImportsOf(kit), [], 'no static import: lit-html.js loads on the first render only');
    assert.equal(kit.match(/\bimport\(/g).length, 1, 'one dynamic import');
    assert.match(kit, /^\/\/ Foliwake block-kit \(https:\/\/docs\.foliwake\.org\/guide\/write-a-block\)/);
    assert.match(kit, /^\/\/ {3}Copyright \(c\) 2017 Google LLC\. All rights reserved\.$/m);
    assert.doesNotMatch(kit, /sourceMappingURL/);
  });
}

/** The global names a callback adds to `globalThis`. */
async function globalsAddedBy(callback) {
  const before = new Set(Reflect.ownKeys(globalThis));
  const result = await callback();
  return { result, added: Reflect.ownKeys(globalThis).filter((key) => !before.has(key)) };
}

/** The values of a loaded kit that do not depend on a page: its exports, version, contract and an `html` result. */
function kitShape(kit) {
  const template = kit.html`<p>${1}</p>`;
  return {
    exports: Object.keys(kit).map((name) => [name, typeof kit[name]]),
    version: kit.version,
    contract: kit.CONTRACT,
    nothing: kit.nothing,
    template: { ...template, strings: [...template.strings] },
  };
}

test('dist/block-kit.js and dist/block-kit.debug.js export the same names and values; '
  + 'loading them changes no global', async () => {
  const { result, added } = await globalsAddedBy(() => Promise.all([
    import(path.join(PACKAGE, 'dist/block-kit.js')),
    import(path.join(PACKAGE, 'dist/block-kit.debug.js')),
  ]));
  const [minified, readable] = result;
  assert.deepEqual(added, [], 'no top-level side effect');
  assert.deepEqual(kitShape(minified), kitShape(readable));
  const names = ['CONTRACT', 'defineBlock', 'fieldKinds', 'html', 'nothing', 'readFields', 'version'];
  assert.deepEqual(Object.keys(minified), names);
  assert.deepEqual(minified.fieldKinds, readable.fieldKinds);
});

/**
 * The kit compiled from the source into a fresh folder: the readable module (block-kit.debug.js), its minified copy
 * (block-kit.js) and the standalone declaration.
 */
async function compileKit() {
  const out = mkdtempSync(path.join(os.tmpdir(), 'block-kit-build-'));
  try {
    const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
    const result = spawnSync(process.execPath, [tsc, '-p', path.join(PACKAGE, 'tsconfig.json'), '--outDir', out]);
    assert.equal(result.status, 0, String(result.stdout));
    const declaration = readFileSync(path.join(out, 'block-kit.d.ts'), 'utf8');
    const litHtml = read('src/lit-html.d.ts');
    const readable = readFileSync(path.join(out, 'block-kit.js'), 'utf8');
    return { readable, kit: await minifyKit(readable), foliwake: standaloneDeclaration(declaration, litHtml) };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

test('the build is deterministic: two compiles give the same bytes, those of dist/', async () => {
  const first = await compileKit();
  const second = await compileKit();
  assert.equal(first.readable, second.readable, 'block-kit.debug.js differs between two builds');
  assert.equal(first.kit, second.kit, 'block-kit.js differs between two builds');
  assert.equal(first.foliwake, second.foliwake);
  assert.equal(first.readable, read('dist/block-kit.debug.js'), 'dist/block-kit.debug.js is stale');
  assert.equal(first.kit, read('dist/block-kit.js'), 'dist/block-kit.js is stale');
  assert.equal(first.foliwake, read('dist/foliwake.d.ts'));
});
