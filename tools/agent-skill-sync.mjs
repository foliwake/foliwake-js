#!/usr/bin/env node
// `pnpm skill:sync`: takes the engine's agent skill `foliwake-authoring` into create-foliwake, which copies it into
// every new project (`.agents/skills/foliwake-authoring/`), so that coding agents write pages and blocks by the
// engine's own rules.
//
//   pnpm skill:sync <engine checkout> [ref]   from the checkout's Git objects (default ref `origin/main`)
//   pnpm skill:sync --github <commit>         from the raw files of github.com/foliwake/foliwake at a full commit id
//   … --check                                 writes nothing; exits 1 when the copy differs from that commit
//
//   packages/create-foliwake/skills/foliwake-authoring/   the files of FILES, copied as they are
//   packages/create-foliwake/agent-skill.json             the engine commit, its licence and the SHA-256 of every file
//
// From a checkout the folder must hold exactly FILES, so a new file of the skill is never left behind; GitHub's raw
// files cannot be listed, so `--github` takes FILES only. test/create-agent-skill.test.js fails when a copied file
// was edited by hand. No test fetches anything.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SKILL_DIR = path.join(ROOT, 'packages/create-foliwake/skills/foliwake-authoring');
export const RECORD_FILE = path.join(ROOT, 'packages/create-foliwake/agent-skill.json');

const REPOSITORY = 'foliwake/foliwake';
const SOURCE = 'skills/foliwake-authoring';
const FETCH_TIMEOUT_MS = 30_000;

export const FILES = Object.freeze([
  'SKILL.md',
  'references/blocks.md',
  'references/pages.md',
  'references/workflow.md',
]);

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** The skill at `ref` of a local engine checkout: the commit, and each file's name and text. */
function checkoutFiles(checkout, ref) {
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { maxBuffer: 64 << 20 }).toString('utf8');
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`).trim();
  const listed = git('ls-tree', '-r', '--name-only', commit, `${SOURCE}/`).split('\n').filter(Boolean);
  const names = listed.map((file) => file.slice(SOURCE.length + 1)).sort();
  if (names.join('\n') !== [...FILES].sort().join('\n')) {
    throw new Error(`${SOURCE} at ${commit} has ${names.join(', ')}; update FILES in this script first`);
  }
  return { commit, texts: FILES.map((file) => [file, git('show', `${commit}:${SOURCE}/${file}`)]) };
}

async function rawFile(commit, file) {
  const url = `https://raw.githubusercontent.com/${REPOSITORY}/${commit}/${SOURCE}/${file}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

/** The skill at a full commit id of the public engine repository. */
async function githubFiles(commit) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('--github needs a full 40-character commit id');
  const texts = [];
  for (const file of FILES) texts.push([file, await rawFile(commit, file)]);
  return { commit, texts };
}

function recordOf({ commit, texts }) {
  return {
    source: `https://github.com/${REPOSITORY}/tree/${commit}/${SOURCE}`,
    commit,
    license: 'Apache-2.0',
    files: Object.fromEntries(texts.map(([file, text]) => [file, sha256(text)])),
  };
}

function write(engine) {
  rmSync(SKILL_DIR, { recursive: true, force: true });
  for (const [file, text] of engine.texts) {
    const target = path.join(SKILL_DIR, ...file.split('/'));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  writeFileSync(RECORD_FILE, `${JSON.stringify(recordOf(engine), null, 2)}\n`);
  console.log(`skill:sync: ${engine.texts.length} files of ${SOURCE} from ${engine.commit}`);
}

const localText = (file, dir) => {
  try {
    return readFileSync(path.join(dir, ...file.split('/')), 'utf8');
  } catch {
    return null;
  }
};

/** The files whose text here is not the engine's. */
export const changedFiles = ({ texts }, dir = SKILL_DIR) =>
  texts.filter(([file, text]) => localText(file, dir) !== text).map(([file]) => file);

function check(engine) {
  const changed = changedFiles(engine);
  const named = `${engine.commit} of the engine`;
  if (changed.length === 0) console.log(`skill:sync: the same text as ${named}`);
  else console.log(`skill:sync: ${changed.join(', ')} differ from ${named}; run pnpm skill:sync`);
  return changed.length === 0 ? 0 : 1;
}

/** The record of the last sync. */
export const readRecord = () => JSON.parse(readFileSync(RECORD_FILE, 'utf8'));

const USAGE = 'usage: pnpm skill:sync <engine checkout> [ref] [--check] | pnpm skill:sync --github <commit> [--check]';

async function main(args) {
  const isCheck = args.includes('--check');
  const github = args.includes('--github');
  const [first, second = 'origin/main'] = args.filter((arg) => arg !== '--check' && arg !== '--github');
  if (!first) {
    console.error(USAGE);
    return 2;
  }
  const engine = github ? await githubFiles(first) : checkoutFiles(path.resolve(first), second);
  if (isCheck) return check(engine);
  write(engine);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
