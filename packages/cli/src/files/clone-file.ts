// A second file with the same bytes that takes no room of its own, where the file system can share them until one of
// the two is written to (APFS, Btrfs, XFS); elsewhere a copy. Never a hard link: that is one file under two names, and
// whoever edits it at one of them would change the other.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, rm } from 'node:fs/promises';
import path from 'node:path';

/** On macOS copyFile of Node copies always, whatever its flag asks for; `cp -c` clones. */
function cloneOnMac(source: string, target: string): Promise<boolean> {
  const paths = [path.resolve(source), path.resolve(target)];
  return new Promise((resolve) => {
    execFile('/bin/cp', ['-c', ...paths], (error) => resolve(error === null));
  });
}

/** Makes the file `target`, which must not exist and which nobody else knows of, with the bytes of `source`. */
export async function cloneOrCopy(source: string, target: string): Promise<void> {
  if (process.platform === 'darwin') {
    if (await cloneOnMac(source, target)) return;
    await rm(target, { force: true });
  }
  await copyFile(source, target, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
}
