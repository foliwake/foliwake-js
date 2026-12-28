// One file while it is hashed and uploaded, bound to the state it had when it was first looked at: a regular file with
// this device, inode, size, mtime and ctime. Every read opens it anew and compares the open file and what stands at its
// path with that state, before and after the bytes were read. So bytes of another file, or of the same one after an
// edit, are never handed out, and nobody can send them or name them.
//
// This is the one reader for uploads: of `asset add`, `push`, `send` and `import`, and of `foliwake preview`. They
// differ only in how they reach a file (FileWay).
import { createHash } from 'node:crypto';
import { type BigIntStats, constants } from 'node:fs';
import { type FileHandle, lstat, open } from 'node:fs/promises';

import { cacheableFile } from './local/hash-trust.js';

/** How a command reaches a file, and what it says when it cannot. */
export interface FileWay {
  /** Where the file is opened. */
  place: string;
  /** What stands there now, a link not followed; null: nothing. It may refuse the way itself, for a link in it. */
  look(): Promise<BigIntStats | null> | BigIntStats | null;
  refusal(why: 'gone' | 'no-file' | 'changed'): Error;
}

export const lookAt = (place: string): Promise<BigIntStats | null> =>
  lstat(place, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });

/** A file for a check that looks at a few places of it: the caller's buffer is filled, or it throws. */
export interface ByteSource {
  readonly size: number;
  readInto(offset: number, target: Uint8Array): Promise<void>;
}

const REFUSALS = {
  gone: 'is not a regular file.',
  'no-file': 'is not a regular file.',
  changed: 'changed since it was read, so it was not used. Run the command again when nothing writes to it.',
};

/** A file at its path, called `label` in messages. */
const wayTo = (place: string, label: string): FileWay => ({
  place,
  look: () => lookAt(place),
  refusal: (why) => new Error(`${label} ${REFUSALS[why]}`),
});

/** A pipe in the place of the file does not hold the open up. Windows has neither flag: there the looks decide. */
const FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
/** How an open ends when a link, a socket or nothing stands where the file was a moment ago. */
const REPLACED: ReadonlySet<string | undefined> = new Set(['ELOOP', 'EMLINK', 'ENOENT', 'ENXIO', 'EOPNOTSUPP']);

const PIECE_BYTES = 256 * 1024;
const NS_PER_MS = 1_000_000n;
/** A file touched within this time before the look may be edited again without another timestamp. */
const RACY_MS = 2_001;

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const isSame = (a: BigIntStats, b: BigIntStats | null): boolean =>
  b !== null &&
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs;

export class HeldFile {
  /**
   * The SHA-256 of each piece of the file as it was hashed first, kept where an edit may leave the state as it was:
   * then the state alone does not say that a later read has the bytes that were hashed.
   */
  private pieces: readonly string[] | null = null;

  /** `lookedAtMs`: right before the look that saw the state. */
  private constructor(
    private readonly way: FileWay,
    private readonly state: BigIntStats,
    private readonly lookedAtMs: number,
  ) {}

  /** Binds a file to the state it has now; throws when none stands there. */
  static async take(way: FileWay): Promise<HeldFile> {
    const lookedAtMs = Date.now();
    const state = await way.look();
    if (state === null) throw way.refusal('gone');
    if (!state.isFile()) throw way.refusal('no-file');
    return new HeldFile(way, state, lookedAtMs);
  }

  /** The same for a file at its path. */
  static at(place: string, label = place): Promise<HeldFile> {
    return HeldFile.take(wayTo(place, label));
  }

  get place(): string {
    return this.way.place;
  }

  get size(): number {
    return Number(this.state.size);
  }

  /** In the answer of --json a file is its path. */
  toJSON(): string {
    return this.place;
  }

  /** Throws unless the file at the path is as it was. */
  async requireSame(): Promise<void> {
    if (!isSame(this.state, await this.way.look())) throw this.way.refusal('changed');
  }

