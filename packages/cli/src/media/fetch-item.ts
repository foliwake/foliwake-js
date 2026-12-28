// `foliwake asset fetch --item <name>`: the file of an item's current version, checked by its SHA-256, in the user's
// cache and as a new file here. The cache is where `foliwake dev` reads the linked files that it does not download by
// itself, and it names this command for them; so the file enters the cache also when it is here already.
import { lstat } from 'node:fs/promises';
import path from 'node:path';

import { afterDone } from '../files/file-end.js';
import type { FilesClient } from '../files/files-http.js';
import { fileDigest } from '../files/folder-scan.js';
import { OtherBytes, copyIntoCache, installCopy, receiveIntoCache, toldAsItComes } from '../files/install-new.js';
import { type BlobCache, openBlobCache } from '../files/local/blob-cache.js';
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
  /** Whether it was written now; false when the same file was there. */
  written: boolean;
}

type Version = MediaItem['versions'][number];

/** `manuals/engine` with a PDF: `engine.pdf`. What the server says is used only as far as it can be such a name. */
function fileNameOf({ path: name }: MediaItem, version: Version): string {
  if (!isItemPath(name)) throw new ItemError('The server gave the item a name that no file can have: use --to <file>.');
  return path.posix.basename(fileFor(name, originalOf(`file.${shownExt(version)}`)));
}

const isThere = (file: string): ItemError =>
  new ItemError(`${file} is there already, and nothing is written over it. Name another place with --to <file>.`);

/** Whether the file of the version is at this place already; throws when another one is, or none can be put there. */
async function isHere(file: string, { sha256, bytes }: Version): Promise<boolean> {
  const found = await lstat(file).catch(() => null);
  if (found !== null) {
    const isSame = found.isFile() && found.size === bytes && (await fileDigest(file)).sha256 === sha256;
    if (!isSame) throw isThere(file);
    return true;
  }
  const folder = path.dirname(file);
  const isFolder = (await lstat(path.join(folder, '.')).catch(() => null))?.isDirectory() ?? false;
  if (!isFolder) throw new ItemError(`${folder} is not a folder here.`);
  return false;
}

/** Downloads the version into the cache. */
async function download(
  files: FilesClient,
  cache: BlobCache,
  { id, path: named }: MediaItem,
  version: Version,
  file: string,
) {
  const { n, bytes } = version;
  const body = toldAsItComes(files, { file, total: bytes }, await versionFile(files, { id, version: n }));
  await receiveIntoCache(cache, version, body).catch((error: unknown) => {
    if (!(error instanceof OtherBytes)) throw error;
    throw new ItemError(`The server sent other bytes than ${named} has; nothing was kept.`);
  });
}

/** Puts a copy of the file that is here already into the cache. */
async function keep(cache: BlobCache, file: string, version: Version): Promise<void> {
  await copyIntoCache(cache, version, file).catch((error: unknown) => {
    throw error instanceof OtherBytes ? new ItemError(`${file} changed as it was read: run the command again.`) : error;
  });
}

/** Puts a copy of the cached file at its place. */
async function place(cached: string, file: string, version: Version): Promise<void> {
  const isWhole = await installCopy(file, cached, version).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EEXIST' ? isThere(file) : error;
  });
  if (!isWhole)
    throw new ItemError(`The copy of ${file} in the cache was changed as it was read: run the command again.`);
}

/**
 * Brings the file of the item's current version into the cache and to `to`, by default its name in the folder the
 * command runs in. It is downloaded only when it is at neither place.
 */
export async function fetchItem({ core, site, files }: Catalog, name: string, to?: string): Promise<FetchedItem> {
  const item = await readOnce(() => core.media.get({ site, item: name }));
  const { path: named, kind, current } = item;
  const version = item.versions.find(({ n }) => n === current)!;
  const { sha256, bytes } = version;
  const file = to ?? fileNameOf(item, version);
  const isPlaced = await isHere(file, version);
  const cache = openBlobCache();
  const isCached = await cache.verified(sha256, bytes);
  if (!isCached && isPlaced) await keep(cache, file, version);
  if (!isCached && !isPlaced) await download(files, cache, item, version, file);
  if (!isPlaced) await afterDone('the file is in the cache now', () => place(cache.pathOf(sha256), file, version));
  return { item: named, kind, version: current, sha256, bytes, file, written: !isPlaced };
}
