#!/usr/bin/env node
// `pnpm indexed-writer:sync <engine checkout> [ref] [--check]`: takes the engine's one implementation of writing and
// checking an indexed file (`.fwix`), and its commands `foliwake index build` and `index verify`, into this repository,
// so that npm and the engine write the same bytes and say the same words.
//
//   packages/indexed-file/src/format/     the whole format package: writer, reader, whole check
//   packages/cli/src/tabular-core/        the dataset document, its policy, CSV and JSONL
//   packages/cli/src/tabular/             the build: sort, scratch files, staging, checks
//   packages/cli/src/commands/index/      the two commands
//   test/fixtures/indexed-file/inputs/    what the golden vectors are made from
//   packages/indexed-file/engine-source.json    the engine commit, its licence, and for every file the SHA-256 of the
//                                               engine's text and of the text kept here
//
// The files are copied as they are, except for CHANGES below. The ref (default `origin/main`) is read from the
// checkout's Git objects, so its working tree does not matter.
// `--check` writes nothing and exits 1 when the engine has other text: run it before a release. No test here can notice
// that, because the engine is another repository.
// test/indexed-writer-sync.test.js fails when a copy was edited by hand.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sha256 } from './indexed-file-sync.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RECORD_FILE = path.join(ROOT, 'packages/indexed-file/engine-source.json');

/** The engine's folders and where their files go; `leave`: what has its own version here, or is not needed. */
export const FOLDERS = Object.freeze([
  // text.d.ts declares the two text codecs for a build without platform types; the package here has those of Node.js.
  { from: 'packages/indexed-file/src', to: 'packages/indexed-file/src/format', leave: ['text.d.ts'] },
  { from: 'packages/tabular-core/src', to: 'packages/cli/src/tabular-core', leave: [] },
  // The engine reads the configuration of a server there; packages/cli/src/index-command/ has what a project needs.
  { from: 'src/tabular', to: 'packages/cli/src/tabular', leave: ['site-secrets.ts', 'stored-sites.ts'] },
  { from: 'src/cli/commands/index', to: 'packages/cli/src/commands/index', leave: [] },
  {
    from: 'packages/indexed-file/vectors',
    to: 'test/fixtures/indexed-file/inputs',
    leave: ['build-vectors.mjs'],
  },
]);

/** The compressor: its exact version decides the bytes of a file, as the copied code does. */
const COMPRESSOR = 'fflate';
const MANIFEST = path.join(ROOT, 'packages/indexed-file/package.json');
export const compressorHere = () => JSON.parse(readFileSync(MANIFEST, 'utf8')).dependencies[COMPRESSOR];

const COPIED = /\.(ts|mjs)$/;

const CORE = 'packages/cli/src/tabular-core';
const BUILD = 'packages/cli/src/tabular';
const COMMANDS = 'packages/cli/src/commands/index';

/**
 * The changes made here, in this order, in the files of one target folder (`in`) or in all. Each pattern must be found
 * somewhere in them, so a change of the engine that makes one useless is noticed.
 * - imports lead to where the modules are here;
 * - published files name no path and no plan of another repository.
 */
export const CHANGES = Object.freeze([
  { in: CORE, from: /'@foliwake\/indexed-file'/g, to: "'@foliwake/indexed-file/format'" },
  { in: BUILD, from: /'@foliwake\/indexed-file'/g, to: "'@foliwake/indexed-file/format'" },
  { in: BUILD, from: /'@foliwake\/tabular-core'/g, to: "'../tabular-core/index.js'" },
  { in: BUILD, from: /'\.\/site-secrets\.js'/g, to: "'../index-command/site-secrets.js'" },
  { in: BUILD, from: /'\.\.\/sites\/config-types\.js'/g, to: "'../index-command/config-file.js'" },
  { in: COMMANDS, from: /'@foliwake\/tabular-core'/g, to: "'../../tabular-core/index.js'" },
  { in: COMMANDS, from: /'\.\.\/\.\.\/config-file\.js'/g, to: "'../../index-command/config-file.js'" },
  // The same line, then the next step for the person who reads it.
  { in: COMMANDS, from: /'\.\.\/\.\.\/\.\.\/tabular\/describe\.js'/g, to: "'../../index-command/messages.js'" },
  // The same check, which shows how far it is.
  {
    in: COMMANDS,
    from: /(verifyIndexFile \} = await import\()'[./]+\/tabular\/index-build\.js'/g,
    to: "$1'../../index-command/verify.js'",
  },
  // The same build; when it fails it notes the format of the input, for the next step.
  {
    in: COMMANDS,
    from: /(buildIndexFile \} = await import\()'[./]+\/tabular\/index-build\.js'/g,
    to: "$1'../../index-command/build.js'",
  },
  { in: COMMANDS, from: /'\.\.\/\.\.\/\.\.\/tabular\//g, to: "'../../tabular/" },
  { from: /\bdocs\/contracts\/indexed-file\.md/g, to: 'indexed-file.md of the engine' },
  { from: / \(design (slice )?[^)]*\)/g, to: '' },
]);

