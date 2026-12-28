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
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { engineCopy } from './engine-copy.mjs';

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

export const { changedModules, readRecord, main } = engineCopy({
  name: 'asset-files',
  source: SOURCE,
  dir: LOCAL_DIR,
  record: RECORD_FILE,
  modules: MODULES,
  rewrites: REWRITES,
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
