#!/usr/bin/env node
// `pnpm asset-files:sync <engine checkout> [ref]`: takes the local half of the engine's `foliwake asset` commands into
// @foliwake/cli, so both commands share one cache of files, one cache of hashes and one way to write a pointer file and
// its `.gitignore` line.
//
//   packages/cli/src/files/local/*.ts   the modules of MODULES, which use Node.js and each other only
//   packages/cli/asset-files.json       the engine commit and the SHA-256 of every file at that commit
//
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

function sync(checkout, ref) {
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { maxBuffer: 64 << 20 });
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`).toString('utf8').trim();
  const texts = MODULES.map((file) => [file, git('show', `${commit}:${SOURCE}/${file}`).toString('utf8')]);
  rmSync(LOCAL_DIR, { recursive: true, force: true });
  mkdirSync(LOCAL_DIR, { recursive: true });
  for (const [file, text] of texts) writeFileSync(path.join(LOCAL_DIR, file), rewritten(file, text, REWRITES));
  const record = {
    source: `https://github.com/foliwake/foliwake/tree/${commit}/${SOURCE}`,
    commit,
    modules: Object.fromEntries(texts.map(([file, text]) => [file, sha256(text)])),
  };
  writeFileSync(RECORD_FILE, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`asset-files: ${texts.length} modules from ${commit}`);
}

/** The record of the last sync. */
export const readRecord = () => JSON.parse(readFileSync(RECORD_FILE, 'utf8'));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [checkout, ref = 'origin/main'] = process.argv.slice(2);
  if (!checkout) {
    console.error('usage: node tools/asset-files-sync.mjs <engine checkout> [ref]');
    process.exit(2);
  }
  sync(path.resolve(checkout), ref);
}
