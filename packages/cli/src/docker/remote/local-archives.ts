// The archives that `docker backup --to-remote` made in the default place, in the order they were made: with
// `--keep-local` only the newest of them stay. Each is known by its name, size, time and inode. Any other file is never
// touched: one of a plain `docker backup` or of `docker update`, and one that took the place of ours.
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { backupStateDir, backupsDir } from '../settings-files.js';

interface MadeArchive {
  name: string;
  /** Which file it is, and in which state. */
  facts: string;
}

const listFile = (env: NodeJS.ProcessEnv, instance: string): string =>
  path.join(backupStateDir(env, instance), 'local-archives.json');

function factsOf(file: string): string | null {
  const stats = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stats?.isFile() ? [stats.ino, stats.size, stats.mtimeNs].join(':') : null;
}

const isMade = (value: unknown): value is MadeArchive => {
  const { name, facts } = (value ?? {}) as Partial<MadeArchive>;
  return typeof name === 'string' && path.basename(name) === name && typeof facts === 'string';
};

/** The list; empty when there is none or it cannot be read: then nothing is deleted. */
function readList(env: NodeJS.ProcessEnv, instance: string): MadeArchive[] {
  try {
    const list: unknown = JSON.parse(readFileSync(listFile(env, instance), 'utf8'));
    return Array.isArray(list) ? list.filter(isMade) : [];
  } catch {
    return [];
  }
}

function writeList(env: NodeJS.ProcessEnv, instance: string, list: readonly MadeArchive[]): void {
  const file = listFile(env, instance);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.part`, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.part`, file);
}

/** Those of the list that are still there as they were made. */
function presentOf(env: NodeJS.ProcessEnv, instance: string): MadeArchive[] {
  const folder = backupsDir(env, instance);
  return readList(env, instance).filter(({ name, facts }) => factsOf(path.join(folder, name)) === facts);
}

/** Notes an archive that was just made in the default place. */
export function noteArchive(env: NodeJS.ProcessEnv, instance: string, file: string): void {
  const made = { name: path.basename(file), facts: factsOf(file) ?? '' };
  writeList(env, instance, [...presentOf(env, instance), made]);
}

/** Deletes all but the newest `keep` of them; the names of the deleted ones. */
export function deleteOlder(env: NodeJS.ProcessEnv, instance: string, keep: number): string[] {
  const present = presentOf(env, instance);
  const older = present.slice(0, Math.max(0, present.length - keep));
  for (const { name } of older) rmSync(path.join(backupsDir(env, instance), name));
  writeList(env, instance, present.slice(older.length));
  return older.map(({ name }) => name);
}
