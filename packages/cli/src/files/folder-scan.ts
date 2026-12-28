// The files of content/ a push from a project folder may carry, and the path rules of `sources.push` (the engine's
// src/core/sources/push-schema.ts, foliwake/foliwake): at most 16 `/`-separated names of at most 100 characters
// each, none hidden, none climbing, at most 400 characters in all. Keep them in step.
// A hidden name (starting with ".") and a symbolic link are never walked or sent. Any other file a push would take
// by its extension but whose path the push refuses (a folder with a space in its name, a name too long) is a problem.
// Every other file is in `skipped`, so that nothing is left out without a word.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

import { isPushedFile, laterKindOf } from './data-paths.js';

/** A name `sources.push` takes (the engine's push schema SEGMENT). */
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
/** The longest path `sources.push` takes. */
const MAX_PATH_CHARS = 400;
/** The most names a path `sources.push` takes may have. */
const MAX_SEGMENTS = 16;

/** Whether `sources.push` takes this folder-relative path (its name rules; the extension is checked apart). */
export function pushablePath(file: string): boolean {
  if (file.length > MAX_PATH_CHARS) return false;
  const segments = file.split('/');
  return segments.length <= MAX_SEGMENTS && segments.every((segment) => SEGMENT.test(segment) && segment !== '..');
}

/** Why a path cannot be pushed, as the line a refusal prints. */
export const unpushableLine = (file: string): string =>
  `${file}: the push cannot carry this path (names of letters, digits, "_", "-" and "." up to 100 characters, ` +
  `not starting with "."; at most ${MAX_SEGMENTS} names and ${MAX_PATH_CHARS} characters); rename it`;

/** One file of the content folder: folder-relative `/` path, absolute path and size. */
export interface FolderFile {
  path: string;
  absolute: string;
  size: number;
}

/** A path a push does not carry: a file of another type, or a symbolic link (never followed). */
export interface SkippedPath {
  path: string;
  reason: 'type' | 'symlink';
}

/** The pushable files of a folder, and the files of a pushed type whose path the push refuses. */
export interface FolderScan {
  files: FolderFile[];
  problems: string[];
  /** Files of kinds that an older server lacks: neither among the files nor left out before the server is asked. */
  later: FolderFile[];
  /** Every path left out, once; hidden names (starting with ".") are not listed. */
  skipped: SkippedPath[];
}

const isHidden = (name: string): boolean => name.startsWith('.');

async function walk(dir: string, relative: string[], scan: FolderScan): Promise<void> {
  for (const name of (await readdir(dir)).sort()) {
    if (isHidden(name)) continue;
    const absolute = path.join(dir, name);
    const info = await lstat(absolute);
    const rel = [...relative, name];
    if (info.isDirectory()) await walk(absolute, rel, scan);
    else if (info.isFile() && isPushedFile(name)) addFile(scan, { path: rel.join('/'), absolute, size: info.size });
    else scan.skipped.push({ path: rel.join('/'), reason: info.isSymbolicLink() ? 'symlink' : 'type' });
  }
}

function addFile(scan: FolderScan, file: FolderFile): void {
  if (laterKindOf(file.path) === null) placeFile(scan, file);
  else scan.later.push(file);
}

function placeFile(scan: FolderScan, file: FolderFile): void {
  if (pushablePath(file.path)) scan.files.push(file);
  else scan.problems.push(unpushableLine(file.path));
}

/**
 * Decides about the later files by the kinds the server names: one of a kind it has is like any other file, any other
 * is left out. Answers those that are left out.
 */
export function settleLater(scan: FolderScan, served: readonly string[]): SkippedPath[] {
  const leftOut: SkippedPath[] = [];
  for (const file of scan.later.splice(0)) {
    if (served.includes(laterKindOf(file.path)!)) placeFile(scan, file);
    else leftOut.push({ path: file.path, reason: 'type' });
  }
  scan.skipped.push(...leftOut);
  return leftOut;
}

/** Thrown when the root itself may not be walked (a symbolic link, not a folder). */
export class FolderRootError extends Error {}

/**
 * Every file below `root` whose type a push takes, sorted by path. The root must be a real folder: a symbolic link
 * would push another folder's files.
 */
export async function scanFolder(root: string, label: string): Promise<FolderScan> {
  const info = await lstat(root);
  if (info.isSymbolicLink())
    throw new FolderRootError(`${label} is a symbolic link; it must be a folder of this project.`);
  if (!info.isDirectory()) throw new FolderRootError(`${label} is not a folder.`);
  const scan: FolderScan = { files: [], problems: [], later: [], skipped: [] };
  await walk(root, [], scan);
  return scan;
}

/** The size and SHA-256 of a file, read in pieces (a large file is never held whole). */
export async function fileDigest(file: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { size, sha256: hash.digest('hex') };
}
