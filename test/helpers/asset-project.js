// Project folders for the tests of `foliwake asset`: linked to the fake server, inside a git working tree, with the
// user's caches in the test's own folder.
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { execFileSync, spawn } from 'node:child_process';

import { BIN, cliHome, runCli } from './cli.js';
import { SITE, TOKEN } from './fake-files-api.js';

const exists = (file) =>
  readFile(file).then(
    () => true,
    () => false,
  );

export async function writeFiles(root, files) {
  for (const [file, bytes] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), bytes);
  }
}

const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('FOLIWAKE_')));

/** Runs the command and sends it SIGINT, as Ctrl-C does, once `when` is fulfilled: how it ended, and its stderr. */
async function interruptCli(args, { cwd, env }, when) {
  const stdio = ['ignore', 'ignore', 'pipe'];
  const child = spawn(process.execPath, [BIN, ...args], { cwd, env: { ...CLEAN_ENV, ...env }, stdio });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const ended = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  try {
    await Promise.race([when, ended]);
    child.kill('SIGINT');
    return { ...(await ended), stderr };
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
  }
}

/** A home with a sign-in to `api`, and folders made in it; `cleanup()` removes all of it. */
export async function assetHome(api) {
  const home = await cliHome();
  const env = {
    ...home.env,
    CI: '',
    FOLIWAKE_SERVER: api.origin,
    FOLIWAKE_TOKEN: TOKEN,
    FOLIWAKE_CACHE_DIR: path.join(home.root, 'cache'),
  };

  /** A folder with these files, linked to the site unless `linked` is false; `git`: a real repository. */
  async function folder(files, { linked = true, git = false } = {}) {
    const cwd = await mkdtemp(path.join(home.root, 'project-'));
    const link = JSON.stringify({ server: api.origin, site: SITE, org: 'acme' });
    await writeFiles(cwd, files);
    if (git) execFileSync('git', ['init', '--quiet'], { cwd });
    else await writeFiles(cwd, { '.git/HEAD': 'ref: refs/heads/main\n' }); // git cannot read it
    if (linked) await writeFiles(cwd, { '.foliwake/connection.json': link });
    const asset = (args, more = {}) => runCli(['asset', ...args], { cwd, env: { ...env, ...more } });
    const has = (file) => exists(path.join(cwd, file));
    const text = (file) => readFile(path.join(cwd, file), 'utf8');
    const interrupt = (args, when) => interruptCli(['asset', ...args], { cwd, env }, when);
    return { cwd, asset, has, text, interrupt };
  }

  return { root: home.root, env, folder, cleanup: home.cleanup };
}
