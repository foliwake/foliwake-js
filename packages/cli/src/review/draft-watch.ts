// Whether the files of the drafts folder are as they were: their names, and size, times and inode of each. No file is
// read, so that it can be asked every few seconds.
import type { DraftsFolder } from '../local-runtime.js';
import { listDrafts } from '../media/draft-files.js';
import { placeOf, standsAt } from '../media/draft-path.js';

/** By file, a text that is another one once the file was changed. */
export type DraftStates = ReadonlyMap<string, string>;

function stateOf(folder: DraftsFolder, file: string): string {
  const info = standsAt(placeOf(folder, file));
  if (info === null) return 'gone';
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(' ');
}

export const draftStates = (folder: DraftsFolder): DraftStates =>
  new Map(listDrafts(folder).map(({ file }) => [file, stateOf(folder, file)]));

/** The files that were added, removed or changed. */
export function changedFiles(before: DraftStates, now: DraftStates): string[] {
  const files = new Set([...before.keys(), ...now.keys()]);
  return [...files].filter((file) => before.get(file) !== now.get(file));
}
