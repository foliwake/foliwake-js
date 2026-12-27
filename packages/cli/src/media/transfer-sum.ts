// The progress of pictures that travel a few at a time, told as one transfer: a line that jumped between the files
// would say nothing.
import type { FilesClient } from '../files/files-http.js';

/** For each file, who hears how much of it has travelled in this try. */
export function toldAsOne(
  { onTransfer }: FilesClient,
  state: 'sending' | 'receiving',
  total: number,
): (file: string) => (done: number) => void {
  const doneOf = new Map<string, number>();
  let sum = 0;
  return (file) => (done) => {
    sum += done - (doneOf.get(file) ?? 0);
    doneOf.set(file, done);
    onTransfer?.({ state, file: 'pictures', done: sum, total });
  };
}

/** The files API whose uploads are told as one transfer of `total` bytes. */
export function sendingAsOne(files: FilesClient, total: number): FilesClient {
  const progressOf = toldAsOne(files, 'sending', total);
  const onTransfer: FilesClient['onTransfer'] = (event) => {
    if (event.state === 'sending') progressOf(event.file)(event.done);
  };
  return { ...files, onTransfer };
}
