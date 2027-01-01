#!/usr/bin/env node
// `pnpm structured-content:sync <engine checkout> [ref] [--check]`: takes the engine's checks of models and
// collections (`parseModel`, `parseCollection`, `checkCollectionSite` of its package tabular-core) into
// @foliwake/site-check, so the site check refuses exactly the `models/<name>.json` and `collections/<name>.json`
// files the engine refuses, with the same codes, messages and JSON paths. The rules are never written here by hand.
//
//   packages/site-check/src/engine/tabular-core/   ENTRIES and every module they import, from packages/tabular-core/src
//   packages/site-check/src/engine/indexed-file/   the modules of packages/indexed-file/src those import
//   packages/site-check/structured-content.json   the engine commit, its licence, the changes made here, the SHA-256
//                                                 of every file at that commit, and the versions of its dependencies
//
// `--check` writes nothing and exits 1 when the engine has other text in one of the files, other files, or another
// version of a dependency: run it before a release. No test here can notice that, because the engine is another
// repository. The files are copied as they are, except for the REWRITES below. The ref (default `origin/main`) is
// read from the checkout's Git objects, so its working tree does not matter.
// test/site-check-collections.test.js fails when a copied file was edited by hand.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { rewritten, sha256 } from './indexed-file-sync.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENGINE_DIR = path.join(ROOT, 'packages/site-check/src/engine');
export const RECORD_FILE = path.join(ROOT, 'packages/site-check/structured-content.json');
const PACKAGE_FILE = path.join(ROOT, 'packages/site-check/package.json');

/** Where each copied folder comes from in the engine. */
const SOURCES = Object.freeze({
  'tabular-core': 'packages/tabular-core/src',
  'indexed-file': 'packages/indexed-file/src',
});

/** The modules site-check imports; what they import comes with them. */
const ENTRIES = Object.freeze([
  'tabular-core/structured/model.ts',
  'tabular-core/structured/collection.ts',
  'tabular-core/structured/site.ts',
]);

/** The packages the copied modules may import, with the engine package whose version of it they need. */
export const DEPENDENCIES = Object.freeze({ re2js: 'packages/tabular-core/package.json' });

/**
 * The only differences from the engine's files, each found exactly once: tabular-core imports the package
 * `@foliwake/indexed-file`, which is not published, so each import names the copied module instead.
 */
export const REWRITES = Object.freeze([
  {
    file: 'tabular-core/dataset.ts',
    from: "import { nameProblem } from '@foliwake/indexed-file';",
    to: "import { nameProblem } from '../indexed-file/meta.js';",
  },
  {
    file: 'tabular-core/normalize.ts',
    from: "import { canonicalJson, isDate, isDatetime, isDecimal, type JsonValue } from '@foliwake/indexed-file';",
    to:
      "import { canonicalJson, type JsonValue } from '../indexed-file/canonical-json.js';\n" +
      "import { isDate, isDatetime, isDecimal } from '../indexed-file/rows.js';",
  },
  {
    file: 'tabular-core/structured/json-reader.ts',
    from: "import { canonicalJson } from '@foliwake/indexed-file';",
    to: "import { canonicalJson } from '../../indexed-file/canonical-json.js';",
  },
]);

/** The engine path of a copied module (`tabular-core/structured/model.ts`). */
function enginePath(file) {
  const [folder, ...rest] = file.split('/');
  return `${SOURCES[folder]}/${rest.join('/')}`;
}

/** The path here of the module a relative specifier of `file` names (`./x.js` is `x.ts`). */
function resolveImport(file, specifier) {
  if (!specifier.endsWith('.js')) throw new Error(`${file} imports ${specifier}: a relative import ends in ".js"`);
  return path.posix.join(path.posix.dirname(file), specifier).replace(/\.js$/, '.ts');
}

/** The specifier of a static import, re-export or `import x = require()`; null for any other statement. */
function staticSpecifier(statement) {
  if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
    return statement.moduleSpecifier ? statement.moduleSpecifier.text : null;
  }
  if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)) {
    return statement.moduleReference.expression.text;
  }
  return null;
}

/** Whether a node loads a module at run time or names one in a type: `import()`, `require()`, `import('x').T`. */
function isDynamicImport(node) {
  if (ts.isImportTypeNode(node)) return true;
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  return callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');
}

