// `foliwake asset push --images`: every picture of a content folder as an item named by its path; `asset add` of a
// folder names them so too (add-folder.ts). Names that two files fold to are refused with both paths, before anything is
// sent; the other pictures go on.
import type { FolderFile } from '../files/local/folder.js';
import { itemPathOf, pictureFormatOf } from './names.js';

export interface NamedPicture {
  file: FolderFile;
  format: string;
  name: string;
}

export interface PicturePlan {
  pictures: NamedPicture[];
  problems: string[];
}

/** The pictures among the files of a folder, each with its name; `nameOf` gives it from the path. */
export function planPictures(
  files: readonly FolderFile[],
  nameOf: (file: string) => string | null = itemPathOf,
): PicturePlan {
  const byName = new Map<string, NamedPicture[]>();
  const problems: string[] = [];
  for (const file of files) {
    const format = pictureFormatOf(file.path);
    if (format === null) continue;
    const name = nameOf(file.path);
    if (name === null) problems.push(`${file.path}: its path gives no name; add it with \`asset add --as <name>\``);
    else byName.set(name, [...(byName.get(name) ?? []), { file, format, name }]);
  }
  const pictures: NamedPicture[] = [];
  for (const [name, same] of byName) {
    if (same.length === 1) pictures.push(same[0]!);
    else problems.push(`${same.map(({ file }) => file.path).join(', ')}: all would be "${name}"; name them with --as`);
  }
  return { pictures, problems };
}