const changesIn = (folder) => CHANGES.filter((change) => change.in === undefined || change.in === folder);

/** The engine's text of a file as this repository keeps it. */
export const changed = (folder, text) =>
  changesIn(folder).reduce((result, { from, to }) => result.replace(from, to), text);

/** The engine's files at `ref`: the commit, and for each its target folder, name and text. */
function engineFiles(checkout, ref) {
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { maxBuffer: 64 << 20 }).toString('utf8');
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`).trim();
  const namesIn = (folder) => {
    const listed = git('ls-tree', '--name-only', commit, `${folder}/`).trim().split('\n');
    return listed.map((file) => path.basename(file));
  };
  const files = FOLDERS.flatMap(({ from, to, leave }) =>
    namesIn(from)
      .filter((name) => COPIED.test(name) && !leave.includes(name))
      .map((name) => ({ to, name, text: git('show', `${commit}:${from}/${name}`) })),
  );
  const manifest = JSON.parse(git('show', `${commit}:packages/indexed-file/package.json`));
  return { commit, files, compressor: manifest.dependencies[COMPRESSOR] };
}

/** The changes that no file needs any more. */
export const uselessChanges = (files) =>
  CHANGES.filter(({ in: folder, from }) => {
    const own = files.filter(({ to }) => folder === undefined || to === folder);
    return !own.some(({ text }) => text.search(from) >= 0);
  });

function recordOf({ commit, files, compressor }) {
  const entries = files.map(({ to, name, text }) => [
    `${to}/${name}`,
    { engine: sha256(text), here: sha256(changed(to, text)) },
  ]);
  return {
    source: `https://github.com/foliwake/foliwake/tree/${commit}`,
    commit,
    license: 'Apache-2.0',
    changes: 'CHANGES in tools/indexed-writer-sync.mjs: where imports lead, and no path or plan of the engine',
    compressor: { [COMPRESSOR]: compressor },
    files: Object.fromEntries(entries),
  };
}

function write(engine) {
  const useless = uselessChanges(engine.files);
  if (useless.length > 0) throw new Error(`found nowhere in the engine: ${useless.map(({ from }) => from).join(', ')}`);
  for (const { to } of FOLDERS) {
    rmSync(path.join(ROOT, to), { recursive: true, force: true });
    mkdirSync(path.join(ROOT, to), { recursive: true });
  }
  for (const { to, name, text } of engine.files) writeFileSync(path.join(ROOT, to, name), changed(to, text));
  writeFileSync(RECORD_FILE, `${JSON.stringify(recordOf(engine), null, 2)}\n`);
  console.log(`indexed-writer: ${engine.files.length} files from ${engine.commit}`);
  for (const problem of compressorProblem(engine)) console.log(`indexed-writer: ${problem}`);
}

/** Every copied file that is here, as the record names it. */
export const copiesHere = () =>
  FOLDERS.flatMap(({ to }) => readdirSync(path.join(ROOT, to)).map((name) => `${to}/${name}`));

/** The files that differ between here and the engine: changed, new there, or gone there. */
export function differences({ files }, here = copiesHere()) {
  const names = files.map(({ to, name }) => `${to}/${name}`);
  const isSame = ({ to, name, text }) => {
    const file = path.join(ROOT, to, name);
    return existsSync(file) && readFileSync(file, 'utf8') === changed(to, text);
  };
  const other = files.filter((file) => !isSame(file)).map(({ to, name }) => `${to}/${name}`);
  return [...other, ...here.filter((name) => !names.includes(name))];
}

/** The line that says that the engine compresses with another version, or none. */
export function compressorProblem({ compressor }, here = compressorHere()) {
  if (compressor === here) return [];
  return [`${COMPRESSOR} ${here} here, ${compressor} in the engine: set it in packages/indexed-file/package.json`];
}

function check(engine) {
  const found = [...differences(engine), ...compressorProblem(engine)];
  const named = `${engine.commit} of the engine`;
  if (found.length === 0) console.log(`indexed-writer: the same text as ${named}`);
  else console.log(`indexed-writer: differ from ${named}; run pnpm indexed-writer:sync:\n  ${found.join('\n  ')}`);
  return found.length === 0 ? 0 : 1;
}

/** The record of the last sync. */
export const readRecord = () => JSON.parse(readFileSync(RECORD_FILE, 'utf8'));

function main(args) {
  const [checkout, ref = 'origin/main'] = args.filter((arg) => arg !== '--check');
  if (!checkout) {
    console.error('usage: node tools/indexed-writer-sync.mjs <engine checkout> [ref] [--check]');
    return 2;
  }
  const engine = engineFiles(path.resolve(checkout), ref);
  if (args.includes('--check')) return check(engine);
  write(engine);
  return compressorProblem(engine).length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
