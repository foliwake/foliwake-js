// The drafts folder of a project: pictures that `foliwake dev` shows before they are in the media catalog.
// `.foliwake/drafts/signs/left-arm.png` is a draft of `asset:signs/left-arm`: its path without the extension is the
// name, exactly. Only names are read here, no file, and no link is followed from the project folder on. The rules are
// those of the engine's docs/contracts/media-catalog.md §6.3 (foliwake/foliwake).
import type { Dirent } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

import { isItemPath, itemPathOf, pictureFormatOf } from './names.js';

const STATE_FOLDER = '.foliwake';
export const DRAFTS_FOLDER = `${STATE_FOLDER}/drafts`;

/** Pictures for a person that no page can show; a file of any other type is no draft (a note, a layered source). */
const NOT_TAKEN: ReadonlySet<string> = new Set(['.svg', '.heic', '.heif', '.tif', '.tiff', '.bmp', '.ico', '.jxl']);

/** What stands in the drafts folder for a name of the catalog, or for all names below a folder. */
export interface DraftFile {
  /** From the project folder, `/`-separated. */
  file: string;
  /** The name it is a draft of, or would be once it is named right; null when its own name gives none. */
  name: string | null;
  /** A folder that cannot be looked into: it stands for every name below `name` (empty: every name). */
  isFolder: boolean;
  /** Why it cannot be a draft, and what to do; null: its bytes are still to be read. */
  problem: string | null;
}

const isMissing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as { code?: string }).code ?? '');

const stemOf = (file: string): string => file.slice(0, file.length - path.posix.extname(file).length);

const isPictureName = (file: string): boolean =>
  pictureFormatOf(file) !== null || NOT_TAKEN.has(path.posix.extname(file).toLowerCase());

const linkProblem = (file: string): string =>
  `${file} is a link, which is not followed. Put the picture or folder itself there.`;

/** The name a path below the drafts folder is a draft of: as it is, else as `asset push` would write it. */
function nameFrom(below: string): string | null {
  const stem = stemOf(below);
  if (isItemPath(stem)) return stem;
  const folded = itemPathOf(below);
  return folded !== null && isItemPath(folded) ? folded : null;
}

const NAME_RULE =
  'a name has a-z, 0-9, "-" and "_", each part starts with a letter or digit, at most 10 parts and 200 characters';

function nameProblem(file: string, below: string, name: string | null): string | null {
  if (name === null) return `${file} gives no name of the media catalog (${NAME_RULE}). Rename it.`;
  if (name === stemOf(below)) return null;
  const right = `${DRAFTS_FOLDER}/${name}${path.posix.extname(below).toLowerCase()}`;
  return `${file} is not named as the media catalog names pictures. Rename it to ${right}.`;
}

function typeProblem(file: string, entry: Dirent): string | null {
  if (entry.isSymbolicLink()) return linkProblem(file);
  if (!entry.isFile()) return `${file} is not a regular file.`;
  if (pictureFormatOf(file) !== null) return null;
  const format = path.posix.extname(file).slice(1).toUpperCase();
  return `${file} is a ${format} file, which no page shows. Export it as PNG, JPEG, WebP, GIF or AVIF.`;
}

/** A folder that stands for all names below it; `below` is empty for the drafts folder itself. */
function closedFolder(below: string, problem: string): DraftFile {
  if (below === '') return { file: DRAFTS_FOLDER, name: '', isFolder: true, problem };
  const inside = nameFrom(`${below}/x`);
  const name = inside === null ? null : path.posix.dirname(inside);
  return { file: `${DRAFTS_FOLDER}/${below}`, name, isFolder: true, problem };
}

async function walk(cwd: string, below: string, found: DraftFile[]): Promise<void> {
  const folder = path.posix.join(DRAFTS_FOLDER, below);
  let entries: Dirent[];
  try {
    entries = await readdir(path.join(cwd, folder), { withFileTypes: true });
  } catch (error) {
    if (!isMissing(error)) found.push(closedFolder(below, `The folder ${folder} cannot be read (${codeIn(error)}).`));
    return;
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.name.startsWith('.')) continue;
    const inside = path.posix.join(below, entry.name);
    const file = `${DRAFTS_FOLDER}/${inside}`;
    if (entry.isDirectory()) await walk(cwd, inside, found);
    else if (isPictureName(inside)) {
      const name = nameFrom(inside);
      const problem = typeProblem(file, entry) ?? nameProblem(file, inside, name);
      found.push({ file, name, isFolder: false, problem });
    } else if (entry.isSymbolicLink()) found.push(closedFolder(inside, linkProblem(file)));
  }
}

const codeIn = (error: unknown): string => (error as { code?: string }).code ?? String(error);

/** Several files of one name: none of them is the draft. */
function withoutTwins(found: readonly DraftFile[]): DraftFile[] {
  const byName = new Map<string | null, DraftFile[]>();
  for (const draft of found.filter(({ problem }) => problem === null)) {
    byName.set(draft.name, [...(byName.get(draft.name) ?? []), draft]);
  }
  return found.map((draft) => {
    const same = draft.problem === null ? byName.get(draft.name)! : [draft];
    if (same.length === 1) return draft;
    const files = same.map(({ file }) => file).join(', ');
    return { ...draft, problem: `${same.length} files are a draft of ${draft.name}: ${files}. Keep one of them.` };
  });
}

type Place = 'missing' | 'link' | 'folder' | 'unread' | 'other';

/** What stands at a path, itself: a link is a link. */
async function placeAt(file: string): Promise<Place> {
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink()) return 'link';
    return info.isDirectory() ? 'folder' : 'other';
  } catch (error) {
    return isMissing(error) ? 'missing' : 'unread';
  }
}

/** Why the drafts folder cannot be looked into; null: it can. */
function rootProblem(state: Place, root: Place): string | null {
  if (state === 'link') return linkProblem(STATE_FOLDER);
  if (root === 'link') return linkProblem(DRAFTS_FOLDER);
  if (root === 'folder') return null;
  return `${DRAFTS_FOLDER} ${root === 'unread' ? 'cannot be read' : 'is not a folder'}.`;
}

/** What the drafts folder of the project in `cwd` holds, sorted by path; null when there is no such folder. */
export async function listDrafts(cwd: string): Promise<DraftFile[] | null> {
  const state = await placeAt(path.join(cwd, STATE_FOLDER));
  const root = await placeAt(path.join(cwd, DRAFTS_FOLDER));
  if (root === 'missing') return null;
  const problem = rootProblem(state, root);
  if (problem !== null) return [closedFolder('', problem)];
  const found: DraftFile[] = [];
  await walk(cwd, '', found);
  return withoutTwins(found);
}

/** Whether a page that names one of `names` would show this draft. */
export function isNamedBy({ name, isFolder }: DraftFile, names: ReadonlySet<string>): boolean {
  if (name === null) return false;
  if (!isFolder) return names.has(name);
  const start = name === '' ? '' : `${name}/`;
  return [...names].some((each) => each.startsWith(start));
}
