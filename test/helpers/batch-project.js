// A linked project with draft pictures for the tests of `foliwake asset send`, run as the engine's own command, so that
// the working files are read (fixtures/engine-cli.mjs): nothing names a picture there unless a test says so.
import { spawn } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assetHome } from './asset-project.js';
import { BIN, runCli } from './cli.js';
import { sha256Of, startFilesApi } from './fake-files-api.js';

const ENGINE_BIN = fileURLToPath(new URL('../fixtures/engine-cli.mjs', import.meta.url));
const AS_TERMINAL = new URL('../fixtures/as-terminal.mjs', import.meta.url).href;
export const DRAFTS = '.foliwake/drafts';
export const LIST = 'batch.json';

export const fileOf = (bytes, ext = 'png') => ({ sha256: sha256Of(bytes), ext });

export async function batchSite() {
  const api = await startFilesApi();
  const home = await assetHome(api);

  /** A project with these drafts, by name. */
  async function project(drafts) {
    const files = Object.entries(drafts).map(([name, bytes]) => [`${DRAFTS}/${name}.png`, bytes]);
    const folder = await home.folder(Object.fromEntries(files));
    const at = (file) => path.join(folder.cwd, file);
    const draftAt = (name) => at(`${DRAFTS}/${name}.png`);
    /** What the working files name, as fixtures/engine-cli.mjs takes it; null: no engine on this computer. */
    let named = {};
    const envNow = () => ({ ...home.env, FAKE_NAMED: JSON.stringify(named) });

    const send = (...args) =>
      named === null
        ? folder.asset(['send', ...args])
        : runCli(['asset', 'send', ...args], { cwd: folder.cwd, env: envNow(), bin: ENGINE_BIN });
    /** Starts `foliwake asset <args>`, which goes on until it is ended; the caller ends it. */
    const begin = (...args) => {
      const bin = named === null ? BIN : ENGINE_BIN;
      return spawn(process.execPath, [bin, 'asset', ...args], { cwd: folder.cwd, env: cleanEnv(envNow()) });
    };
    const digest = async () => sha256Of(await readFile(at(LIST)));

    return {
      cwd: folder.cwd,
      asset: folder.asset,
      has: folder.has,
      interrupt: folder.interrupt,
      send,
      begin,
      digest,
      work: (names) => (named = names),
      write: (name, bytes) => writeFile(draftAt(name), bytes),
      remove: (name) => rm(draftAt(name)),
      list: async () => JSON.parse(await readFile(at(LIST), 'utf8')),
      writeList: (value) => writeFile(at(LIST), typeof value === 'string' ? value : JSON.stringify(value)),
      save: (...names) => send(...names, '--save', LIST),
      check: (...more) => send('--list', LIST, '--dry-run', '--json', ...more),
      approve: async (...more) => send('--list', LIST, '--approved', await digest(), '--json', ...more),
      /** Runs the second step in what it takes for a terminal and types `key` at the question. */
      typing: (key) => typeInto(['asset', 'send', '--list', LIST], { cwd: folder.cwd, env: envNow() }, key),
    };
  }

  return {
    api,
    project,
    reset: () => api.reset(),
    get catalog() {
      return api.state.catalog;
    },
    /** The changes and uploads that reached the server. */
    writes: () => api.state.requests.filter((request) => !request.startsWith('GET ')),
    /** Runs `act` before the nth call of a procedure is answered. */
    at(procedure, nth, act) {
      let seen = 0;
      api.state.catalog.intercept = (name, input) =>
        name === procedure && (seen += 1) === nth ? act(input) : undefined;
    },
    async close() {
      await api.close();
      await home.cleanup();
    },
  };
}

/** The environment of a command: nothing of the person who runs the tests. */
function cleanEnv(env) {
  const clean = Object.entries(process.env).filter(([name]) => !name.startsWith('FOLIWAKE_'));
  return { ...Object.fromEntries(clean), NO_COLOR: '1', ...env };
}

/** Runs a command in what it takes for a terminal and types `key` at the question that has these words. */
export function typeInto(args, { cwd, env }, key, question = 'to site', bin = ENGINE_BIN) {
  const command = ['--import', AS_TERMINAL, bin, ...args];
  const child = spawn(process.execPath, command, { cwd, env: cleanEnv(env) });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  let [stdout, stderr, isAsked] = ['', '', false];
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    if (isAsked || !stdout.includes(question)) return;
    isAsked = true;
    // A pipe that is left open would keep the command from ending.
    child.stdin.end(key);
  });
  return new Promise((resolve) =>
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    }),
  );
}
