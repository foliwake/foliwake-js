#!/usr/bin/env node
// `node tools/index-command-fixtures.mjs <built engine checkout>`: runs the engine's own `foliwake index build` on the
// inputs in test/fixtures/index-command/ and writes what it answered: the files (`*.fwix`) and the texts
// (answers.json). test/cli-index-command.test.js compares this repository's command with them, byte for byte.
// Run it when the engine changes the format, the command or its words, together with `pnpm indexed-writer:sync`.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUILDS,
  FIXTURES,
  REFUSALS,
  keyArgs,
  refusalArgs,
  refusalFolder,
  SORTED_ARGS,
  sortedTable,
  sortedTableWithTwin,
} from '../test/fixtures/index-command/cases.mjs';
import { sha256 } from './indexed-file-sync.mjs';

/** The engine's answer, run in the folder of the inputs; no FOLIWAKE_ setting of this computer takes part. */
function engine(checkout, cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('FOLIWAKE_')));
  const cli = path.join(checkout, 'src/cli/foliwake.js');
  const options = { cwd, env: { ...env, NO_COLOR: '1' }, encoding: 'utf8', timeout: 60_000 };
  const { status, stdout } = spawnSync(process.execPath, [cli, 'index', ...args, '--json'], options);
  return { code: status, answer: JSON.parse(stdout) };
}

function builtBy(checkout, name, args) {
  const { code, answer } = engine(checkout, FIXTURES, args);
  if (code !== 0) throw new Error(`${name}: the engine refuses it: ${answer.error.message}`);
  return answer;
}

/** The answers to the inputs that a dataset document refuses; `message` is missing where a file was built. */
function refusalsOf(checkout, argsOf) {
  const folder = refusalFolder();
  try {
    return REFUSALS.map(({ name }) => {
      const { code, answer } = engine(checkout, folder, argsOf(name));
      return [name, { code, message: answer.error?.message }];
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** What the engine makes of the table that is sorted in files: the answer, the SHA-256 of the file, the refusal. */
function sortedOf(checkout) {
  const folder = refusalFolder();
  const table = path.join(folder, 'sorted.csv');
  try {
    mkdirSync(path.join(folder, 'work'));
    writeFileSync(table, sortedTable());
    const { answer } = engine(checkout, folder, SORTED_ARGS);
    const digest = sha256(readFileSync(path.join(folder, 'sorted.fwix')));
    writeFileSync(table, sortedTableWithTwin());
    const refused = engine(checkout, folder, SORTED_ARGS);
    return { answer, sha256: digest, refusal: refused.answer.error.message };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function main([checkout]) {
  if (!checkout) {
    console.error('usage: node tools/index-command-fixtures.mjs <built engine checkout>');
    return 2;
  }
  const builds = BUILDS.map(({ name, args }) => [name, builtBy(checkout, name, args)]);
  const answers = {
    builds: Object.fromEntries(builds),
    refusals: Object.fromEntries(refusalsOf(checkout, refusalArgs)),
    byKey: Object.fromEntries(refusalsOf(checkout, keyArgs)),
    sorted: sortedOf(checkout),
  };
  writeFileSync(path.join(FIXTURES, 'answers.json'), `${JSON.stringify(answers, null, 2)}\n`);
  console.log(`index-command: ${builds.length} files and ${REFUSALS.length} refusals of the engine`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
