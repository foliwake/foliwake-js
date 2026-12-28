#!/usr/bin/env node
// `pnpm video-check:sync <engine checkout> [ref] [--check]`: takes the engine's check of a video, the structure of an
// MP4 file by the headers of its boxes, into @foliwake/cli, which so refuses a broken video before it is sent, with the
// words of the engine. The rules are never written here by hand.
//
//   packages/cli/src/files/mp4/*.ts   the modules of MODULES
//   packages/cli/video-check.json     the engine commit, its licence, the changes made here, and the SHA-256 of every
//                                     file at that commit
//
// `--check` writes nothing and exits 1 when the engine has other text in one of the files: run it before a release. No
// test here can notice that, because the engine is another repository.
// The ref (default `origin/main`) is read from the checkout's Git objects, so its working tree does not matter.
// test/cli-video-check.test.js fails when a copied file was edited by hand.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { engineCopy } from './engine-copy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MP4_DIR = path.join(ROOT, 'packages/cli/src/files/mp4');

export const MODULES = Object.freeze(['iso-boxes.ts', 'mp4-boxes.ts']);

/** The only difference from the engine's files, found exactly once: a file is read as this package reads one. */
export const REWRITES = Object.freeze([
  {
    file: 'mp4-boxes.ts',
    from: "import type { ByteSource } from './byte-source.js';",
    to: "import type { ByteSource } from '../held-file.js';",
  },
]);

export const { changedModules, readRecord, main } = engineCopy({
  name: 'video-check',
  source: 'src/files',
  dir: MP4_DIR,
  record: path.join(ROOT, 'packages/cli/video-check.json'),
  modules: MODULES,
  rewrites: REWRITES,
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
