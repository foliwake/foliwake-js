// The first files of a backup archive, read on this computer before any engine runs: what the manifest says, to choose
// the image that restores it, and which instance its settings are of. Nothing is unpacked, and nothing here decides
// whether an archive is good: the engine's restore checks all of it. The manifest and the settings come before the
// data, so of a large archive only the beginning is read.
import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';

import YAML from 'yaml';

import { LABEL } from './instance.js';

export interface ArchiveHead {
  /** 1: the data alone; 2: a whole instance; a later one is of a newer engine. */
  version: number;
  madeAt: string | null;
  /** The engine that made the archive: its version, and its build where it is known. */
  engine: string | null;
  /** The image that the server ran. */
  image: { ref: string | null; digest: string | null };
  /** The instance of its settings; null: there are none, or they are not of `foliwake docker`. */
  instance: string | null;
}

const MANIFEST = '.backup-snapshots/foliwake-backup.json';
const COMPOSE = '.backup-snapshots/.instance/compose.yaml';
const BLOCK = 512;
/** No manifest or compose.yaml is larger. */
const MAX_TEXT = 16 * 1024 * 1024;

/** The bytes of a stream, taken in pieces of any size. */
class Bytes {
  #pending: Buffer = Buffer.alloc(0);
  readonly #chunks: AsyncIterator<Buffer>;

  constructor(stream: AsyncIterable<Buffer>) {
    this.#chunks = stream[Symbol.asyncIterator]();
  }

  async #more(): Promise<void> {
    const { done, value } = await this.#chunks.next();
    if (done) throw new Error('the archive ends too early');
    this.#pending = this.#pending.length === 0 ? value : Buffer.concat([this.#pending, value]);
  }

  async take(length: number): Promise<Buffer> {
    while (this.#pending.length < length) await this.#more();
    const taken = this.#pending.subarray(0, length);
    this.#pending = this.#pending.subarray(length);
    return taken;
  }

  async skip(length: number): Promise<void> {
    let left = length;
    while (left > this.#pending.length) {
      left -= this.#pending.length;
      this.#pending = Buffer.alloc(0);
      await this.#more();
    }
    this.#pending = this.#pending.subarray(left);
  }
}

const textOf = (field: Buffer): string => field.toString('utf8').replace(/\0.*$/s, '');

/** A number of a tar header: octal digits, or, for a large one, bytes after a set first bit. */
function numberOf(field: Buffer): number {
  if ((field[0]! & 0x80) === 0) return Number.parseInt(textOf(field).trim() || '0', 8);
  return field.subarray(1).reduce((sum, byte) => sum * 256 + byte, 0);
}

const padded = (size: number): number => Math.ceil(size / BLOCK) * BLOCK;

/** The size that a header of the pax format gives the next entry, or null. */
function paxSize(records: Buffer): number | null {
  const size = /(?:^|\n)\d+ size=(\d+)\n/.exec(records.toString('utf8'));
  return size ? Number(size[1]) : null;
}

/** Calls `visit` with each file's name; it takes the content by `read`, else that is skipped. True ends the walk. */
async function eachFile(
  bytes: Bytes,
  visit: (name: string, read: () => Promise<string>) => Promise<boolean>,
): Promise<void> {
  let nextSize: number | null = null;
  for (;;) {
    const header = await bytes.take(BLOCK);
    if (header.every((byte) => byte === 0)) return;
    const type = String.fromCharCode(header[156]!);
    const size = nextSize ?? numberOf(header.subarray(124, 136));
    nextSize = null;
    if (type === 'x' && size <= MAX_TEXT) {
      nextSize = paxSize((await bytes.take(padded(size))).subarray(0, size));
      continue;
    }
    let isRead = false;
    const read = async (): Promise<string> => {
      if (size > MAX_TEXT) throw new Error('a file about the archive is too large');
      isRead = true;
      return (await bytes.take(padded(size))).subarray(0, size).toString('utf8');
    };
    const name = textOf(header.subarray(0, 100)).replace(/^\.\//, '');
    if (await visit(name, read)) return;
    if (!isRead) await bytes.skip(padded(size));
  }
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

function engineName(engine: unknown): string | null {
  const { version, build } = (engine ?? {}) as Record<string, unknown>;
  const name = textOrNull(version);
  return name !== null && textOrNull(build) !== null ? `${name} (build ${String(build)})` : name;
}

function headOf(manifest: string): ArchiveHead {
  const { version = 1, madeAt, engine, image } = JSON.parse(manifest) as Record<string, unknown>;
  const { ref, digest } = (image ?? {}) as Record<string, unknown>;
  return {
    version: Number(version),
    madeAt: textOrNull(madeAt),
    engine: engineName(engine),
    image: { ref: textOrNull(ref), digest: textOrNull(digest) },
    instance: null,
  };
}

/** The instance that a compose.yaml of `foliwake docker` is of, or null for any other one. */
function instanceOf(compose: string): string | null {
  try {
    const parsed = YAML.parse(compose, { merge: true }) as {
      services?: { foliwake?: { labels?: Record<string, unknown> } };
    } | null;
    return textOrNull(parsed?.services?.foliwake?.labels?.[LABEL.instance]);
  } catch {
    return null;
  }
}

/** The head of an archive; null when it cannot be read as one: the engine then says what is wrong with it. */
export async function readArchiveHead(file: string): Promise<ArchiveHead | null> {
  const source = createReadStream(file);
  const unzipped = createGunzip();
  source.on('error', (error) => unzipped.destroy(error));
  let head: ArchiveHead | null = null;
  try {
    await eachFile(new Bytes(source.pipe(unzipped)), async (name, read) => {
      if (name === MANIFEST) head = headOf(await read());
      else if (name === COMPOSE && head !== null) head.instance = instanceOf(await read());
      else return false;
      return head.version === 1 || name === COMPOSE;
    });
    return head;
  } catch {
    return head;
  } finally {
    source.destroy();
    unzipped.destroy();
  }
}
