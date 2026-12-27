// The progress of pictures that travel a few at a time, told as one transfer: a line that jumped between files would
// say nothing.
import type { FilesClient } from '../files/files-http.js';

export interface TransferSum {
  /** So much of the file has travelled in this try. */
  show(file: string, done: number): void;
  /** The file is done, also when nothing had to travel. */
  settle(file: string, bytes: number): void;
}

export function transferSum(client: FilesClient, state: 'sending' | 'receiving', total: number): TransferSum {
  const doneOf = new Map<string, number>();
  let sum = 0;
  const show = (file: string, done: number): void => {
    sum += done - (doneOf.get(file) ?? 0);
    doneOf.set(file, done);
    client.onTransfer?.({ state, file: 'pictures', done: sum, total });
  };
  return { show, settle: show };
}
