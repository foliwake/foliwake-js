// `foliwake asset fetch` (file-layer §6.3): the files a folder's pointers stand for, downloaded into the user's cache
// (checked by SHA-256), optionally also beside their pointers. Ported from the engine's src/files/local/assets.ts
// (`fetchAssets`, foliwake/foliwake), which this package cannot import. Keep them in step.
import { createReadStream, rmSync } from 'node:fs';
import { link, lstat } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable, pipeline } from 'node:stream';

import { AssetError, type FolderPointer, blobOf, listPointers } from './assets.js';
import { afterDone, endsCommand } from './file-end.js';
import { downloadBlob } from './files-api.js';
import type { FilesClient } from './files-http.js';
import { fileDigest } from './folder-scan.js';
import { onInterrupt } from './interrupt.js';
import { type BlobCache, openBlobCache, writeHashed } from './local/blob-cache.js';
import { withTemporary } from './local/folder.js';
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

/**
 * The cached file beside its pointer, by way of a temporary file in a folder of its own there, whose SHA-256 is
 * checked: a damaged or partial copy is never installed, and a destination that appeared meanwhile is never overwritten
 * (link fails). Ctrl-C removes that folder too, until it is gone.
 */
async function installBeside(cached: string, each: FolderPointer): Promise<void> {
  let release = (): void => {};
  try {
    await withTemporary(each.absolute, async (temporary) => {
      release = onInterrupt(() => rmSync(path.dirname(temporary), { recursive: true, force: true }));
      const written = await writeHashed(createReadStream(cached), temporary);
      if (written.sha256 !== each.pointer.sha256) throw new AssetError(`${each.path}: the cached copy is damaged`);
      await link(temporary, each.absolute);
    });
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
    await afterDone('the file is written beside its pointer', () => ignoreInGit(each.absolute));
    return { beside: true };
  }
  const isSame = existing.isFile() && (await isPointedFile(each));
  if (!isSame) return { beside: false, problem: `${each.path}: ${BESIDE_DIFFERS}` };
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
  const place = () => placeBeside(cache.pathOf(sha256), each);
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
