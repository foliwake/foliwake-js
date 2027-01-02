#!/usr/bin/env node
// `pnpm svg-check:sync <engine checkout> [ref] [--check]`: takes the engine's check of an SVG picture into
// @foliwake/cli, which so refuses a drawing that holds a script or names another file before it is sent, with the line
// and the words of the engine. The rules are never written here by hand.
//
//   packages/cli/src/files/svg-check/   the modules of MODULES, in the folders they have in the engine
//   packages/cli/svg-check.json         the engine commit, its licence, and the SHA-256 of every file at that commit
//
// `limits.ts` has the limits of all kinds; it comes along for the one of SVG pictures, so that the number is the
// engine's too. The modules read the XML with `saxes`, whose version in packages/cli/package.json is the engine's.
//
// `--check` writes nothing and exits 1 when the engine has other text in one of the files: run it before a release. No
// test here can notice that, because the engine is another repository.
// The ref (default `origin/main`) is read from the checkout's Git objects, so its working tree does not matter.
// test/cli-svg-check.test.js fails when a copied file was edited by hand.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { engineCopy } from './engine-copy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SVG_DIR = path.join(ROOT, 'packages/cli/src/files/svg-check');

const SVG_MODULES = ['decode.ts', 'parts.ts', 'read-svg.ts', 'refusal.ts', 'rules.ts', 'size.ts', 'xml.ts'];
export const MODULES = Object.freeze(['limits.ts', ...SVG_MODULES.map((file) => `svg/${file}`)]);

export const { changedModules, readRecord, main } = engineCopy({
  name: 'svg-check',
  source: 'src/files',
  dir: SVG_DIR,
  record: path.join(ROOT, 'packages/cli/svg-check.json'),
  modules: MODULES,
  rewrites: [],
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
