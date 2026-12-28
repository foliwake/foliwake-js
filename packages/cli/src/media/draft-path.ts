// The one way to a file below the drafts folder, for the listing and for the reading: the rules of the engine's
// src/catalog/local/draft-path.ts (foliwake/foliwake). No step from the folder down may be a link, nor one that the
// folder guards, only a regular file is read, and never more of it than was allowed before it was opened.
import { createHash } from 'node:crypto';
import { type BigIntStats, constants, lstatSync } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import path from 'node:path';

import type { DraftStep, DraftsFolder } from '../local-runtime.js';

/** Why a file cannot be read; `at`: the step it is about, as messages name it. */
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

/** The path of `file` below the drafts folder; '' for the folder itself. */
export const belowDrafts = (drafts: DraftStep, file: string): string => file.slice(drafts.shown.length + 1);

/** Where `file`, named as messages name it, is on this computer. */
export const placeOf = (drafts: DraftStep, file: string): string =>
  path.join(drafts.path, ...belowDrafts(drafts, file).split('/'));

/** The steps to `file` that may be no link, `file` last. */
function wayTo(drafts: DraftsFolder, file: string): DraftStep[] {
  const steps = belowDrafts(drafts, file).split('/').filter(Boolean);
  const down = steps.map((_, index): DraftStep => {
    const shown = [drafts.shown, ...steps.slice(0, index + 1)].join('/');
    return { path: placeOf(drafts, shown), shown };
  });
  return [...drafts.guarded, ...down];
}

/** What stands at `file` in the drafts folder; throws when a step of the way is a link, or nothing. */
export function reach(drafts: DraftsFolder, file: string): BigIntStats {
  let info: BigIntStats | null = null;
  for (const step of wayTo(drafts, file)) {
    info = standsAt(step.path);
    if (info === null) throw new DraftUnreachable('gone', step.shown);
    if (info.isSymbolicLink()) throw new DraftUnreachable('link', step.shown);
  }
  return info!;
}

const stateOf = ({ dev, ino, size, mtimeNs, ctimeNs }: BigIntStats): string =>
  `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;

const PIECE_BYTES = 256 * 1024;

/** The SHA-256 of an open file that has `size` bytes, read in pieces; throws when it has more or fewer by now. */
async function hashOf(handle: FileHandle, size: number, file: string): Promise<string> {
  const hash = createHash('sha256');
  const piece = Buffer.alloc(PIECE_BYTES);
  let done = 0;
  while (done <= size) {
    const { bytesRead } = await handle.read(piece, 0, piece.length, done);
    if (bytesRead === 0) break;
    hash.update(piece.subarray(0, bytesRead));
    done += bytesRead;
  }
  if (done !== size) throw new DraftUnreachable('changed', file);
  return hash.digest('hex');
}

/** `length` bytes of an open file from `offset` on; throws when it does not have them. */
async function rangeOf(handle: FileHandle, offset: number, length: number, file: string): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(bytes, filled, length - filled, offset + filled);
    if (bytesRead === 0) throw new DraftUnreachable('changed', file);
    filled += bytesRead;
  }
  return bytes;
}

// A pipe in the place of a file does not hold the open up.
const OPEN = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** Runs `read` on the regular file `file` of the drafts folder and its size; throws when it changed meanwhile. */
async function withDraft<T>(
  drafts: DraftsFolder,
  file: string,
  read: (handle: FileHandle, size: number) => Promise<T>,
): Promise<T> {
  if (!reach(drafts, file).isFile()) throw new DraftUnreachable('no-file', file);
  const handle = await open(placeOf(drafts, file), OPEN);
  try {
    const opened = await handle.stat({ bigint: true });
    // Looked at again now that it is open: what is read is the file at the end of a way without links.
    const now = reach(drafts, file);
    if (now.dev !== opened.dev || now.ino !== opened.ino) throw new DraftUnreachable('changed', file);
    if (!opened.isFile()) throw new DraftUnreachable('no-file', file);
    const result = await read(handle, Number(opened.size));
    if (stateOf(await handle.stat({ bigint: true })) !== stateOf(opened)) throw new DraftUnreachable('changed', file);
    return result;
  } finally {
    await handle.close();
  }
}

/** The size and SHA-256 of a file of the drafts folder; one of more than `maxBytes` is not read. */
export const digestBelow = (drafts: DraftsFolder, file: string, maxBytes: number) =>
  withDraft(drafts, file, async (handle, size) => {
    if (size > maxBytes) throw new DraftUnreachable('too-large', file);
    return { size, sha256: await hashOf(handle, size, file) };
  });

/** A piece of a file of the drafts folder. */
export const rangeBelow = (drafts: DraftsFolder, file: string, offset: number, length: number): Promise<Buffer> =>
  withDraft(drafts, file, (handle) => rangeOf(handle, offset, length, file));
