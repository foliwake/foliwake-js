// Files of an export folder, read as what they are: regular files below the folder, reached by no link, of a size that
// is known before anything is read.
import { lstat } from 'node:fs/promises';
import path from 'node:path';

import { HeldFile, lookAt } from '../files/held-file.js';
import { ExportError } from './export-list.js';

export const infoOf = (file: string) =>
  lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });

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

const REFUSALS = {
  gone: 'is not there any more.',
  'no-file': 'is no regular file.',
  changed: 'changed while it was read.',
};

/** The file `file` of the folder as it is now, for all that is read of it; null when it is not there. */
export async function holdIn(root: string, file: string): Promise<HeldFile | null> {
  const place = path.join(root, file);
  const look = async () => {
    await refuseLinks(root, file);
    return lookAt(place);
  };
  if ((await look()) === null) return null;
  return HeldFile.take({ place, look, refusal: (why) => new ExportError(`${file} ${REFUSALS[why]}`) });
}

/** The bytes of a file of at most `max` bytes; null when there is none. */
export async function bytesIn(root: string, file: string, max: number): Promise<Buffer | null> {
  const held = await holdIn(root, file);
  if (held !== null && held.size > max) {
    throw new ExportError(`${file} has ${held.size} bytes; at most ${max} are read.`);
  }
  return held && held.read(0, held.size);
}

/** The size and SHA-256 of a file; null when there is none. A file of another size than `bytes` is not read. */
export async function digestIn(root: string, file: string, bytes?: number) {
  const held = await holdIn(root, file);
  if (held !== null && bytes !== undefined && held.size !== bytes) return { size: held.size, sha256: null };
  return held && held.digest();
}