/** Refuses a module that loads another one other than by a static import or re-export. */
function refuseDynamicImports(file, source) {
  const visit = (node) => {
    if (isDynamicImport(node)) throw new Error(`${file} loads a module dynamically: ${node.getText(source)}`);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** The module specifiers of a module: its static imports and re-exports, type-only and side-effect ones included. */
export function specifiersOf(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  refuseDynamicImports(file, source);
  return source.statements.map(staticSpecifier).filter((specifier) => specifier !== null);
}

/** The copied modules a module imports, by their paths here; refuses a package that is not in DEPENDENCIES. */
export function importsOf(file, text) {
  const found = [];
  for (const specifier of specifiersOf(file, text)) {
    if (specifier.startsWith('.')) found.push(resolveImport(file, specifier));
    else if (!Object.hasOwn(DEPENDENCIES, specifier)) throw new Error(`${file} imports ${specifier}: not a dependency`);
  }
  return found;
}

/** `entries` and every module they reach, as the engine has them (`read` takes an engine path), sorted by path. */
export function collectModules(read, entries = ENTRIES) {
  const modules = new Map();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop();
    if (modules.has(file)) continue;
    if (!Object.hasOwn(SOURCES, file.split('/')[0])) throw new Error(`a module outside the copied folders: ${file}`);
    const text = read(enginePath(file));
    modules.set(file, text);
    queue.push(...importsOf(file, rewritten(file, text, REWRITES)));
  }
  return [...modules].sort(([a], [b]) => (a < b ? -1 : 1));
}

/** The version of each dependency in the engine package that has it. */
function dependencyVersions(read) {
  const versionOf = ([name, manifest]) => [name, JSON.parse(read(manifest)).dependencies[name]];
  return Object.fromEntries(Object.entries(DEPENDENCIES).map(versionOf));
}

/** The engine's files at `ref`: the commit, each module's path and text, and the dependency versions. */
function engineFiles(checkout, ref) {
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { maxBuffer: 64 << 20 }).toString('utf8');
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`).trim();
  const read = (file) => git('show', `${commit}:${file}`);
  return { commit, texts: collectModules(read), dependencies: dependencyVersions(read) };
}

function recordOf({ commit, texts, dependencies }) {
  return {
    source: `https://github.com/foliwake/foliwake/tree/${commit}`,
    commit,
    license: 'Apache-2.0',
    changes: REWRITES,
    dependencies,
    modules: Object.fromEntries(texts.map(([file, text]) => [file, sha256(text)])),
  };
}

function write(engine) {
  rmSync(ENGINE_DIR, { recursive: true, force: true });
  for (const [file, text] of engine.texts) {
    const target = path.join(ENGINE_DIR, ...file.split('/'));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, rewritten(file, text, REWRITES));
  }
  writeFileSync(RECORD_FILE, `${JSON.stringify(recordOf(engine), null, 2)}\n`);
  console.log(`structured-content: ${engine.texts.length} modules from ${engine.commit}`);
  const declared = JSON.parse(readFileSync(PACKAGE_FILE, 'utf8')).dependencies;
  for (const name of changedDependencies(engine, declared)) {
    console.log(`structured-content: set ${name} to ${engine.dependencies[name]} in packages/site-check/package.json`);
  }
}

/** The copied files here, by their paths under ENGINE_DIR, sorted. */
export function copiedFiles(dir = ENGINE_DIR) {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const relative = (entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
  return entries.map(relative).sort();
}

/** The modules whose text here is not the engine's, and the files here that the engine no longer has. */
export function changedModules({ texts }, dir = ENGINE_DIR) {
  const here = new Set(copiedFiles(dir));
  const differs = ([file, text]) =>
    !here.has(file) || readFileSync(path.join(dir, file), 'utf8') !== rewritten(file, text, REWRITES);
  const engine = new Set(texts.map(([file]) => file));
  return [...texts.filter(differs).map(([file]) => file), ...[...here].filter((file) => !engine.has(file))];
}

/** The dependencies whose version in site-check's package.json is not the engine's. */
export function changedDependencies({ dependencies }, declared) {
  return Object.keys(dependencies).filter((name) => declared?.[name] !== dependencies[name]);
}

function check(engine) {
  const declared = JSON.parse(readFileSync(PACKAGE_FILE, 'utf8')).dependencies;
  const changed = [...changedModules(engine), ...changedDependencies(engine, declared)];
  const named = `${engine.commit} of the engine`;
  if (changed.length === 0) console.log(`structured-content: the same text as ${named}`);
  else console.log(`structured-content: ${changed.join(', ')} differ from ${named}; run pnpm structured-content:sync`);
  return changed.length === 0 ? 0 : 1;
}

/** The record of the last sync. */
export const readRecord = () => JSON.parse(readFileSync(RECORD_FILE, 'utf8'));

function main(args) {
  const isCheck = args.includes('--check');
  const [checkout, ref = 'origin/main'] = args.filter((arg) => arg !== '--check');
  if (!checkout) {
    console.error('usage: node tools/structured-content-sync.mjs <engine checkout> [ref] [--check]');
    return 2;
  }
  const engine = engineFiles(path.resolve(checkout), ref);
  if (isCheck) return check(engine);
  write(engine);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
