// The folder of an export of pictures: what is in it, and how a picture gets there. Nothing is followed out of it (no
// link below it is taken), nothing is replaced but what an export wrote and nobody changed since, and a file is there
// under its name only when it is whole.
//
// What an export wrote is known from its list, and until that is written from a log beside it: one line for each file,
// before the file gets its name.
import { rmSync } from 'node:fs';
import { appendFile, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

import { fileDigest } from '../files/folder-scan.js';
import { onInterrupt } from '../files/interrupt.js';
import { writeHashed } from '../files/local/blob-cache.js';
import { withTemporary } from '../files/local/folder.js';
import {
  ExportError,
  type ExportList,
  type ExportScope,
  LIST_FILE,
  LIST_SCHEMA,
  parseList,
  scopeOf,
} from './export-list.js';

const LOG_FILE = '_unfinished.jsonl';

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

const infoOf = (file: string) =>
  lstat(file).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });

const textOf = (file: string): Promise<string | null> =>
  readFile(file, 'utf8').catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });

/** The folder itself, made when it is not there and `make` says so. */
export async function openFolder(named: string, { make }: { make: boolean }): Promise<string> {
  if (make) await mkdir(named, { recursive: true }).catch(() => undefined); // what is wrong is said below
  const root = await realpath(named).catch(() => null);
  if (root === null) throw new ExportError(`${named} does not exist${make ? ' and cannot be made' : ''}.`);
  if (!(await lstat(root)).isDirectory()) throw new ExportError(`${named} is not a folder.`);
  return root;
}

const isPlain = (segment: string): boolean => segment !== '' && !/^\.{1,2}$/.test(segment) && !/[\\:\0]/.test(segment);

/** Where `file` of the list is: always below `root`, by real folders only. */
export async function placeOf(root: string, file: string): Promise<string> {
  const segments = file.split('/');
  if (!segments.every(isPlain)) throw new ExportError(`${file} is no path below the folder.`);
  let parent = root;
  for (const segment of segments.slice(0, -1)) {
    parent = path.join(parent, segment);
    const info = await infoOf(parent);
    if (info === null) break;
    if (!info.isDirectory()) throw new ExportError(`${file}: ${parent} is not a folder of its own (a link or a file).`);
  }
  return path.join(root, ...segments);
}

/** The SHA-256 of a file of the folder, null when there is none; anything but a regular file is refused. */
export async function digestIn(root: string, file: string): Promise<string | null> {
  const place = await placeOf(root, file);
  const info = await infoOf(place);
  if (info === null) return null;
  if (!info.isFile()) throw new ExportError(`${file} is there and is no regular file. Move it away.`);
  return (await fileDigest(place)).sha256;
}

/** The list of a finished export. */
export async function readList(root: string): Promise<ExportList> {
  const text = await textOf(await placeOf(root, LIST_FILE));
  if (text !== null) return parseList(text);
  const isUnfinished = (await infoOf(path.join(root, LOG_FILE))) !== null;
  const why = isUnfinished ? 'the export was not finished; run it again' : 'it is no export of pictures';
  throw new ExportError(`${root} has no ${LIST_FILE}: ${why}.`);
}

/** What earlier runs wrote: by file, the digests it had. */
type Written = Map<string, Set<string>>;

/** The folder as an export finds it. */
export interface ExportFolder {
  root: string;
  scope: ExportScope;
  written: Written;
  /** The files that the list of an earlier export names. */
  listed: readonly string[];
}

function remember(written: Written, file: string, sha256: string): void {
  written.set(file, (written.get(file) ?? new Set()).add(sha256));
}

