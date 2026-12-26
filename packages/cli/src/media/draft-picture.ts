// The bytes of a draft picture, as far as this package can judge them: a regular file, not empty, no larger than an
// original may be, and of the format its name says. It decodes nothing: `foliwake dev` and the server check it whole.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';

import { pictureFormatOf } from './names.js';

/** The largest original of a picture (the engine's src/files/upload/originals.ts ORIGINAL_MAX_BYTES). */
const ORIGINAL_MAX_BYTES = 64 * 1024 * 1024;

/** The bytes that say what a picture is stand in the first ones. */
const HEAD_BYTES = 64;

export interface PictureBytes {
  sha256: string;
  /** The catalog's own extension: `jpg` for a `.jpeg`. */
  ext: string;
  bytes: number;
}

/** A file that cannot be a draft; the message says why and what to do. */
export class DraftProblem extends Error {}

export const megabytes = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const isAt = (head: Buffer, at: number, text: string): boolean =>
  head.toString('latin1', at, at + text.length) === text;

const SIGNATURES: Readonly<Record<string, (head: Buffer) => boolean>> = {
  png: (head) => isAt(head, 0, '\x89PNG\r\n\x1a\n'),
  jpg: (head) => isAt(head, 0, '\xff\xd8\xff'),
  gif: (head) => isAt(head, 0, 'GIF87a') || isAt(head, 0, 'GIF89a'),
  webp: (head) => isAt(head, 0, 'RIFF') && isAt(head, 8, 'WEBP'),
  avif: (head) => isAt(head, 4, 'ftyp') && head.toString('latin1', 8).includes('avif'),
};

function requireFormat(file: string, format: string, head: Buffer): void {
  if (SIGNATURES[format]!(head)) return;
  const real = Object.keys(SIGNATURES).find((each) => SIGNATURES[each]!(head));
  const what = `${file} does not hold a ${format.toUpperCase()} picture`;
  if (real === undefined) throw new DraftProblem(`${what}. Export it again.`);
  throw new DraftProblem(`${what} but a ${real.toUpperCase()} one. Give it the extension .${real}.`);
}

/** Reads at most one byte more than the file had, so a file that grows is seen and not followed. */
async function hashed(file: string, handle: FileHandle, size: number): Promise<{ sha256: string; head: Buffer }> {
  const hash = createHash('sha256');
  let head = Buffer.alloc(0);
  let bytes = 0;
  for await (const chunk of handle.createReadStream({ start: 0, end: size, autoClose: false })) {
    const part = chunk as Buffer;
    if (head.length < HEAD_BYTES) head = Buffer.concat([head, part.subarray(0, HEAD_BYTES - head.length)]);
    hash.update(part);
    bytes += part.length;
  }
  if (bytes !== size) throw new DraftProblem(`${file} changed while it was read. Run the command again.`);
  return { sha256: hash.digest('hex'), head };
}

async function read(file: string, handle: FileHandle): Promise<PictureBytes> {
  const info = await handle.stat();
  if (!info.isFile()) throw new DraftProblem(`${file} is not a regular file.`);
  if (info.size === 0) throw new DraftProblem(`${file} is empty.`);
  if (info.size > ORIGINAL_MAX_BYTES) {
    const most = megabytes(ORIGINAL_MAX_BYTES);
    throw new DraftProblem(`${file} is ${megabytes(info.size)}; a picture of the catalog is at most ${most}.`);
  }
  const { sha256, head } = await hashed(file, handle, info.size);
  const ext = pictureFormatOf(file)!; // listDrafts leaves no other file to be read
  requireFormat(file, ext, head);
  return { sha256, ext, bytes: info.size };
}

// Not to follow a link, or to wait at a pipe, that took the place of the file since the folder was listed.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** The picture in the file at `absolute`, named `file` for people; DraftProblem when it holds none. */
export async function readPicture(absolute: string, file: string): Promise<PictureBytes> {
  let handle: FileHandle | null = null;
  try {
    handle = await open(absolute, OPEN_FLAGS);
    return await read(file, handle);
  } catch (error) {
    const { code } = error as { code?: string };
    if (error instanceof DraftProblem || code === undefined) throw error;
    throw new DraftProblem(`${file} cannot be read (${code}).`);
  } finally {
    await handle?.close();
  }
}
