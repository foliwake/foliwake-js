// `foliwake asset fetch` (file-layer §6.3): the files a folder's pointers stand for, downloaded into the user's cache
// (checked by SHA-256), optionally also beside their pointers. Ported from the engine's src/files/local/assets.ts
// (`fetchAssets`, foliwake/foliwake), which this package cannot import. Keep them in step.
import { randomUUID } from 'node:crypto';
import { constants, rmSync } from 'node:fs';
import { copyFile, link, lstat, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable, pipeline } from 'node:stream';

import { type FolderPointer, blobOf, folderPointers } from './assets.js';
import { downloadBlob } from './files-api.js';
import type { FilesClient } from './files-http.js';
import { fileDigest } from './folder-scan.js';
import { onInterrupt } from './interrupt.js';
import { type BlobCache, openBlobCache } from './local/blob-cache.js';
import { folderFiles } from './local/folder.js';
import { ignoreInGit } from './local/pointer-files.js';
import { AssetError, refuseLink } from './project-boundary.js';

/** What `asset fetch` did with one pointer. */
export interface FetchedAsset {
  path: string;
  /** Downloaded now, or already in the cache. */
  downloaded: boolean;
  /** Written beside the pointer (with `--beside`). */
  beside: boolean;
}

export interface FetchOptions {
  beside: boolean;
  /** Only the pointer of this file (its path without `.ptr`). */
  only?: string | undefined;
}

const BESIDE_DIFFERS = 'a different file is already there; it was left as it is';

/** The stream as it is, with its progress told. */
function counted(client: FilesClient, each: FolderPointer, body: Readable): Readable {
  const total = each.pointer.bytes;
  let done = 0;
  client.onTransfer?.({ state: 'receiving', file: each.path, done, total });
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, next) {
      done += chunk.byteLength;
      client.onTransfer?.({ state: 'receiving', file: each.path, done, total });
      next(null, chunk);
    },
  });
  return pipeline(body, tap, () => undefined); // a failure of either side ends the other, and its reader hears of it
}

async function download(client: FilesClient, cache: BlobCache, each: FolderPointer): Promise<void> {
  const body = await downloadBlob(client, blobOf(each));
  await cache.put(each.pointer.sha256, each.pointer.bytes, counted(client, each, body));
}

const temporaryBeside = (file: string): string =>
  path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);

/** Copies `from` to the new file `temp`; a file of that name that is there already is somebody else's and stays. */
async function copyToNew(from: string, temp: string): Promise<void> {
  try {
    await copyFile(from, temp, constants.COPYFILE_EXCL);
  } catch (error) {
    const isTaken = (error as NodeJS.ErrnoException).code === 'EEXIST';
    if (!isTaken) await rm(temp, { force: true });
    throw error;
  }
}

/** Links the checked copy into place: a destination that appeared meanwhile is never overwritten (link fails). */
async function linkChecked(temp: string, each: FolderPointer): Promise<void> {
  try {
    const { sha256 } = await fileDigest(temp);
    if (sha256 !== each.pointer.sha256) throw new AssetError(`${each.path}: the cached copy is damaged`);
    await link(temp, each.absolute);
  } finally {
    await rm(temp, { force: true });
  }
}

/**
 * The cached file beside its pointer, by way of a temporary file in the same folder, whose SHA-256 is checked: a
 * damaged or partial copy is never installed. Ctrl-C removes the temporary file too (its name is ours alone).
 */
export async function installBeside(
  cached: string,
  each: FolderPointer,
  temp: string = temporaryBeside(each.absolute),
): Promise<void> {
  const release = onInterrupt(() => rmSync(temp, { force: true }));
  try {
    await copyToNew(cached, temp);
    await linkChecked(temp, each);
  } finally {
    release();
  }
}

async function isPointedFile(each: FolderPointer): Promise<boolean> {
  return (await fileDigest(each.absolute)).sha256 === each.pointer.sha256;
}

// The real file beside the pointer: installed when none is there; an existing one is only compared.
async function placeBeside(cached: string, each: FolderPointer): Promise<{ beside: boolean; problem?: string }> {
  const existing = await lstat(each.absolute).catch(() => null);
  if (existing === null) {
    await installBeside(cached, each);
    await ignoreInGit(each.absolute);
    return { beside: true };
  }
  const isSame = existing.isFile() && (await isPointedFile(each));
  if (!isSame) return { beside: false, problem: `${each.path}: ${BESIDE_DIFFERS}` };
  await ignoreInGit(each.absolute); // an earlier fetch may have stopped before its ignore rule
  return { beside: false };
}

/** Downloads every pointer's bytes of the folder (or of `only`) into the user's cache; `beside`: also beside it. */
export async function fetchAssets(client: FilesClient, root: string, { beside, only }: FetchOptions) {
  await refuseLink(root);
  const { pointers, problems } = await folderPointers(await folderFiles(root));
  const isWanted = (each: FolderPointer) => only === undefined || path.resolve(each.absolute) === path.resolve(only);
  const cache = openBlobCache();
  const fetched: FetchedAsset[] = [];
  for (const each of pointers.filter(isWanted)) {
    const { sha256, bytes } = each.pointer;
    const isKnown = await cache.verified(sha256, bytes);
    if (!isKnown) await download(client, cache, each);
    const placed = beside ? await placeBeside(cache.pathOf(sha256), each) : { beside: false };
    if (placed.problem) problems.push(placed.problem);
    fetched.push({ path: each.path, downloaded: !isKnown, beside: placed.beside });
  }
  if (only !== undefined && fetched.length === 0) problems.push(`${only}: no pointer stands for it`);
  return { fetched, problems };
}
