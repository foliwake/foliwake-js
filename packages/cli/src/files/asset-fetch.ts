// `foliwake asset fetch` (file-layer §6.3): the files a folder's pointers stand for, downloaded into the user's cache
// (checked by SHA-256), optionally also beside their pointers. Ported from the engine's src/files/local/assets.ts
// (`fetchAssets`, foliwake/foliwake), which this package cannot import. Keep them in step.
import { lstat } from 'node:fs/promises';
import path from 'node:path';

import { AssetError, type FolderPointer, blobOf, listPointers } from './assets.js';
import { afterDone, endsCommand } from './file-end.js';
import { downloadBlob } from './files-api.js';
import type { FilesClient } from './files-http.js';
import { fileDigest } from './folder-scan.js';
import { installCopy, keepApart, receiveIntoCache, toldAsItComes } from './install-new.js';
import { type BlobCache, openBlobCache } from './local/blob-cache.js';
import { ignoreInGit } from './local/pointer-files.js';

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
  /** Told the file that is worked on now, for the text of a failure. */
  onFile?: (file: string) => void;
}

const BESIDE_DIFFERS = 'a different file is already there; it was left as it is';

async function download(client: FilesClient, cache: BlobCache, each: FolderPointer): Promise<void> {
  const body = await downloadBlob(client, blobOf(each));
  const told = toldAsItComes(client, { file: each.path, total: each.pointer.bytes }, body);
  await receiveIntoCache(cache, each.pointer, told);
}

/** The cached file beside its pointer; a damaged copy is never installed. */
async function installBeside(cached: string, { path: file, absolute, pointer }: FolderPointer): Promise<void> {
  const isWhole = await installCopy(absolute, cached, pointer);
  if (!isWhole) throw new AssetError(`${file}: the cached copy is damaged`);
}

async function isPointedFile(each: FolderPointer): Promise<boolean> {
  return (await fileDigest(each.absolute)).sha256 === each.pointer.sha256;
}

// The real file beside the pointer: installed when none is there; an existing one is only compared, and never the one
// of the cache by another name.
async function placeBeside(cache: BlobCache, each: FolderPointer): Promise<{ beside: boolean; problem?: string }> {
  const existing = await lstat(each.absolute).catch(() => null);
  if (existing === null) {
    await installBeside(cache.pathOf(each.pointer.sha256), each);
    await afterDone('the file is written beside its pointer', () => ignoreInGit(each.absolute));
    return { beside: true };
  }
  const isSame = existing.isFile() && (await isPointedFile(each));
  if (!isSame) return { beside: false, problem: `${each.path}: ${BESIDE_DIFFERS}` };
  await keepApart(cache, each.pointer, each.absolute);
  await ignoreInGit(each.absolute); // an earlier fetch may have stopped before its ignore rule
  return { beside: false };
}

/** A file that could not be fetched; the others go on. */
export interface FailedFetch {
  path: string;
  error: unknown;
}

/** What `asset fetch` did with the pointers of a folder. */
export interface AssetFetch {
  fetched: FetchedAsset[];
  problems: string[];
  failed: FailedFetch[];
  /** The files whose turn did not come, when a failure ended the command. */
  notTried?: string[];
}

export const emptyFetch = (): AssetFetch => ({ fetched: [], problems: [], failed: [] });

const NOT_PLACED: { beside: boolean; problem?: string } = { beside: false };

async function fetchOne(client: FilesClient, cache: BlobCache, each: FolderPointer, beside: boolean) {
  const { sha256, bytes } = each.pointer;
  const isKnown = await cache.verified(sha256, bytes);
  if (!isKnown) await download(client, cache, each);
  const place = () => placeBeside(cache, each);
  const placed = beside ? await (isKnown ? place() : afterDone('the file is in the cache now', place)) : NOT_PLACED;
  return { one: { path: each.path, downloaded: !isKnown, beside: placed.beside }, problem: placed.problem };
}

/**
 * Downloads every pointer's bytes of the folder (or of `only`) into the user's cache; `beside`: also beside it.
 * `report` is filled as the work goes, so it is true also when this throws.
 */
export async function fetchAssets(
  client: FilesClient,
  root: string,
  options: FetchOptions,
  report: AssetFetch = emptyFetch(),
): Promise<AssetFetch> {
  const { beside, only, onFile } = options;
  const { pointers, problems } = await listPointers(root);
  report.problems.push(...problems);
  const isWanted = (each: FolderPointer) => only === undefined || path.resolve(each.absolute) === path.resolve(only);
  const wanted = pointers.filter(isWanted);
  const cache = openBlobCache();
  for (const [index, each] of wanted.entries()) {
    onFile?.(each.path);
    try {
      const { one, problem } = await fetchOne(client, cache, each, beside);
      if (problem) report.problems.push(problem);
      report.fetched.push(one);
    } catch (error) {
      if (endsCommand(error)) {
        report.notTried = wanted.slice(index + 1).map(({ path: left }) => left);
        throw error;
      }
      report.failed.push({ path: each.path, error });
    }
  }
  if (only !== undefined && wanted.length === 0) report.problems.push(`${only}: no pointer stands for it`);
  return report;
}
