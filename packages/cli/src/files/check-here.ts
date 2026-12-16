// The check of a data file on this computer before it is uploaded: a damaged indexed file is refused before its bytes
// are sent. The server checks what it receives all the same; this saves the upload. The rule, the bound and the words
// are the engine's (its src/files/indexed.ts), so both commands refuse the same files.
import { IndexedFileError } from '@foliwake/indexed-file';

import { verifyFile } from '../index-command/verify.js';
import type { FilesClient } from './files-http.js';

const MB = 1024 * 1024;

/** The most record bytes a check unpacks: a small file may hold a thousand times its size. */
const unpackedMaxOf = (size: number): number => Math.max(1024 * MB, 8 * size);

/** A file that the server would refuse. */
export class CheckedHereError extends Error {}

class UnpacksTooLarge extends Error {}

function refusalOf(error: unknown, file: string, size: number): unknown {
  if (error instanceof UnpacksTooLarge) {
    const most = `${Math.round(unpackedMaxOf(size) / MB)} MB`;
    return new CheckedHereError(
      `CONTENT_DATA_TOO_LARGE: ${file} unpacks to more than ${most} of records. ` +
        'Split the data into several files, or leave out columns that the page does not read.',
    );
  }
  if (!(error instanceof IndexedFileError)) return error; // a read that failed, not the file
  return new CheckedHereError(
    `CONTENT_DATA_INVALID: ${file} is not a valid indexed file (${error.code}): ${error.message}. ` +
      'Nothing was sent. Build the file again with `foliwake index build`; `foliwake index verify <file>` checks it.',
  );
}

/** Checks an indexed file whole, and says how far it is. */
export async function checkHere(client: FilesClient, file: string, size: number): Promise<void> {
  const onProgress = (_blocks: number, recordBytes: number) => {
    if (recordBytes > unpackedMaxOf(size)) throw new UnpacksTooLarge();
  };
  const onRead = (done: number, total: number) =>
    client.onTransfer?.({ state: 'checking-here', file, progress: { done, total } });
  try {
    await verifyFile(file, onRead, { onProgress });
  } catch (error) {
    throw refusalOf(error, file, size);
  }
}
