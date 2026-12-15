// Project folders for the tests of `foliwake asset`: linked to the fake server, inside a git working tree, with the
// user's caches in the test's own folder.
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { cliHome, runCli } from './cli.js';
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

  /** A folder with these files, linked to the site unless `linked` is false. */
  async function folder(files, { linked = true } = {}) {
    const cwd = await mkdtemp(path.join(home.root, 'project-'));
    const link = JSON.stringify({ server: api.origin, site: SITE, org: 'acme' });
    await writeFiles(cwd, { '.git/HEAD': 'ref: refs/heads/main\n', ...files });
    if (linked) await writeFiles(cwd, { '.foliwake/connection.json': link });
    const asset = (args, more = {}) => runCli(['asset', ...args], { cwd, env: { ...env, ...more } });
    const has = (file) => exists(path.join(cwd, file));
    const text = (file) => readFile(path.join(cwd, file), 'utf8');
    return { cwd, asset, has, text };
  }

  return { root: home.root, env, folder, cleanup: home.cleanup };
}
