// `foliwake asset push --images`: every picture of a content folder as an item named by its path. Names that two files
// fold to are refused with both paths, before anything is sent; the other pictures go on.
import type { FolderFile } from '../files/local/folder.js';
import { type AddOptions, type AddedPicture, type Catalog, addPicture } from './add-picture.js';
import { itemPathOf, pictureFormatOf } from './names.js';

interface NamedPicture {
  file: FolderFile;
  format: string;
  name: string;
}

export interface PicturePlan {
  pictures: NamedPicture[];
  problems: string[];
}

/** The pictures among the files of a folder, each with its name. */
export function planPictures(files: readonly FolderFile[]): PicturePlan {
  const byName = new Map<string, NamedPicture[]>();
  const problems: string[] = [];
  for (const file of files) {
    const format = pictureFormatOf(file.path);
    if (format === null) continue;
    const name = itemPathOf(file.path);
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

/** Adds each picture; `onFailure` says why one was not added, and throws when the command cannot go on. */
export async function pushPictures(
  catalog: Catalog,
  { pictures }: PicturePlan,
  options: AddOptions,
  onFailure: (file: string, error: unknown) => Promise<void>,
): Promise<AddedPicture[]> {
  const added: AddedPicture[] = [];
  for (const { file, format, name } of pictures) {
    try {
      const one = await addPicture(catalog, { file: file.absolute, format }, name, options);
      added.push({ ...one, file: file.path });
    } catch (error) {
      await onFailure(file.path, error);
    }
  }
  return added;
}
