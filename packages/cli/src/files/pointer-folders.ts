// Folders that have the name of a pointer (`talk.mp3.ptr/`). The walk of a folder goes into them like into any other,
// so the pointer that is missing there would go unnoticed.
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { isPointerPath, laterKindOf, pointedFormatOf, pointedPathOf } from './data-paths.js';

/** A folder with the name of a later kind was never minded, and a site may not take such files at all. */
function isPointerName(name: string): boolean {
  if (!isPointerPath(name)) return false;
  const pointed = pointedPathOf(name);
  return pointedFormatOf(pointed) !== null && laterKindOf(pointed) === null;
}

async function walk(dir: string, relative: string[], problems: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const names = [...relative, entry.name];
    if (isPointerName(entry.name)) problems.push(`${names.join('/')}: is a folder, not a pointer file; rename it`);
    await walk(path.join(dir, entry.name), names, problems);
  }
}

/** A line for each folder below `root` that has the name of a pointer. */
export async function pointerFolderProblems(root: string): Promise<string[]> {
  const problems: string[] = [];
  await walk(root, [], problems);
  return problems.sort();
}
