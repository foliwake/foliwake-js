// Files of an export folder, read as what they are: regular files below the folder, reached by no link, of a size that
// is known before anything is read.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, lstat, open } from 'node:fs/promises';
import path from 'node:path';

import { ExportError } from './export-list.js';

export const infoOf = (file: string) =>
  lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });

/** Windows has neither flag; there the look before the open decides. */
const FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** Throws unless every folder between `root` and `file` is one of its own, or not there. */
async function refuseLinks(root: string, file: string): Promise<void> {
  let parent = root;
  for (const segment of file.split('/').slice(0, -1)) {
    parent = path.join(parent, segment);
    const info = await infoOf(parent);
    if (info === null) return;
    if (!info.isDirectory()) throw new ExportError(`${file}: a link or a file stands where its folder should be.`);
  }
}

/** Runs `read` on the file `file` of the folder and its size; null when it is not there. */
async function withFile<T>(root: string, file: string, read: (handle: FileHandle, size: number) => Promise<T>) {
  await refuseLinks(root, file);
  const place = path.join(root, file);
  const info = await infoOf(place);
  if (info === null) return null;
  const refusal = new ExportError(`${file} is no regular file.`);
  if (!info.isFile()) throw refusal;
  const handle = await open(place, FLAGS);
  try {
    const now = await handle.stat();
    if (!now.isFile()) throw refusal;
    return await read(handle, now.size);
  } finally {
    await handle.close();
  }
}

/** The bytes of a file of at most `max` bytes; null when there is none. */
export const bytesIn = (root: string, file: string, max: number): Promise<Buffer | null> =>
  withFile(root, file, async (handle, size) => {
    if (size > max) throw new ExportError(`${file} has ${size} bytes; at most ${max} are read.`);
    const bytes = Buffer.alloc(size);
    let at = 0;
    while (at < size) {
      const { bytesRead } = await handle.read(bytes, at, size - at, at);
      if (bytesRead === 0) throw new ExportError(`${file} changed while it was read.`);
      at += bytesRead;
    }
    return bytes;
  });

/** The size and SHA-256 of a file; null when there is none. A file of another size than `bytes` is not read. */
export const digestIn = (root: string, file: string, bytes?: number) =>
  withFile(root, file, async (handle, size) => {
    if (bytes !== undefined && size !== bytes) return { size, sha256: null };
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk as Buffer);
    return { size, sha256: hash.digest('hex') };
  });
