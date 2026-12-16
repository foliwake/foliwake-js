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

/**
 * Runs `work` with a staging folder for the file `out`, then removes the folder. `left` holds the folder when it could
 * not be removed: `work` has succeeded all the same. A failure of `work` stays what it is and names such a folder.
 */
export async function withStaging<T>(out: string, work: (folder: string) => Promise<T>) {
  const folder = await fs.mkdtemp(path.join(path.dirname(out), `.${path.basename(out)}.staging-`));
  let result: T;
  try {
    result = await work(folder);
  } catch (error) {
    const left = await remove(folder);
    if (left.length > 0 && error instanceof Error) error.message += ` (could not remove: ${folder})`;
    throw error;
  }
  return { result, left: await remove(folder) };
}
