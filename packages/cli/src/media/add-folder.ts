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

/** The pictures of `folder`, their paths from where the command runs; `under`: the folder in the catalog, '' for none. */
export async function picturesOfFolder(folder: string, under: string): Promise<FolderPictures> {
  const found = await folderFiles(folder);
  const files = found.map((file): FolderFile => ({ ...file, path: path.posix.join(shown(folder), file.path) }));
  const nameOf = (file: string) => itemPathOf(`${under}/${path.posix.relative(shown(folder), file)}`);
  const others = files.filter((file) => pictureFormatOf(file.path) === null).length;
  return { ...planPictures(files, nameOf), others };
}

const shown = (folder: string): string => folder.split(path.sep).join('/');
