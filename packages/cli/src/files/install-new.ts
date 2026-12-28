// A file that comes as a stream and is put in its place whole or not at all, never over a file that is there.
import { rmSync } from 'node:fs';
import { link } from 'node:fs/promises';
import path from 'node:path';
import { type Readable, Transform, pipeline } from 'node:stream';

import type { FilesClient } from './files-http.js';
import { onInterrupt } from './interrupt.js';
import { writeHashed } from './local/blob-cache.js';
import { withTemporary } from './local/folder.js';

/** The stream as it is, with its progress told. */
export function toldAsItComes(client: FilesClient, { file, total }: { file: string; total: number }, body: Readable) {
  let done = 0;
  client.onTransfer?.({ state: 'receiving', file, done, total });
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, next) {
      done += chunk.byteLength;
      client.onTransfer?.({ state: 'receiving', file, done, total });
      next(null, chunk);
    },
  });
  return pipeline(body, tap, () => undefined); // a failure of either side ends the other, and its reader hears of it
}

/**
 * Writes the stream as the new file `target`, by way of a temporary file in a folder of its own there; false, and no
 * file, when its bytes do not have the SHA-256. A destination that appeared meanwhile is never overwritten (link fails
 * with EEXIST). Ctrl-C removes the temporary folder too, until it is gone.
 */
export async function installNew(target: string, body: Readable, { sha256 }: { sha256: string }): Promise<boolean> {
  let release = (): void => {};
  try {
    return await withTemporary(target, async (temporary) => {
      release = onInterrupt(() => rmSync(path.dirname(temporary), { recursive: true, force: true }));
      const written = await writeHashed(body, temporary);
      if (written.sha256 !== sha256) return false;
      await link(temporary, target);
      return true;
    });
  } finally {
    release();
  }
}
