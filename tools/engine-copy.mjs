// Modules of the engine that a package has as copies, for the tools that make them (asset-files-sync.mjs,
// video-check-sync.mjs, svg-check-sync.mjs): the files, and a record of the engine commit, its licence, the changes made
// here and the SHA-256 of every file at that commit.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { rewritten, sha256 } from './indexed-file-sync.mjs';

/**
 * One set of copied modules. `name`: that of the tool; `source`: the folder in the engine; `dir`: the folder here,
 * which holds nothing else; `record`: the file of the record; `rewrites`: the only differences from the engine's files;
 * `excerpts`: by module, what gives the part of its text that is taken, for a module that is not taken whole.
 */
export function engineCopy({ name, source, dir: ownDir, record, modules, rewrites, excerpts = {} }) {
  const textHere = (file, text) => rewritten(file, text, rewrites);

  /** The engine's texts at `ref`: the commit, and each module's name and text. */
  function engineFiles(checkout, ref) {
    const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { maxBuffer: 64 << 20 }).toString('utf8');
    const commit = git('rev-parse', '--verify', `${ref}^{commit}`).trim();
    const takenOf = (file, text) => excerpts[file]?.(text) ?? text;
    return { commit, texts: modules.map((file) => [file, takenOf(file, git('show', `${commit}:${source}/${file}`))]) };
  }

  const recordOf = ({ commit, texts }) => ({
    source: `https://github.com/foliwake/foliwake/tree/${commit}/${source}`,
    commit,
    license: 'Apache-2.0',
    changes: rewrites,
    ...(Object.keys(excerpts).length === 0 ? {} : { excerpts: Object.keys(excerpts) }),
    modules: Object.fromEntries(texts.map(([file, text]) => [file, sha256(text)])),
  });

  function write(engine) {
    rmSync(ownDir, { recursive: true, force: true });
    mkdirSync(ownDir, { recursive: true });
    for (const [file, text] of engine.texts) {
      const place = path.join(ownDir, file);
      mkdirSync(path.dirname(place), { recursive: true });
      writeFileSync(place, textHere(file, text));
    }
    writeFileSync(record, `${JSON.stringify(recordOf(engine), null, 2)}\n`);
    console.log(`${name}: ${engine.texts.length} modules from ${engine.commit}`);
  }

  /** The modules whose text here is not the engine's. */
  const changedModules = ({ texts }, dir = ownDir) =>
    texts
      .filter(([file, text]) => readFileSync(path.join(dir, file), 'utf8') !== textHere(file, text))
      .map(([file]) => file);

  function check(engine) {
    const changed = changedModules(engine);
    const named = `${engine.commit} of the engine`;
    if (changed.length === 0) console.log(`${name}: the same text as ${named}`);
    else console.log(`${name}: ${changed.join(', ')} differ from ${named}; run pnpm ${name}:sync`);
    return changed.length === 0 ? 0 : 1;
  }

  /** The record of the last sync. */
  const readRecord = () => JSON.parse(readFileSync(record, 'utf8'));

  /** The command line of the tool; its exit status. */
  function main(args) {
    const isCheck = args.includes('--check');
    const [checkout, ref = 'origin/main'] = args.filter((arg) => arg !== '--check');
    if (!checkout) {
      console.error(`usage: node tools/${name}-sync.mjs <engine checkout> [ref] [--check]`);
      return 2;
    }
    const engine = engineFiles(path.resolve(checkout), ref);
    if (isCheck) return check(engine);
    write(engine);
    return 0;
  }

  return { changedModules, readRecord, main };
}