  /** `length` bytes from `offset` on, as they were hashed. */
  read(offset: number, length: number): Promise<Buffer> {
    if (this.pieces === null) return this.readRange(offset, length);
    return this.readPieces(this.pieces, offset, length);
  }

  /** Has `read` look at the places it wants, in the file opened once: it may ask for thousands of small ones. */
  look<T>(read: (source: ByteSource) => Promise<T>): Promise<T> {
    return this.reading((handle) => {
      const readInto = (offset: number, target: Uint8Array) => this.fill(handle, target, offset);
      return read({ size: this.size, readInto });
    });
  }

  /** The SHA-256 and size, read in pieces. */
  async digest(): Promise<{ sha256: string; size: number }> {
    const isKept = this.pieces === null && !(await this.isStateTrusted());
    const pieces: string[] = [];
    const sha256 = await this.reading(async (handle) => {
      const hash = createHash('sha256');
      const piece = Buffer.alloc(Math.min(PIECE_BYTES, this.size));
      for (let at = 0; at < this.size; at += piece.length) {
        const part = piece.subarray(0, Math.min(piece.length, this.size - at));
        await this.fill(handle, part, at);
        hash.update(part);
        if (isKept) pieces.push(sha256Of(part));
      }
      return hash.digest('hex');
    });
    if (isKept) this.pieces = pieces;
    return { sha256, size: this.size };
  }

  /**
   * Throws unless the file still has the bytes of `sha256`. Its state says so where an edit always changes it; else,
   * on a file system with coarse or unknown timestamps and for a file that was touched right before it was looked at,
   * the bytes are read again. An edit after that is one after the command: the item has the file as it was hashed.
   */
  async confirm(sha256: string): Promise<void> {
    await this.requireSame();
    if (await this.isStateTrusted()) return;
    if ((await this.digest()).sha256 !== sha256) throw this.way.refusal('changed');
  }

  private readRange(offset: number, length: number): Promise<Buffer> {
    return this.reading(async (handle) => {
      const bytes = Buffer.alloc(length);
      await this.fill(handle, bytes, offset);
      return bytes;
    });
  }

  /** The whole pieces around the range are read, and each must be as it was hashed. */
  private async readPieces(pieces: readonly string[], offset: number, length: number): Promise<Buffer> {
    const first = Math.floor(offset / PIECE_BYTES);
    const start = first * PIECE_BYTES;
    const end = Math.min(this.size, Math.ceil((offset + length) / PIECE_BYTES) * PIECE_BYTES);
    const bytes = await this.readRange(start, end - start);
    for (let at = 0; at < bytes.length; at += PIECE_BYTES) {
      const piece = bytes.subarray(at, at + PIECE_BYTES);
      if (sha256Of(piece) !== pieces[first + at / PIECE_BYTES]) throw this.way.refusal('changed');
    }
    return bytes.subarray(offset - start, offset - start + length);
  }

  private async isStateTrusted(): Promise<boolean> {
    const { mtimeNs, ctimeNs } = this.state;
    const settledBefore = BigInt(this.lookedAtMs - RACY_MS) * NS_PER_MS;
    return mtimeNs < settledBefore && ctimeNs < settledBefore && (await cacheableFile(this.place, this.state));
  }

  private async fill(handle: FileHandle, bytes: Uint8Array, offset: number): Promise<void> {
    for (let at = 0; at < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at, offset + at);
      if (bytesRead === 0) throw this.way.refusal('changed');
      at += bytesRead;
    }
  }

  private async reading<T>(read: (handle: FileHandle) => Promise<T>): Promise<T> {
    await this.requireSame();
    const handle = await open(this.place, FLAGS).catch((error: NodeJS.ErrnoException) => {
      throw REPLACED.has(error.code) ? this.way.refusal('changed') : error;
    });
    const requireBoth = async (): Promise<void> => {
      if (!isSame(this.state, await handle.stat({ bigint: true }))) throw this.way.refusal('changed');
      await this.requireSame();
    };
    try {
      await requireBoth();
      const result = await read(handle);
      await requireBoth();
      return result;
    } finally {
      await handle.close();
    }
  }
}
