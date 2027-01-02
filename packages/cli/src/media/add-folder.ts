// `foliwake asset add <folder>`: every picture of a folder as an item, named by its path. Where the names begin is the
// place of the folder below content/, or what --as says.
import path from 'node:path';

import { type FolderFile, folderFiles } from '../files/local/folder.js';
import { itemPathOf, pictureFormatOf } from './names.js';
import { type PicturePlan, planPictures } from './push-pictures.js';

export interface FolderPictures extends PicturePlan {
  /** How many other files the folder has: they are left alone. */
  others: number;
}

/** Where the names of a folder begin: its path below content/, folded as they are, or what --as says, as it is. */
export type FolderName = { below: string } | { as: string };

function nameIn(under: FolderName, file: string): string | null {
  if ('below' in under) return itemPathOf(`${under.below}/${file}`);
  const name = itemPathOf(file);
  return name === null ? null : `${under.as}/${name}`;
}

/** The pictures of `folder`, their paths from where the command runs. */
export async function picturesOfFolder(folder: string, under: FolderName): Promise<FolderPictures> {
  const shown = folder.split(path.sep).join('/');
  const found = await folderFiles(folder);
  const files = found.map((file): FolderFile => ({ ...file, path: path.posix.join(shown, file.path) }));
  const others = files.filter((file) => pictureFormatOf(file.path) === null).length;
  return { ...planPictures(files, (file) => nameIn(under, path.posix.relative(shown, file))), others };
}
