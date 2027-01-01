// The folder of an export while it is made. All work is done in `<folder>.unfinished`, which this command makes and
// holds a lock in; one rename at the end makes it `<folder>`. So a folder of that name is a finished export, and
// nothing that was there before is ever written to.
import { createHash, randomBytes } from 'node:crypto';
import { type FileHandle, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  ExportError,
  type ExportList,
  FIRST_SCHEMA,
  LIST_FILE,
  LIST_MAX_BYTES,
  LIST_SCHEMA,
  parseList,
} from './export-list.js';
import { LockedFile, tableFiles } from './locked-file.js';
import { bytesIn, digestIn, infoOf } from './plain-file.js';

/** The lock, and the mark: whose export this is, and every file this command wrote. */
const MARK_FILE = '_unfinished.sqlite';
const MARK = 'export';
/** The list is written from memory; this ends nothing in practice. */
const LIST_STALL_MS = 60_000;

/** The bytes that came are not those of the catalog. */
export class DamagedPicture extends Error {}

/** The server stopped sending. */
export class StalledDownload extends Error {}

export interface PictureFile {
  file: string;
  sha256: string;
  bytes: number;
}

export async function refuseExisting(folder: string): Promise<void> {
  if ((await infoOf(folder)) === null) return;
  throw new ExportError(`${folder} exists. An export is a new folder: give it a name that is not taken.`);
}

/** What an export is of. */
export type Scope = Pick<ExportList, 'server' | 'site'>;

const notOurs = (root: string): ExportError =>
  new ExportError(
    `${root} is there, and nothing in it says that this command made it. Move it away, or name another folder.`,
  );

/** The mark of a folder this call makes, or of one that this command made for the same site. */
async function openMark(root: string, { server, site }: Scope): Promise<LockedFile> {
  const scopeOf = (schema: string) => JSON.stringify({ schema, server, site });
  const scope = scopeOf(LIST_SCHEMA);
  await mkdir(path.dirname(root), { recursive: true });
  const isNew = await mkdir(root).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') return false;
      throw error;
    },
  );
  const file = path.join(root, MARK_FILE);
  const isThere = (await infoOf(root))?.isDirectory() && (await infoOf(file))?.isFile();
  if (!isNew && !isThere) throw notOurs(root);
  const mark = await LockedFile.open(file, { make: isNew });
  if (mark === 'busy') throw new ExportError(`Another export is working in ${root}.`);
  if (mark === 'foreign') throw notOurs(root);
  if (isNew) mark.put(MARK, scope);
  const there = mark.get(MARK);
  // Also one that an earlier version of this command began: its files are looked at like any other.
  if (there === scope || there === scopeOf(FIRST_SCHEMA)) return mark;
  mark.close();
  throw there === null
    ? notOurs(root)
    : new ExportError(`${root} is the unfinished export of another site or server. Name another folder, or remove it.`);
}

/** Writes the stream, and stops when no byte came for `stallMs` or more came than expected. */
async function writeBody(handle: FileHandle, body: Readable, bytes: number, stallMs: number, onBytes: OnBytes) {
  const hash = createHash('sha256');
  const stalled = () => body.destroy(new StalledDownload(`The server sent nothing for ${stallMs / 1000} s.`));
  const timer = setTimeout(stalled, stallMs);
  let size = 0;
  try {
    for await (const chunk of body as AsyncIterable<Buffer>) {
      timer.refresh();
      size += chunk.byteLength;
      if (size > bytes) break;
      hash.update(chunk);
      await handle.writeFile(chunk);
      onBytes(size);
    }
  } finally {
    clearTimeout(timer);
  }
  return { size, sha256: hash.digest('hex') };
}

export type OnBytes = (done: number) => void;

const PART = 'part:';
const FILE = 'file:';

export class UnfinishedExport {
  private isOpen = true;

  private constructor(
    readonly folder: string,
    readonly root: string,
    private readonly mark: LockedFile,
  ) {}

  static async open(folder: string, scope: Scope): Promise<UnfinishedExport> {
    const root = `${folder}.unfinished`;
    const copy = new UnfinishedExport(folder, root, await openMark(root, scope));
    await refuseExisting(folder); // another export may have finished before the lock was free
    for (const [key] of copy.mark.entries()) {
      if (key.startsWith(PART)) await rm(path.join(root, key.slice(PART.length)), { force: true });
    }
    return copy;
  }

