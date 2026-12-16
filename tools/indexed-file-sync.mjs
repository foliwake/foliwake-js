#!/usr/bin/env node
// `pnpm indexed-file:sync <engine checkout> [ref]`: takes the reading half of the engine's one implementation of the
// indexed file format (its package `packages/indexed-file`) into @foliwake/client, and the format's golden vectors
// into the tests. The browser reader is built on these files, so this repository has no parser of its own.
//
//   packages/client/src/indexed-file/format/*.ts   the modules the reader needs: ENTRIES and what they import
//   packages/client/indexed-file-format.json       the engine commit and the SHA-256 of every file at that commit
//   test/fixtures/indexed-file/vectors/            the golden vectors and their list
//
// The files are copied as they are, except for the REWRITES below. The ref (default `origin/main`) is read from the
// checkout's Git objects, so its working tree does not matter.
// test/indexed-file-format.test.js fails when a copied file was edited by hand.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FORMAT_DIR = path.join(ROOT, 'packages/client/src/indexed-file/format');
export const VECTORS_DIR = path.join(ROOT, 'test/fixtures/indexed-file/vectors');
export const RECORD_FILE = path.join(ROOT, 'packages/client/indexed-file-format.json');

const SOURCE = 'packages/indexed-file';

/** The modules the browser reader imports; what they import comes with them. */
const ENTRIES = ['open.ts', 'keys.ts', 'rows.ts'];

/**
 * The only differences from the engine's files, each found exactly once:
 * - a reader never compresses, so the compressor (a dependency) is replaced by a stub that throws;
 * - published files name no path and no plan of another repository.
 */
export const REWRITES = Object.freeze([
  {
    file: 'gzip.ts',
    from: "import { deflateSync } from 'fflate';",
    to: "import { deflateSync } from '../no-deflate.js';",
  },
  {
    file: 'constants.ts',
    from: 'the spec is docs/contracts/indexed-file.md',
    to: 'the spec is indexed-file.md of the engine',
  },
  {
    file: 'geo.ts',
    from: 'after the search rules are tested (design slice T7).',
    to: 'after the search rules are tested.',
  },
]);

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function replaceOnce(text, from, to, file) {
  if (text.split(from).length !== 2) throw new Error(`${file}: expected exactly once: ${from}`);
  return text.replace(from, () => to);
}

/** The engine's text of a module as this repository keeps it. */
export function rewritten(file, text, rewrites = REWRITES) {
  const own = rewrites.filter((rewrite) => rewrite.file === file);
  return own.reduce((result, { from, to }) => replaceOnce(result, from, to, file), text);
}

/** The engine's text of a module, from the copy this repository keeps. */
export function original(file, text, rewrites = REWRITES) {
  const own = rewrites.filter((rewrite) => rewrite.file === file);
  return own.reduce((result, { from, to }) => replaceOnce(result, to, from, file), text);
}

function importsOf(text) {
  return [...text.matchAll(/from '\.\/([\w-]+)\.js'/g)].map((match) => `${match[1]}.ts`);
}

/** ENTRIES and every module they reach, with their texts, sorted by name. */
function collectModules(read) {
  const modules = new Map();
  const queue = [...ENTRIES];
  while (queue.length > 0) {
    const file = queue.pop();
    if (modules.has(file)) continue;
    const text = read(`${SOURCE}/src/${file}`).toString('utf8');
    modules.set(file, text);
    queue.push(...importsOf(text));
  }
  return [...modules].sort(([a], [b]) => (a < b ? -1 : 1));
}

function writeModules(modules) {
  rmSync(FORMAT_DIR, { recursive: true, force: true });
  mkdirSync(FORMAT_DIR, { recursive: true });
  for (const [file, text] of modules) writeFileSync(path.join(FORMAT_DIR, file), rewritten(file, text));
}

function writeVectors(read) {
  const list = read(`${SOURCE}/vectors/vectors.json`);
  rmSync(VECTORS_DIR, { recursive: true, force: true });
  mkdirSync(VECTORS_DIR, { recursive: true });
  writeFileSync(path.join(VECTORS_DIR, 'vectors.json'), list);
  for (const { file } of JSON.parse(list.toString('utf8')).vectors) {
    writeFileSync(path.join(VECTORS_DIR, file), read(`${SOURCE}/vectors/${file}`));
  }
  return sha256(list);
}

function sync(checkout, ref) {
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { maxBuffer: 64 << 20 });
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`).toString('utf8').trim();
  const read = (file) => git('show', `${commit}:${file}`);
  const modules = collectModules(read);
  writeModules(modules);
  const record = {
    source: `https://github.com/foliwake/foliwake/tree/${commit}/${SOURCE}`,
    commit,
    modules: Object.fromEntries(modules.map(([file, text]) => [file, sha256(text)])),
    vectors: writeVectors(read),
  };
  writeFileSync(RECORD_FILE, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`indexed-file: ${modules.length} modules and the golden vectors from ${commit}`);
}

/** The record of the last sync. */
export const readRecord = () => JSON.parse(readFileSync(RECORD_FILE, 'utf8'));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [checkout, ref = 'origin/main'] = process.argv.slice(2);
  if (!checkout) {
    console.error('usage: node tools/indexed-file-sync.mjs <engine checkout> [ref]');
    process.exit(2);
  }
  sync(path.resolve(checkout), ref);
}
