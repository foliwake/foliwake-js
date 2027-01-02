// The bytes of the two sides of a card. A draft is read through the guarded reader of `asset send`; the version that
// the site shows comes from the server with the sign-in here. Both are handed out only when they have the SHA-256 that
// the card was made with, so nobody decides on another picture than the list names.
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

import { SVG_TYPE } from '../lib/svg-headers.js';
import type { DraftsFolder } from '../local-runtime.js';
import type { FilesClient } from '../files/files-http.js';
import { openDraft } from '../media/draft-states.js';
import { versionFile } from '../media/version-file.js';
import type { CurrentFile } from './cards.js';

/** The bytes are not those of the card, or there are none; the message says which. */
export class OtherPicture extends Error {}

/** The bytes of the draft in `file`. */
export async function draftBytes(folder: DraftsFolder, file: string, sha256: string): Promise<Buffer> {
  const opened = await openDraft(folder, { file, name: null, problem: null });
  if (typeof opened === 'string') throw new OtherPicture(`${file}: ${opened}`);
  if (opened.picture.sha256 !== sha256) throw new OtherPicture(`${file} changed since it was looked at`);
  return opened.held.read(0, opened.held.size);
}

/** The stream as one buffer of exactly `size` bytes; null when it has others. */
async function whole(body: Readable, size: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    length += chunk.length;
    if (length > size) return null; // the loop ends the stream
  }
  return length === size ? Buffer.concat(chunks) : null;
}

const sha256Of = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

async function download(files: FilesClient, { item, version, sha256, bytes: size }: CurrentFile): Promise<Buffer> {
  const bytes = await whole(await versionFile(files, { id: item, version }), size);
  if (bytes !== null && sha256Of(bytes) === sha256) return bytes;
  throw new OtherPicture(`The server sent other bytes than version ${version} has`);
}

/** A side of a card: how many bytes of which format it has, and how to get them. */
export interface SideFile {
  bytes: number;
  ext: string;
  /** Throws OtherPicture when they are not those of the card. */
  read(): Promise<Buffer>;
}

/** So much of what was downloaded is kept in memory, so that going back does not download it again. */
const KEPT_BYTES = 128 * 1024 * 1024;

/** The versions that the site shows, each downloaded once while there is room. Nothing is written to the disk. */
export class CurrentFiles {
  /** By SHA-256, the one that was asked for last at the end. */
  private readonly kept = new Map<string, Buffer>();
  private readonly coming = new Map<string, Promise<Buffer>>();

  constructor(
    private readonly files: FilesClient,
    private readonly keptBytes = KEPT_BYTES,
  ) {}

  async bytesOf(current: CurrentFile): Promise<Buffer> {
    const kept = this.kept.get(current.sha256);
    if (kept !== undefined) return this.keep(current.sha256, kept);
    const coming = this.coming.get(current.sha256) ?? this.fetch(current);
    return coming;
  }

  private fetch(current: CurrentFile): Promise<Buffer> {
    const { sha256 } = current;
    const coming = download(this.files, current)
      .then((bytes) => this.keep(sha256, bytes))
      .finally(() => this.coming.delete(sha256));
    this.coming.set(sha256, coming);
    return coming;
  }

  private keep(sha256: string, bytes: Buffer): Buffer {
    this.kept.delete(sha256);
    this.kept.set(sha256, bytes);
    let size = [...this.kept.values()].reduce((sum, { length }) => sum + length, 0);
    for (const [oldest, { length }] of this.kept) {
      if (size <= this.keptBytes) break;
      this.kept.delete(oldest);
      size -= length;
    }
    return bytes;
  }
}

const startsWith = (bytes: Buffer, text: string, at = 0): boolean =>
  bytes.subarray(at, at + text.length).equals(Buffer.from(text, 'latin1'));

/** The file type box of an AVIF names its brand, first or among the compatible ones. */
function isAvif(bytes: Buffer): boolean {
  if (!startsWith(bytes, 'ftyp', 4)) return false;
  const brands = bytes.subarray(8, Math.min(bytes.readUInt32BE(0), 64));
  return brands.includes('avif') || brands.includes('avis');
}

/**
 * The media type that the first bytes say, of the formats that the catalog takes; null: it is none of them. An SVG has
 * no such bytes: its extension says it, and a browser shows nothing of a file that is none.
 */
export function pictureTypeOf(bytes: Buffer, ext: string): string | null {
  if (ext === 'svg') return SVG_TYPE;
  if (startsWith(bytes, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (startsWith(bytes, '\xff\xd8\xff')) return 'image/jpeg';
  if (startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a')) return 'image/gif';
  if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) return 'image/webp';
  return isAvif(bytes) ? 'image/avif' : null;
}
