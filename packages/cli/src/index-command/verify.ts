// The whole check of an indexed file on this computer, for `foliwake index verify` and `foliwake asset add`. It reads
// the file once, block by block, so a file of gigabytes takes minutes and little memory: `onRead` says how far it is.
import { openFileSource, verifyIndexedFile, type VerifyOptions } from '@foliwake/indexed-file';

import { TransferDisplay } from '../files/transfer-display.js';

export type OnRead = (done: number, total: number) => void;

/** Checks the file; resolves with its counts or rejects with the first rule it breaks. */
export async function verifyFile(file: string, onRead: OnRead, options: VerifyOptions = {}) {
  const source = await openFileSource(file);
  const read = async (offset: number, length: number) => {
    onRead(offset, source.size);
    return source.read(offset, length);
  };
  try {
    return await verifyIndexedFile({ size: source.size, read }, options);
  } finally {
    await source.close();
  }
}

/** The check of `foliwake index verify`: a large file shows its progress on stderr. */
export async function verifyIndexFile(file: string) {
  const display = new TransferDisplay({ output: process.stderr });
  const onRead = (done: number, total: number) =>
    display.show({ state: 'checking-here', file, progress: { done, total } });
  try {
    return await verifyFile(file, onRead);
  } finally {
    display.clear();
  }
}
