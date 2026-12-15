// Where the `asset` commands may go: the folder they run in, never outside it, and never to a folder that is a symbolic
// link. They upload what they find, write pointer files and edit `.gitignore` files. The rules and the texts are those
// of the engine's src/files/local/folder.ts (`pathInProject`, `refuseLink`; its branch fix/asset-commands). When that
// is in the engine's main, `pnpm asset-files:sync` brings it and this module goes.
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

/** A file or folder an `asset` command cannot take. */
export class AssetError extends Error {}

/** A folder or file that a command does not take: a link, or a place outside the project. */
export class FolderError extends Error {}

/**
 * `target` as it was given, once its real place, every link on the way followed, is `project` or inside it. A command
 * that reads, uploads or writes files goes nowhere else.
 */
export async function pathInProject(target: string, project: string): Promise<string> {
  const real = await realpath(path.resolve(project, target)).catch(() => null);
  if (real === null) throw new FolderError(`${target} does not exist.`);
  const relative = path.relative(await realpath(project), real);
  const isOutside = path.isAbsolute(relative) || relative.split(path.sep)[0] === '..';
  if (!isOutside) return target;
  throw new FolderError(`${target} is outside this folder; run the command in the project it belongs to.`);
}

/** Refuses a folder that is a symbolic link; a slash at its end would hide that, so it is resolved first. */
export async function refuseLink(root: string): Promise<void> {
  const info = await lstat(path.resolve(root));
  if (info.isSymbolicLink()) throw new FolderError(`${root} is a symbolic link; name the folder itself.`);
}
