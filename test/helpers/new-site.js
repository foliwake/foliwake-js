// Projects and a fake server for the tests of `connect --create` and `site create` with the settings of the project
// (foliwake.config.json). The server keeps the entry of the site it creates, as `sites.get` and `sites.update` see it.
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach } from 'node:test';

import * as answers from '../fixtures/cli-answers.js';
import { cliHome, runCli } from './cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './fake-core-server.js';

export const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
export const RULES = [{ match: 'index.md', path: '/' }, { match: '{page}.md', path: '/notes/{page}' }];
export const contentSource = (extra = {}) => ({
  id: 'content',
  plugin: 'local-markdown',
  owns: ['/'],
  settings: { root: './content' },
  ...extra,
});

/** The entry a server gives a new site (the fields an organisation admin sees). */
export const createdEntry = (id) => ({
  id,
  org: 'acme-org',
  sources: [
    { id: 'content', displayName: 'Project pages', plugin: 'cli-push', owns: ['/'], settings: { root: 'pushed' } },
  ],
  previewTokenEnv: 'X__PREVIEW_TOKEN',
});

let home;

/** The fake server and what it keeps: the entry of the site it created last, and the refusal of updates, if any. */
export const newSite = { fake: null, env: null, entry: null, refuseUpdate: null };

const created = (id) => ({ ...answers.siteCreateResult, site: id });
before(async () => {
  const handlers = {
    'sites.list': () => answers.sitesList,
    'sites.create': ({ site }) => {
      newSite.entry = createdEntry(site);
      return { ...answers.operation('create', null, 'queued'), site };
    },
    'operations.wait': ({ site }) => ({ ...answers.operation('create', created(site)), site }),
    'sites.get': ({ site }) => ({
      site,
      org: 'acme-org',
      revision: 7,
      updatedAt: '2026-12-15T00:00:00Z',
      entry: newSite.entry,
      serverFields: 'hidden',
    }),
    'sites.update': (input) => {
      if (newSite.refuseUpdate) throw { coreError: newSite.refuseUpdate };
      newSite.entry = input.entry;
      return { site: input.site, revision: 8 };
    },
  };
  newSite.fake = await startFakeCoreServer({ handlers });
  home = await cliHome();
  newSite.env = { ...home.env, FOLIWAKE_SERVER: newSite.fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
});
beforeEach(() => {
  newSite.entry = null;
  newSite.refuseUpdate = null;
});
after(async () => {
  await newSite.fake?.close();
  await home?.cleanup();
});

/** A project with one commit; `config`: foliwake.config.json as text or as sites; `files`: more files by path. */
export async function project(name, config, files = {}) {
  const cwd = path.join(home.root, name);
  await mkdir(path.join(cwd, 'content'), { recursive: true });
  await writeFile(path.join(cwd, 'content', 'index.md'), '---\nid: home\n---\n\n# Home\n');
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
    await writeFile(path.join(cwd, file), text);
  }
  const text = typeof config === 'string' ? config : JSON.stringify({ version: 1, sites: config });
  await writeFile(path.join(cwd, 'foliwake.config.json'), text);
  const git = (args) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_IDENTITY } });
  git(['init', '--quiet', '--initial-branch', 'main']);
  git(['add', '.']);
  git(['commit', '--quiet', '-m', 'first']);
  return cwd;
}

export const site = (id, extra) => ({ id, code: { root: '.' }, ...extra });
export const updates = (id) => newSite.fake.rpcCalls('sites.update').filter((call) => call.input.site === id);
export const creations = (id) => newSite.fake.rpcCalls('sites.create').filter((call) => call.input.site === id);
export const connect = (cwd, id, ...flags) => runCli(['connect', '--create', id, ...flags], { env: newSite.env, cwd });
