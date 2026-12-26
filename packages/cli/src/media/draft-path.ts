// The one way to a file below the drafts folder, for the listing and for the reading: the rules of the engine's
// src/catalog/local/draft-path.ts (foliwake/foliwake). No step from the project folder down may be a link, only a
// regular file is read, and never more of it than was allowed before it was opened.
import { type BigIntStats, constants, lstatSync } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import path from 'node:path';

/** Why a file cannot be read; `at`: the step it is about, below the project folder. */
export type Obstacle = 'gone' | 'link' | 'no-file' | 'too-large' | 'changed';

export class DraftUnreachable extends Error {
  constructor(
    readonly why: Obstacle,
    readonly at: string,
  ) {
    super(`${at}: ${why}`);
  }
}

/** What stands at a path itself: a link is not followed. Null: nothing. */
export function standsAt(absolute: string): BigIntStats | null {
  try {
    return lstatSync(absolute, { bigint: true });
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

/** What stands at `file` below `root`; throws when a step of the way is a link, or nothing. */
export function reach(root: string, file: string): BigIntStats {
  const steps = file.split('/');
  let info: BigIntStats | null = null;
  for (const index of steps.keys()) {
    const at = steps.slice(0, index + 1).join('/');
    info = standsAt(path.join(root, at));
    if (info === null) throw new DraftUnreachable('gone', at);
    if (info.isSymbolicLink()) throw new DraftUnreachable('link', at);
  }
  return info!;
}

const stateOf = ({ dev, ino, size, mtimeNs, ctimeNs }: BigIntStats): string =>
  `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;

/** The bytes of an open file that has `size` of them; throws when it has more or fewer by now. */
async function readAll(handle: FileHandle, size: number, file: string): Promise<Buffer> {
  const bytes = Buffer.alloc(size + 1); // one more, to see that there is no more
  let filled = 0;
  while (filled < bytes.length) {
    const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  if (filled !== size) throw new DraftUnreachable('changed', file);
  return bytes.subarray(0, size);
}

// A pipe in the place of a file does not hold the open up.
const OPEN = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** The bytes of the regular file at `file` below `root`, at most `maxBytes`. */
export async function readBelow(root: string, file: string, maxBytes: number): Promise<Buffer> {
  if (!reach(root, file).isFile()) throw new DraftUnreachable('no-file', file);
  const handle = await open(path.join(root, file), OPEN);
  try {
    const opened = await handle.stat({ bigint: true });
    // Looked at again now that it is open: what is read is the file at the end of a way without links.
    const now = reach(root, file);
    if (now.dev !== opened.dev || now.ino !== opened.ino) throw new DraftUnreachable('changed', file);
    if (!opened.isFile()) throw new DraftUnreachable('no-file', file);
    if (opened.size > maxBytes) throw new DraftUnreachable('too-large', file);
    const bytes = await readAll(handle, Number(opened.size), file);
    if (stateOf(await handle.stat({ bigint: true })) !== stateOf(opened)) throw new DraftUnreachable('changed', file);
    return bytes;
  } finally {
    await handle.close();
  }
}
