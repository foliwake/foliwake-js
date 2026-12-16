// A file on disk as the reader and the whole check want it: exactly the bytes they ask for, with positioned reads.
import fs, { type FileHandle } from 'node:fs/promises';

import type { RangeSource } from './format/open.js';

/** A file that is open for reading; close it when you are done. */
export interface FileSource extends RangeSource {
  close(): Promise<void>;
}

/** The bytes [offset, offset + length), fewer only at the end of the file. */
async function readRange(handle: FileHandle, offset: number, length: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(bytes, done, length - done, offset + done);
    if (bytesRead === 0) break;
    done += bytesRead;
  }
  return bytes.subarray(0, done);
}

/** Opens a file on disk for `openIndexedFile` and `verifyIndexedFile`. */
export async function openFileSource(file: string): Promise<FileSource> {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    return { size, read: (offset, length) => readRange(handle, offset, length), close: () => handle.close() };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
