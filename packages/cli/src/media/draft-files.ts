// The drafts folder of a project: pictures that `foliwake dev` shows before they are in the media catalog.
// `.foliwake/drafts/signs/left-arm.png` is a draft of `asset:signs/left-arm`. Which file a name means is the rule of
// the engine's src/catalog/local/draft-files.ts (foliwake/foliwake); where the folder is: project-drafts.ts. Only names
// are read here, no file.
import { readdirSync } from 'node:fs';
import path from 'node:path';

import type { DraftsFolder } from '../local-runtime.js';
import { DraftUnreachable, belowDrafts, placeOf, reach, standsAt } from './draft-path.js';
import { isItemPath, itemPathOf, pictureFormatOf } from './names.js';

/** A picture of the folder, or a place in it that cannot be looked into. */
export interface DraftFile {
  /** From the folder the command runs in, `/`-separated. */
  file: string;
  /** The name it is a draft of, or may have been meant for; null: none. */
  name: string | null;
  /** Why it is no draft, and what to do; null: its bytes are still to be read. */
  problem: string | null;
}

/** Pictures for a person that no page shows. A file of any other type is no draft (a note, a layered source). */
const NOT_TAKEN: ReadonlySet<string> = new Set(['.svgz', '.heic', '.heif', '.tif', '.tiff', '.bmp', '.ico', '.jxl']);

const extensionOf = (file: string): string => path.posix.extname(file).toLowerCase();
const isPicture = (file: string): boolean => pictureFormatOf(file) !== null || NOT_TAKEN.has(extensionOf(file));

/** The path below the drafts folder without the extension: the name, when it is written as the catalog writes it. */
const stemOf = (drafts: DraftsFolder, file: string): string => {
  const below = belowDrafts(drafts, file);
  return below.slice(0, below.length - path.posix.extname(file).length);
};

export const linkProblem = (file: string): string => `${file} is a link, which is not followed`;

/** Why the only file of its name is no draft. */
function problemOf(file: string, isLink: boolean): string | null {
  if (pictureFormatOf(file) === null) return `no page shows a picture of the format ${extensionOf(file)}`;
  return isLink ? linkProblem(file) : null;
}

function misnamed(drafts: DraftsFolder, file: string): DraftFile {
  const folded = itemPathOf(stemOf(drafts, file) + extensionOf(file));
  const name = folded !== null && isItemPath(folded) ? folded : null;
  const right =
    name === null ? 'use a-z, 0-9, "-" and "_"' : `rename it to ${drafts.shown}/${name}${extensionOf(file)}`;
  return { file, name, problem: `it is not named as the media catalog names pictures: ${right}` };
}

/** The files that are named exactly, each beside the others of its name; one of them alone can be a draft. */
function namedExactly(drafts: DraftsFolder, files: ReadonlyMap<string, boolean>): DraftFile[] {
  const byName = new Map<string, string[]>();
  for (const file of files.keys()) {
    const name = stemOf(drafts, file);
    byName.set(name, [...(byName.get(name) ?? []), file]);
  }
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

function walk(drafts: DraftsFolder, folder: string, found: Found): void {
  const close = (file: string, problem: string) => found.closed.push({ file, name: null, problem });
  try {
    if (!reach(drafts, folder).isDirectory()) return void close(folder, 'it is not a folder');
    for (const entry of readdirSync(placeOf(drafts, folder), { withFileTypes: true })) {
      const file = `${folder}/${entry.name}`;
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) walk(drafts, file, found);
      else if (isPicture(file)) found.pictures.set(file, entry.isSymbolicLink());
      else if (entry.isSymbolicLink()) close(file, linkProblem(file));
    }
  } catch (error) {
    const isWay = error instanceof DraftUnreachable;
    if (isWay && error.why === 'gone') return;
    close(folder, isWay ? linkProblem(error.at) : `it cannot be read (${(error as NodeJS.ErrnoException).code})`);
  }
}

/** What the drafts folder of a project holds, sorted by path; nothing without one. */
export function listDrafts(drafts: DraftsFolder): DraftFile[] {
  const found: Found = { pictures: new Map(), closed: [] };
  if (standsAt(drafts.path) === null) return [];
  walk(drafts, drafts.shown, found);
  const files = [...found.pictures].sort(([a], [b]) => (a < b ? -1 : 1));
  const exact = new Map(files.filter(([file]) => isItemPath(stemOf(drafts, file))));
  const others = files.filter(([file]) => !exact.has(file)).map(([file]) => misnamed(drafts, file));
  return [...found.closed, ...namedExactly(drafts, exact), ...others].sort((a, b) => (a.file < b.file ? -1 : 1));
}
