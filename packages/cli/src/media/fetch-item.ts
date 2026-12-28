// `foliwake asset fetch --item <name>`: the file of an item's current version as a new file here, checked by its
// SHA-256.
import { lstat } from 'node:fs/promises';
import path from 'node:path';

import { installNew, toldAsItComes } from '../files/install-new.js';
import { type Catalog, ItemError, type MediaItem } from './add-item.js';
import { fileFor } from './export-list.js';
import { originalOf, shownExt } from './item-kinds.js';
import { isItemPath } from './names.js';
import { readOnce } from './requests.js';
import { versionFile } from './version-file.js';

/** What was downloaded, and where it is now. */
export interface FetchedItem {
  item: string;
  kind: string;
  version: number;
  sha256: string;
  bytes: number;
  file: string;
}

/** `manuals/engine` with a PDF: `engine.pdf`. What the server says is used only as far as it can be such a name. */
function fileNameOf({ path: name }: MediaItem, version: MediaItem['versions'][number]): string {
  if (!isItemPath(name)) throw new ItemError('The server gave the item a name that no file can have: use --to <file>.');
  return path.posix.basename(fileFor(name, originalOf(`file.${shownExt(version)}`)));
}

const isThere = (file: string): ItemError =>
  new ItemError(`${file} is there already, and nothing is written over it. Name another place with --to <file>.`);

async function requireFree(file: string): Promise<void> {
  if ((await lstat(file).catch(() => null)) !== null) throw isThere(file);
  const folder = path.dirname(file);
  const isFolder = (await lstat(path.join(folder, '.')).catch(() => null))?.isDirectory() ?? false;
  if (!isFolder) throw new ItemError(`${folder} is not a folder here.`);
}

/** Downloads the file of the item's current version to `to`, by default its name in the folder the command runs in. */
export async function fetchItem({ core, site, files }: Catalog, name: string, to?: string): Promise<FetchedItem> {
  const item = await readOnce(() => core.media.get({ site, item: name }));
  const { id, path: named, kind, current } = item;
  const version = item.versions.find(({ n }) => n === current)!;
  const { sha256, bytes } = version;
  const file = to ?? fileNameOf(item, version);
  await requireFree(file);
  const body = toldAsItComes(files, { file, total: bytes }, await versionFile(files, { id, version: current }));
  const isWhole = await installNew(file, body, version).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EEXIST' ? isThere(file) : error;
  });
  if (!isWhole) throw new ItemError(`The server sent other bytes than ${named} has; nothing was kept.`);
  return { item: named, kind, version: current, sha256, bytes, file };
}
