// The drafts folder of a project: pictures that `foliwake dev` shows before they are in the media catalog.
// `.foliwake/drafts/signs/left-arm.png` is a draft of `asset:signs/left-arm`. Which file a name means is the rule of
// the engine's src/catalog/local/draft-files.ts (foliwake/foliwake). Only names are read here, no file.
import { readdirSync } from 'node:fs';
import path from 'node:path';

import { DraftUnreachable, reach, standsAt } from './draft-path.js';
import { isItemPath, itemPathOf, pictureFormatOf } from './names.js';

export const DRAFTS_FOLDER = '.foliwake/drafts';

/** A picture of the folder, or a place in it that cannot be looked into. */
export interface DraftFile {
  /** Below the project folder, `/`-separated. */
  file: string;
  /** The name it is a draft of, or may have been meant for; null: none. */
  name: string | null;
  /** Why it is no draft, and what to do; null: its bytes are still to be read. */
  problem: string | null;
}

/** Pictures for a person that no page shows. A file of any other type is no draft (a note, a layered source). */
const NOT_TAKEN: ReadonlySet<string> = new Set(['.svg', '.heic', '.heif', '.tif', '.tiff', '.bmp', '.ico', '.jxl']);

const extensionOf = (file: string): string => path.posix.extname(file).toLowerCase();
const isPicture = (file: string): boolean => pictureFormatOf(file) !== null || NOT_TAKEN.has(extensionOf(file));

/** The path below the drafts folder without the extension: the name, when it is written as the catalog writes it. */
const stemOf = (file: string): string =>
  file.slice(DRAFTS_FOLDER.length + 1, file.length - path.posix.extname(file).length);

export const linkProblem = (file: string): string => `${file} is a link, which is not followed`;

/** Why the only file of its name is no draft. */
function problemOf(file: string, isLink: boolean): string | null {
  if (pictureFormatOf(file) === null) return `no page shows a picture of the format ${extensionOf(file)}`;
  return isLink ? linkProblem(file) : null;
}

function misnamed(file: string): DraftFile {
  const folded = itemPathOf(stemOf(file) + extensionOf(file));
  const name = folded !== null && isItemPath(folded) ? folded : null;
  const right =
    name === null ? 'use a-z, 0-9, "-" and "_"' : `rename it to ${DRAFTS_FOLDER}/${name}${extensionOf(file)}`;
  return { file, name, problem: `it is not named as the media catalog names pictures: ${right}` };
}

/** The files that are named exactly, each beside the others of its name; one of them alone can be a draft. */
function namedExactly(files: ReadonlyMap<string, boolean>): DraftFile[] {
  const byName = new Map<string, string[]>();
  for (const file of files.keys()) byName.set(stemOf(file), [...(byName.get(stemOf(file)) ?? []), file]);
  return [...byName].flatMap(([name, same]) =>
    same.map((file) => {
      const twins = `${same.length} files are a draft of ${name}: ${same.join(', ')}. Keep one of them`;
      return { file, name, problem: same.length > 1 ? twins : problemOf(file, files.get(file)!) };
    }),
  );
}

/** What was found on the way: pictures, each with whether it is a link, and places that cannot be looked into. */
interface Found {
  pictures: Map<string, boolean>;
  closed: DraftFile[];
}

function walk(root: string, folder: string, found: Found): void {
  const close = (file: string, problem: string) => found.closed.push({ file, name: null, problem });
  try {
    if (!reach(root, folder).isDirectory()) return void close(folder, 'it is not a folder');
    for (const entry of readdirSync(path.join(root, folder), { withFileTypes: true })) {
      const file = `${folder}/${entry.name}`;
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) walk(root, file, found);
      else if (isPicture(file)) found.pictures.set(file, entry.isSymbolicLink());
      else if (entry.isSymbolicLink()) close(file, linkProblem(file));
    }
  } catch (error) {
    const isWay = error instanceof DraftUnreachable;
    if (isWay && error.why === 'gone') return;
    close(folder, isWay ? linkProblem(error.at) : `it cannot be read (${(error as NodeJS.ErrnoException).code})`);
  }
}

/** What the drafts folder of the project in `root` holds, sorted by path; nothing without one. */
export function listDrafts(root: string): DraftFile[] {
  const found: Found = { pictures: new Map(), closed: [] };
  if (standsAt(path.join(root, DRAFTS_FOLDER)) === null) return [];
  walk(root, DRAFTS_FOLDER, found);
  const files = [...found.pictures].sort(([a], [b]) => (a < b ? -1 : 1));
  const exact = new Map(files.filter(([file]) => isItemPath(stemOf(file))));
  const others = files.filter(([file]) => !exact.has(file)).map(([file]) => misnamed(file));
  return [...found.closed, ...namedExactly(exact), ...others].sort((a, b) => (a.file < b.file ? -1 : 1));
}
