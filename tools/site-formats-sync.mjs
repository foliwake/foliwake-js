#!/usr/bin/env node
// `pnpm site-formats:sync <engine checkout> [ref] [--check]`: takes the engine's rules for two files of site code into
// @foliwake/site-check, so the site check refuses exactly what the engine refuses, in the same words: `robots.txt` at
// the root, and `languages` in site.yaml with the lists of language, script and country codes. The rules are never
// written here by hand.
//
//   packages/site-check/src/engine-formats/*.ts   the modules of MODULES, from packages/release-formats/src
//   packages/site-check/site-formats.json         the engine commit, its licence, the changes made here, and the
//                                                 SHA-256 of every file at that commit
//
// `--check` writes nothing and exits 1 when the engine has other text in one of the files: run it before a release. No
// test here can notice that, because the engine is another repository.
// The files are copied as they are, except for the REWRITES below. The ref (default `origin/main`) is read from the
// checkout's Git objects, so its working tree does not matter.
// test/site-check-engine-formats.test.js fails when a copied file was edited by hand.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { engineCopy } from './engine-copy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FORMATS_DIR = path.join(ROOT, 'packages/site-check/src/engine-formats');

export const MODULES = Object.freeze([
  'language-codes.ts',
  'language-settings.ts',
  'language-tags.ts',
  'robots-file.ts',
]);

/** The only differences from the engine's files, each found exactly once: two modules that this package has itself. */
export const REWRITES = Object.freeze([
  {
    file: 'language-settings.ts',
    from: "import { PATH_MAX_LENGTH, PATH_PATTERN } from './constants.js';",
    to: "import { PATH_MAX_LENGTH, PATH_PATTERN } from '../formats/constants.js';",
  },
  {
    file: 'language-settings.ts',
    from: "import { describeNode, isMap, isPair, isScalar } from './yaml.js';",
    to: "import { describeNode, isMap, isPair, isScalar } from '../formats/yaml.js';",
  },
]);

export const { changedModules, readRecord, main } = engineCopy({
  name: 'site-formats',
  source: 'packages/release-formats/src',
  dir: FORMATS_DIR,
  record: path.join(ROOT, 'packages/site-check/site-formats.json'),
  modules: MODULES,
  rewrites: REWRITES,
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
