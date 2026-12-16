// Records in, one checked indexed file on disk out. The index of the format stands in front of the data and is known
// only at the end, so the data blocks and the index pages go to files of their own first. Memory stays bounded by one
// block and one index page, however large the file is; the disk holds the data twice for a moment.
import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, type FileHandle, open, rename } from 'node:fs/promises';
import path from 'node:path';

import { openFileSource } from './file-source.js';
import { verifyIndexedFile } from './format/verify.js';
import { IndexedFileWriter, type MetaInput, type RecordSource, type WriterResult } from './format/writer.js';
import { withStaging } from './staging.js';

const COPY_CHUNK_BYTES = 1 << 20;

/** What to build. */
export interface BuildFileOptions {
  /** What the keys and the payloads are, and the tag a reader can ask for. */
  meta: MetaInput;
  /** The records in strictly rising key order (`compareBytes`); an async generator streams any number of them. */
  records: RecordSource;
  /** Uncompressed bytes of a data block: a power of two from 4 KiB to 1 MiB; 16 KiB when left out. */
  blockSize?: number;
}

/** The file that was built and checked. */
export interface BuiltFile {
  /** Its SHA-256, in hex. The same records, meta and block size always give the same file. */
  sha256: string;
  bytes: number;
  records: number;
  blocks: number;
  /** Levels of the index: 1, or 2 for a large file. */
  levels: number;
}

interface Sections {
  data: string;
  leaves: string;
}

/** Runs `work` with a new private file, closed at the end. */
async function withNewFile<T>(file: string, work: (handle: FileHandle) => Promise<T>): Promise<T> {
  const handle = await open(file, 'wx', 0o600);
  try {
    return await work(handle);
  } finally {
    await handle.close();
  }
}

async function writeRecords(data: FileHandle, leaves: FileHandle, options: BuildFileOptions): Promise<WriterResult> {
  const { meta, blockSize, records } = options;
  const writer = new IndexedFileWriter({
    meta,
    ...(blockSize === undefined ? {} : { blockSize }),
    onData: (block) => data.writeFile(block),
    onLeaf: (page) => leaves.writeFile(page),
  });
  for await (const { key, payload } of records) await writer.add(key, payload);
  return writer.finish();
}

const writeSections = ({ data, leaves }: Sections, options: BuildFileOptions): Promise<WriterResult> =>
  withNewFile(data, (dataFile) =>
    withNewFile(leaves, (leafFile) => writeRecords(dataFile, leafFile, options)),
  );

async function append(out: FileHandle, hash: Hash, chunk: Uint8Array): Promise<void> {
  hash.update(chunk);
  await out.writeFile(chunk);
}

async function copyInto(out: FileHandle, hash: Hash, file: string): Promise<void> {
  const chunks = createReadStream(file, { highWaterMark: COPY_CHUNK_BYTES });
  for await (const chunk of chunks) await append(out, hash, chunk as Buffer);
}

/** Head, index pages (two levels only), data blocks; returns the SHA-256 of the file. */
const assemble = (file: string, { head, header }: WriterResult, sections: Sections): Promise<string> =>
  withNewFile(file, async (out) => {
    const hash = createHash('sha256');
    await append(out, hash, head);
    if (header.levels === 2) await copyInto(out, hash, sections.leaves);
    await copyInto(out, hash, sections.data);
    await out.sync();
    return hash.digest('hex');
  });

async function verifyFile(file: string): Promise<void> {
  const source = await openFileSource(file);
  try {
    await verifyIndexedFile(source);
  } finally {
    await source.close();
  }
}

async function buildIn(folder: string, out: string, options: BuildFileOptions): Promise<BuiltFile> {
  const sections = { data: path.join(folder, 'data.bin'), leaves: path.join(folder, 'leaves.bin') };
  const file = path.join(folder, 'file.fwix');
  const written = await writeSections(sections, options);
  const sha256 = await assemble(file, written, sections);
  await verifyFile(file);
  await chmod(file, 0o644);
  await rename(file, out);
  const { fileSize, recordCount, blockCount, levels } = written.header;
  return { sha256, bytes: fileSize, records: recordCount, blocks: blockCount, levels };
}

/**
 * Builds one indexed file from records in key order, reads it back whole to check it, and only then gives it its name
 * `out`, in place of a file that has the name already. When a record is refused, the disk is full or the program is
 * stopped, `out` is as it was before. The folder of `out` must exist.
 */
export function buildIndexedFile(out: string, options: BuildFileOptions): Promise<BuiltFile> {
  const target = path.resolve(out);
  return withStaging(target, (folder) => buildIn(folder, target, options));
}