  /** Whether the picture is there already, by its bytes. */
  async has({ file, sha256, bytes }: PictureFile): Promise<boolean> {
    return (await digestIn(this.root, file, bytes))?.sha256 === sha256;
  }

  /** The SHA-256 this command may have written the file with. */
  private writtenAs(file: string): string[] {
    return JSON.parse(this.mark.get(FILE + file) ?? '[]') as string[];
  }

  /** Whether the file is there; throws unless it is as this command wrote it, so that it may be replaced or removed. */
  private async isOwn(file: string): Promise<boolean> {
    const found = await digestIn(this.root, file);
    if (found === null) return false;
    if (this.writtenAs(file).includes(found.sha256!)) return true;
    throw new ExportError(`${file} in ${this.root} is not as this command wrote it. Move it away and run it again.`);
  }

  /** Puts a file at its place once all its bytes came and are those expected. */
  async put({ file, sha256, bytes }: PictureFile, body: Readable, stallMs: number, onBytes: OnBytes): Promise<void> {
    const name = `_part-${randomBytes(12).toString('hex')}`;
    const part = path.join(this.root, name);
    this.mark.put(PART + name, '');
    const handle = await open(part, 'wx');
    try {
      const came = await writeBody(handle, body, bytes, stallMs, onBytes);
      if (came.size !== bytes || came.sha256 !== sha256) throw new DamagedPicture('its bytes are not those listed');
      await handle.datasync();
      await handle.close();
      await this.isOwn(file);
      this.mark.put(FILE + file, JSON.stringify([...new Set([...this.writtenAs(file), sha256])]));
      const place = path.join(this.root, file);
      await mkdir(path.dirname(place), { recursive: true });
      await rename(part, place);
    } finally {
      await handle.close();
      await rm(part, { force: true });
    }
  }

  /** Removes the files of this command that are not of the list; any other file ends the export unfinished. */
  private async clear(wanted: ReadonlySet<string>): Promise<void> {
    const marks = tableFiles(MARK_FILE);
    for (const entry of await readdir(this.root, { recursive: true, withFileTypes: true })) {
      const file = path.relative(this.root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
      const isLeft = wanted.has(file) || marks.includes(file) || entry.name.startsWith('.');
      if (entry.isDirectory() || isLeft) continue;
      if (await this.isOwn(file)) await rm(path.join(this.root, file));
    }
  }

  private async writeList(list: ExportList): Promise<void> {
    const text = Buffer.from(`${JSON.stringify(list, null, 2)}\n`);
    if (text.length > LIST_MAX_BYTES) {
      throw new ExportError(`The list has ${text.length} bytes; an import reads at most ${LIST_MAX_BYTES}.`);
    }
    const sha256 = createHash('sha256').update(text).digest('hex');
    const file = { file: LIST_FILE, sha256, bytes: text.length };
    await this.put(file, Readable.from([text]), LIST_STALL_MS, () => undefined);
  }

  /** Reads all of it from the disk, as an import does: every file of the list must be there with its bytes. */
  private async requireWhole(): Promise<void> {
    const { items } = parseList((await bytesIn(this.root, LIST_FILE, LIST_MAX_BYTES)) ?? Buffer.alloc(0));
    for (const { file, sha256, bytes } of items) {
      if (file === null || (await this.has({ file, sha256, bytes }))) continue;
      throw new ExportError(`${file} in ${this.root} is not the file of the catalog. Run the command again.`);
    }
  }

  /** Writes the list, reads everything once more and gives the folder its name. */
  async finish(list: ExportList): Promise<void> {
    await this.clear(new Set(list.items.flatMap(({ file }) => file ?? [])));
    await this.writeList(list);
    await this.requireWhole();
    await refuseExisting(this.folder);
    if (process.platform === 'win32') this.close(); // it does not rename a folder with an open file
    await rename(this.root, this.folder);
    this.close();
    for (const file of tableFiles(MARK_FILE)) await rm(path.join(this.folder, file), { force: true });
  }

  close(): void {
    if (this.isOpen) this.mark.close();
    this.isOpen = false;
  }
}
