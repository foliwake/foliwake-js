// Files that are put in their place whole or not at all, by way of a temporary file beside it that Ctrl-C removes too:
// into the user's cache, from a stream or from a file here, and from there to a place where no file is yet.
import { rmSync } from 'node:fs';
import { link, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { type Readable, Transform, pipeline } from 'node:stream';

import { cloneOrCopy } from './clone-file.js';
import type { FilesClient } from './files-http.js';
import { fileDigest } from './folder-scan.js';
import { onInterrupt } from './interrupt.js';
import { type BlobCache, writeHashed } from './local/blob-cache.js';
import { withTemporary } from './local/folder.js';

/** A stored file: its SHA-256 and its size. */
export interface StoredFile {
  sha256: string;
  bytes: number;
}

/** The bytes are not those of the stored file; nothing of them was kept. */
export class OtherBytes extends Error {}

/** The stream as it is, with its progress told. */
export function toldAsItComes(client: FilesClient, { file, total }: { file: string; total: number }, body: Readable) {
  let done = 0;
  client.onTransfer?.({ state: 'receiving', file, done, total });
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, next) {
      done += chunk.byteLength;
      client.onTransfer?.({ state: 'receiving', file, done, total });
      next(null, chunk);
    },
  });
  return pipeline(body, tap, () => undefined); // a failure of either side ends the other, and its reader hears of it
}

/** Runs `write` with a temporary file beside `target`; Ctrl-C removes its folder too, until it is gone. */
async function withRemoved<T>(target: string, write: (temporary: string) => Promise<T>): Promise<T> {
  let release = (): void => {};
  try {
    return await withTemporary(target, (temporary) => {
      release = onInterrupt(() => rmSync(path.dirname(temporary), { recursive: true, force: true }));
      return write(temporary);
    });
  } finally {
    release();
  }
}

type Writer = (temporary: string) => Promise<{ sha256: string; size: number }>;

/** Has `write` fill the file's place in the cache; throws OtherBytes, keeping nothing, when it is another file. */
async function enter(cache: BlobCache, { sha256, bytes }: StoredFile, write: Writer): Promise<void> {
  const target = cache.pathOf(sha256);
  await mkdir(path.dirname(target), { recursive: true });
  await withRemoved(target, async (temporary) => {
    const written = await write(temporary);
    if (written.sha256 !== sha256 || written.size !== bytes) {
      throw new OtherBytes(`the downloaded file is not ${sha256} of ${bytes} bytes; nothing was kept`);
    }
    await rename(temporary, target);
  });
}

/** Writes the stream into the cache as this file. */
export const receiveIntoCache = (cache: BlobCache, file: StoredFile, body: Readable): Promise<void> =>
  enter(cache, file, (temporary) => writeHashed(body, temporary));

/** Puts the file at `source` into the cache as this file (clone-file.ts). */
export const copyIntoCache = (cache: BlobCache, file: StoredFile, source: string): Promise<void> =>
  enter(cache, file, async (temporary) => {
    await cloneOrCopy(source, temporary);
    return fileDigest(temporary);
  });

/** Whether both names are of one file: by a hard link, an edit of the one would change the other. */
async function isOneFile(a: string, b: string): Promise<boolean> {
  const [one, other] = await Promise.all([a, b].map((name) => stat(name, { bigint: true })));
  return one!.dev === other!.dev && one!.ino === other!.ino;
}

/** Replaces the file of the cache by a copy when it is the one at `source` too, by a hard link. */
export async function keepApart(cache: BlobCache, file: StoredFile, source: string): Promise<void> {
  if (await isOneFile(source, cache.pathOf(file.sha256))) await copyIntoCache(cache, file, source);
}

/**
 * Puts the bytes of `source` at the new file `target` (clone-file.ts); false, and no file, when they do not have the
 * SHA-256. A destination that appeared meanwhile is never overwritten (link fails with EEXIST).
 */
export function installCopy(target: string, source: string, { sha256 }: { sha256: string }): Promise<boolean> {
  return withRemoved(target, async (temporary) => {
    await cloneOrCopy(source, temporary);
    if ((await fileDigest(temporary)).sha256 !== sha256) return false;
    await link(temporary, target);
    return true;
  });
}