/** The lines of the log that are whole: a run that was killed may have left half of the last one. */
function logLines(text: string): unknown[] {
  return text.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

const scopeText = ({ server, site, under, allVersions }: ExportScope): string =>
  `site ${site} on ${server}${under === null ? '' : `, below ${under}`}${allVersions ? ', with all versions' : ''}`;

/** An export goes on in its own folder only: another one would leave a list that says less than the folder has. */
function refuseOther(there: ExportScope, scope: ExportScope): void {
  const isSame = there.server === scope.server && there.site === scope.site && there.under === scope.under;
  if (isSame && (scope.allVersions || !there.allVersions)) return;
  throw new ExportError(
    `The folder has an export of ${scopeText(there)}, not of ${scopeText(scope)}. Name another folder.`,
  );
}

async function earlierList(root: string, scope: ExportScope): Promise<ExportList | null> {
  const text = await textOf(await placeOf(root, LIST_FILE));
  if (text === null) return null;
  const list = parseList(text);
  refuseOther(list, scope);
  return list;
}

async function logged(root: string, scope: ExportScope, written: Written): Promise<void> {
  const text = await textOf(await placeOf(root, LOG_FILE));
  if (text === null) return;
  const [head, ...lines] = logLines(text);
  const there = scopeOf(head);
  if (there === null) throw new ExportError(`${LOG_FILE} is there and no export wrote it. Move it away.`);
  refuseOther(there, scope);
  for (const { file, sha256 } of lines as { file: string; sha256: string }[]) remember(written, file, sha256);
}

/** Looks at what is there; writes nothing. */
export async function readFolder(root: string, scope: ExportScope): Promise<ExportFolder> {
  const written: Written = new Map();
  const listed: string[] = [];
  const list = await earlierList(root, scope);
  for (const { file, sha256 } of list?.items.flatMap(({ versions }) => versions) ?? []) {
    if (file === null) continue;
    listed.push(file);
    remember(written, file, sha256);
  }
  await logged(root, scope, written);
  return { root, scope, written, listed };
}

/** Whether an export wrote the file as it is now. */
export const isOwn = ({ written }: ExportFolder, file: string, sha256: string): boolean =>
  written.get(file)?.has(sha256) ?? false;

/** Begins the log anew, with all that earlier runs wrote: also when the list names a file no more, it is known. */
export async function openLog({ root, scope, written }: ExportFolder): Promise<void> {
  const known = [...written].flatMap(([file, digests]) => [...digests].map((sha256) => ({ file, sha256 })));
  const lines = [{ schema: LIST_SCHEMA, ...scope }, ...known].map((line) => `${JSON.stringify(line)}\n`);
  await writeWhole(root, LOG_FILE, lines.join(''));
}

/** The bytes that came are not those of the catalog. */
export class DamagedPicture extends Error {}

interface Expected {
  file: string;
  sha256: string;
  bytes: number;
}

/** Runs `write` with a temporary name beside `target`; Ctrl-C removes it too. */
async function besides(target: string, write: (temporary: string) => Promise<void>): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  await withTemporary(target, async (temporary) => {
    const release = onInterrupt(() => rmSync(path.dirname(temporary), { recursive: true, force: true }));
    try {
      await write(temporary);
    } finally {
      release();
    }
  });
}

/** Puts a picture into the folder once its bytes are those expected; `isNew`: no file was there. */
export async function putPicture(
  folder: ExportFolder,
  { file, sha256, bytes }: Expected,
  isNew: boolean,
  body: () => Promise<Readable>,
): Promise<void> {
  const { root } = folder;
  await besides(await placeOf(root, file), async (temporary) => {
    const came = await writeHashed(await body(), temporary);
    if (came.sha256 !== sha256 || came.size !== bytes) {
      throw new DamagedPicture('the server sent other bytes than the catalog names');
    }
    await appendFile(path.join(root, LOG_FILE), `${JSON.stringify({ file, sha256 })}\n`);
    const target = await placeOf(root, file);
    if (isNew && (await infoOf(target)) !== null) {
      throw new ExportError(`${file} appeared while the export ran; it was left as it is.`);
    }
    await rename(temporary, target);
  });
}

async function writeWhole(root: string, file: string, text: string): Promise<void> {
  const target = await placeOf(root, file);
  await besides(target, async (temporary) => {
    await writeFile(temporary, text, { flag: 'wx' });
    await rename(temporary, target);
  });
}

/** Writes the list. The log goes when nothing is missing: the next run may still have to replace a file it names. */
export async function finishFolder({ root }: ExportFolder, list: ExportList, isWhole: boolean): Promise<void> {
  await writeWhole(root, LIST_FILE, `${JSON.stringify(list, null, 2)}\n`);
  if (isWhole) await rm(path.join(root, LOG_FILE), { force: true });
}
