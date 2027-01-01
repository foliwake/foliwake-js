// Public slices: fixed parts of a large file, each at an address of its own that every cache may keep. A server offers
// them when a file is opened; they are used only where the address itself names the content of the file.
import type { FileIdentity } from './http.js';

/** The size this reader knows, as the offer and the addresses name it. */
const SIZE_WORD = '16k';
const SLICE_BYTES = 16_384;

const CONTENT_ADDRESS = /\/media\/([0-9a-f]{64})\.fwix$/;

/** One slice of an open file. */
export interface Slice {
  url: string;
  /** Where it starts in the file. */
  offset: number;
  /** Its exact number of bytes: the last slice of a file may be short. */
  length: number;
}

/**
 * The address every slice of `file` begins with, or null when slices cannot be used: the server did not offer them in
 * a size this reader knows, or the address and the strong `ETag` do not both name the same content.
 */
export function sliceAddress(file: FileIdentity, offer: string | null): string | null {
  const words = (offer ?? '').split(',').map((word) => word.trim());
  if (!words.includes(SIZE_WORD)) return null;
  const { origin, pathname, search } = new URL(file.url);
  const hash = CONTENT_ADDRESS.exec(pathname)?.[1];
  const isPinned = hash !== undefined && search === '' && file.etag === `"${hash}"`;
  return isPinned ? `${origin}${pathname}/slice/${SIZE_WORD}/` : null;
}

/** The one or two slices that hold a part of a file of `fileSize` bytes; none when the part is longer than a slice. */
export function slicesOf(address: string, fileSize: number, part: { offset: number; size: number }): Slice[] {
  if (part.size > SLICE_BYTES) return [];
  const first = Math.floor(part.offset / SLICE_BYTES);
  const last = Math.floor((part.offset + part.size - 1) / SLICE_BYTES);
  const indexes = first === last ? [first] : [first, last];
  return indexes.map((index) => {
    const offset = index * SLICE_BYTES;
    return { url: `${address}${index}.bin`, offset, length: Math.min(SLICE_BYTES, fileSize - offset) };
  });
}

/** Cuts a part of the file out of the bytes of its slices. */
export function cutPart(
  slices: readonly Slice[],
  bodies: readonly Uint8Array[],
  part: { offset: number; size: number },
): Uint8Array {
  const start = slices[0]!.offset;
  const joined = new Uint8Array(slices.reduce((sum, { length }) => sum + length, 0));
  slices.forEach(({ offset }, i) => joined.set(bodies[i]!, offset - start));
  return joined.subarray(part.offset - start, part.offset - start + part.size);
}
