// create-foliwake: the files of one demo in the showroom's archive. The archive is foreign input: only plain files with
// plain names inside `demos/<name>/` are taken, within limits, and each path once. All of it is settled here, in
// memory, before anything of the demo is read or a folder is touched.
import { CreateUsageError, TEMPLATE_NAME } from './options.js';
import type { ProjectFile } from './files.js';
import type { TarArchive, TarEntry } from './tar.js';

/** Says that the folder may be taken, and what a copy does not get (demo.ts). */
export const TEMPLATE_FILE = 'template.json';
const TAKEABLE = new RegExp(`^[^/]+/demos/(${TEMPLATE_NAME})/${TEMPLATE_FILE.replace('.', '\\.')}$`);

const MIB = 1024 * 1024;
const MAX_FILES = 1000;
const MAX_BYTES = 50 * MIB;
const MAX_JSON_BYTES = MIB;

/** One part of a path: letters, digits and `_ . @ + -`, not `.` or `..`, no dot at the end, and no Git metadata. */
const SAFE_PART = /^(?!\.git$)[\w.@+-]*[\w@+-]$/i;

export const isSafePath = (file: string): boolean => file.split('/').every((part) => SAFE_PART.test(part));

/** A demo that cannot be used; nothing was written. */
export function broken(name: string, problem: string): CreateUsageError {
  return new CreateUsageError(
    `The demo "${name}" cannot be used: ${problem}. Nothing was written. A newer create-foliwake may know it ` +
      '(`npm create foliwake@latest`); otherwise please report this.',
  );
}

/** The demos that may be taken. */
export function demoNames(archive: TarArchive): string[] {
  const names = archive.entries.map((entry) => TAKEABLE.exec(entry.path)?.[1]);
  return [...new Set(names.filter((name) => name !== undefined))].sort();
}

/** The path that more than one file needs: as its own, also in another letter case, or as a folder. */
function clashIn(files: readonly string[]): string | undefined {
  const taken = new Set<string>();
  for (const file of files) {
    const key = file.toLowerCase();
    if (taken.has(key)) return file;
    taken.add(key);
  }
  const folders = files.flatMap((file) => {
    const parts = file.split('/');
    return parts.slice(1).map((_, at) => parts.slice(0, at + 1).join('/'));
  });
  return folders.find((folder) => taken.has(folder.toLowerCase()));
}

function checkEntries(name: string, entries: readonly TarEntry[]): void {
  if (entries.length > MAX_FILES) throw broken(name, `it has more than ${MAX_FILES} files`);
  const unsafe = entries.find((entry) => !isSafePath(entry.path));
  if (unsafe) throw broken(name, `it has a file with an unsafe name, ${JSON.stringify(unsafe.path)}`);
  const link = entries.find((entry) => entry.kind === 'link');
  if (link) throw broken(name, `${link.path} is a link, and only plain files are taken`);
  const clash = clashIn(entries.map((entry) => entry.path));
  if (clash !== undefined) throw broken(name, `more than one file needs the path ${clash}`);
  const bytes = entries.reduce((sum, entry) => sum + entry.bytes.length, 0);
  if (bytes > MAX_BYTES) throw broken(name, `its files are larger than ${MAX_BYTES / MIB} MiB`);
}

/** The files below `demos/<name>/`, with paths relative to it. GitHub puts one folder around a repository. */
export function demoFiles(archive: TarArchive, name: string): ProjectFile[] {
  const tops = new Set(archive.entries.map((entry) => entry.path.split('/', 1)[0]));
  if (tops.size !== 1) throw broken(name, 'its archive does not have exactly one folder at its top');
  const folder = `${[...tops][0]}/demos/${name}/`;
  const inDemo = archive.entries.filter((entry) => entry.path.startsWith(folder) && entry.kind !== 'folder');
  const entries = inDemo.map((entry) => ({ ...entry, path: entry.path.slice(folder.length) }));
  checkEntries(name, entries);
  return entries.map(({ path, bytes }) => ({ path, bytes }));
}

export type JsonObject = Record<string, unknown>;
export const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A JSON object among the files. */
export function jsonOf(name: string, files: readonly ProjectFile[], file: string): JsonObject {
  const bytes = files.find((each) => each.path === file)?.bytes;
  if (!bytes) throw broken(name, `it has no ${file}`);
  if (bytes.length > MAX_JSON_BYTES) throw broken(name, `its ${file} is larger than ${MAX_JSON_BYTES / MIB} MiB`);
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (isObject(value)) return value;
  } catch {
    // The same answer as for a value that is no object.
  }
  throw broken(name, `its ${file} is no JSON object`);
}
