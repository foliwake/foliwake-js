// Two sites for the tests of `foliwake asset export` and `import`: the one the pictures come from and an empty one,
// each a fake server of its own, and the folder between them.
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import { assetHome } from './asset-project.js';
import { sha256Of, startFilesApi } from './fake-files-api.js';

/** Bytes of a picture, as far as this client looks at them. */
export const picture = (seed, size = 500) => {
  const text = Buffer.from(`${seed}`);
  return Buffer.concat([Buffer.from('\x89PNG', 'latin1'), Buffer.alloc(size, text), text]);
};

async function startSite() {
  const api = await startFilesApi();
  const home = await assetHome(api);
  const project = await home.folder({});

  return {
    api,
    run: project.asset,
    interrupt: project.interrupt,
    root: home.root,
    reset() {
      api.reset();
      api.state.catalog.pageMax = 200;
    },
    env: home.env,
    get catalog() {
      return api.state.catalog;
    },
    /** An item with a version for each file, stored; pictures, unless `format` says another `{ ext, original? }`. */
    put(name, pictures, { format = { ext: 'png' }, ...words } = {}) {
      const files = pictures.map((bytes) => ({ sha256: sha256Of(bytes), ...format, bytes: bytes.length }));
      for (const [at, { sha256, ext }] of files.entries()) api.state.stored.set(`${sha256}.${ext}`, pictures[at]);
      this.catalog.put(name, files, { aliases: words.aliases });
      const item = this.catalog.items.at(-1);
      Object.assign(item, { title: words.title ?? name, alt: words.alt ?? null, tags: words.tags ?? [] });
      return item;
    },
    /** How many requests began with the text. */
    asked: (text) => api.state.requests.filter((request) => request.startsWith(text)).length,
    async close() {
      await api.close();
      await home.cleanup();
    },
  };
}

export async function twoSites() {
  const [from, to] = [await startSite(), await startSite()];
  return {
    from,
    to,
    reset: () => [from, to].forEach((site) => site.reset()),
    /** A folder that is not there yet. */
    newFolder: async () => path.join(await mkdtemp(path.join(from.root, 'export-')), 'pictures'),
    close: () => Promise.all([from.close(), to.close()]),
  };
}

/** What a catalog has, without what a copy cannot keep: ids, times, authors and revisions. */
export const contentOf = ({ catalog }) =>
  Object.fromEntries(
    catalog.items.map(({ path: name, kind, title, alt, tags, aliases, versions, current }) => [
      name,
      {
        kind,
        title,
        alt,
        tags,
        formerNames: [...aliases].sort(),
        versions: versions.map(({ sha256, ext, original }) => `${sha256}.${ext} ${original ?? ''}`.trim()),
        shows: versions.find(({ n }) => n === current).sha256,
      },
    ]),
  );

export const listOf = async (folder) => JSON.parse(await readFile(path.join(folder, '_media.json'), 'utf8'));

/** Every path below the folder, hidden ones too, sorted. */
export async function filesIn(folder) {
  const all = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = all.filter((entry) => !entry.isDirectory());
  return files.map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name))).sort();
}

/** Lets `count` requests of the site through and holds all that follow; `reached` is fulfilled at the first of these. */
export function holdAfter(site, count) {
  let seen = 0;
  let reach;
  const reached = new Promise((resolve) => (reach = resolve));
  site.api.state.intercept = () => {
    seen += 1;
    if (seen <= count) return undefined;
    reach();
    return 'hold';
  };
  return reached;
}
