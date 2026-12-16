// The private folder a file is built in, next to its final place: the last step is one rename on the same disk, and
// nobody else can read a file that has not been checked. The folder is removed when the build ends. Signals belong to
// the program: it can stop a build with an AbortSignal, and then the folder goes too.
import fs from 'node:fs/promises';
import path from 'node:path';

/** Removes the folder; names it when that fails. */
async function remove(folder: string): Promise<string[]> {
  try {
    await fs.rm(folder, { recursive: true, force: true });
    return [];
  } catch {
    return [folder];
  }
}

/** Adds the folder to the message of an error. One that cannot be changed stays as it is: it says what went wrong. */
function nameFolder(error: unknown, folder: string): void {
  if (!(error instanceof Error)) return;
  try {
    error.message += ` (could not remove: ${folder})`;
  } catch {
    // Frozen, or with a message of its own making.
  }
}

/**
 * Runs `work` with a staging folder for the file `out`, then removes the folder. `left` holds the folder when it could
 * not be removed: `work` has succeeded all the same. A failure of `work` stays what it is; its message names such a
 * folder where it can be changed.
 */
export async function withStaging<T>(out: string, work: (folder: string) => Promise<T>) {
  const folder = await fs.mkdtemp(path.join(path.dirname(out), `.${path.basename(out)}.staging-`));
  let result: T;
  try {
    result = await work(folder);
  } catch (error) {
    const left = await remove(folder);
    if (left.length > 0) nameFolder(error, folder);
    throw error;
  }
  return { result, left: await remove(folder) };
}
