#!/usr/bin/env node
// `pnpm asset-files:sync <engine checkout> [ref] [--check]`: takes the local half of the engine's `foliwake asset`
// commands into @foliwake/cli, so both commands share one cache of files, one cache of hashes and one way to
// write a pointer file and its `.gitignore` line.
//
//   packages/cli/src/files/local/*.ts   the modules of MODULES, which use Node.js and each other only
//   packages/cli/asset-files.json       the engine commit, its licence, the changes made here, and the SHA-256 of every
//                                       file at that commit
//
// `--check` writes nothing and exits 1 when the engine has other text in one of the files: run it before a release. No
// test here can notice that, because the engine is another repository.
// The files are copied as they are, except for the REWRITES below. The ref (default `origin/main`) is read from the
// checkout's Git objects, so its working tree does not matter.
// test/cli-asset-files.test.js fails when a copied file was edited by hand.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { rewritten, sha256 } from './indexed-file-sync.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOCAL_DIR = path.join(ROOT, 'packages/cli/src/files/local');
export const RECORD_FILE = path.join(ROOT, 'packages/cli/asset-files.json');

const SOURCE = 'src/files/local';

export const MODULES = Object.freeze([
  'blob-cache.ts',
  'cache-dir.ts',
  'folder.ts',
  'hash-cache.ts',
  'hash-index.ts',
  'hash-trust.ts',
  'pointer-files.ts',
]);

/** The only difference from the engine's files, found exactly once: where this package has `fileDigest`. */
export const REWRITES = Object.freeze([
  {
    file: 'blob-cache.ts',
    from: "import { fileDigest } from '../../shared/file-digest.js';",
    to: "import { fileDigest } from '../folder-scan.js';",
  },
]);

/** The engine's texts at `ref`: the commit, and each module's name and text. */
function engineFiles(checkout, ref) {
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { maxBuffer: 64 << 20 }).toString('utf8');
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`).trim();
  return { commit, texts: MODULES.map((file) => [file, git('show', `${commit}:${SOURCE}/${file}`)]) };
}

function recordOf({ commit, texts }) {
  return {
    source: `https://github.com/foliwake/foliwake/tree/${commit}/${SOURCE}`,
    commit,
    license: 'Apache-2.0',
    changes: REWRITES,
    modules: Object.fromEntries(texts.map(([file, text]) => [file, sha256(text)])),
  };
}

function write(engine) {
  rmSync(LOCAL_DIR, { recursive: true, force: true });
  mkdirSync(LOCAL_DIR, { recursive: true });
  for (const [file, text] of engine.texts) {
    writeFileSync(path.join(LOCAL_DIR, file), rewritten(file, text, REWRITES));
  }
  writeFileSync(RECORD_FILE, `${JSON.stringify(recordOf(engine), null, 2)}\n`);
  console.log(`asset-files: ${engine.texts.length} modules from ${engine.commit}`);
}

/** The modules whose text here is not the engine's. */
export const changedModules = ({ texts }, dir = LOCAL_DIR) =>
  texts
    .filter(([file, text]) => readFileSync(path.join(dir, file), 'utf8') !== rewritten(file, text, REWRITES))
    .map(([file]) => file);

function check(engine) {
  const changed = changedModules(engine);
  const named = `${engine.commit} of the engine`;
  if (changed.length === 0) console.log(`asset-files: the same text as ${named}`);
  else console.log(`asset-files: ${changed.join(', ')} differ from ${named}; run pnpm asset-files:sync`);
  return changed.length === 0 ? 0 : 1;
}

/** The record of the last sync. */
export const readRecord = () => JSON.parse(readFileSync(RECORD_FILE, 'utf8'));

function main(args) {
  const isCheck = args.includes('--check');
  const [checkout, ref = 'origin/main'] = args.filter((arg) => arg !== '--check');
  if (!checkout) {
    console.error('usage: node tools/asset-files-sync.mjs <engine checkout> [ref] [--check]');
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
