// The folder of an export while it is made. All work is done in `<folder>.unfinished`, which this command makes and
// holds a lock in; one rename at the end makes it `<folder>`. So a folder of that name is a finished export, and
// nothing that was there before is ever written to.
import { createHash } from 'node:crypto';
import { type FileHandle, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

import { ExportError, type ExportList, LIST_FILE } from './export-list.js';
import { LockedFile, tableFiles } from './locked-file.js';
import { digestIn, infoOf } from './plain-file.js';

/** The lock, and the mark that says whose export this is. */
const MARK_FILE = '_unfinished.sqlite';
/** Downloads under way; its content is nobody's. */
const PARTS = '_parts';
const OWN = [LIST_FILE, PARTS, ...tableFiles(MARK_FILE)];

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

/** Makes the unfinished folder, or finds one this command made: one with other files and no mark is not touched. */
async function requireOwn(root: string): Promise<void> {
  await mkdir(path.dirname(root), { recursive: true });
  await mkdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const isFolder = (await infoOf(root))?.isDirectory() ?? false;
  const names = isFolder ? await readdir(root) : [];
  const mark = await infoOf(path.join(root, MARK_FILE));
  if (isFolder && (names.length === 0 || mark?.isFile())) return;
  throw new ExportError(`${root} is there and was not made by this command. Move it away, or name another folder.`);
}

async function lockedMark(root: string, scope: string): Promise<LockedFile> {
  const mark = await LockedFile.open(path.join(root, MARK_FILE));
  if (mark === null) throw new ExportError(`Another export is working in ${root}.`);
  const there = mark.get('scope') ?? scope;
  if (there === scope) mark.put('scope', scope);
  else mark.close();
  if (there === scope) return mark;
  throw new ExportError(`${root} is the unfinished export of ${there}. Name another folder, or remove that one.`);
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

export class UnfinishedExport {
  private parts = 0;

  private constructor(
    readonly folder: string,
    readonly root: string,
    private readonly mark: LockedFile,
  ) {}

  /** `scope`: the site and its server, in words. */
  static async open(folder: string, scope: string): Promise<UnfinishedExport> {
    const root = `${folder}.unfinished`;
    await requireOwn(root);
    const mark = await lockedMark(root, scope);
    await rm(path.join(root, PARTS), { recursive: true, force: true });
    await mkdir(path.join(root, PARTS));
    return new UnfinishedExport(folder, root, mark);
  }

  /** Whether the picture is there already, by its bytes. */
  async has({ file, sha256, bytes }: PictureFile): Promise<boolean> {
    return (await digestIn(this.root, file, bytes))?.sha256 === sha256;
  }

  /** Puts a picture at its place once all its bytes came and are those of the catalog. */
  async put({ file, sha256, bytes }: PictureFile, body: Readable, stallMs: number, onBytes: OnBytes): Promise<void> {
    const part = path.join(this.root, PARTS, String((this.parts += 1)));
    const handle = await open(part, 'wx');
    try {
      const came = await writeBody(handle, body, bytes, stallMs, onBytes);
      if (came.size !== bytes || came.sha256 !== sha256) throw new DamagedPicture('its bytes are not those listed');
      await handle.datasync();
    } finally {
      await handle.close();
    }
    const place = path.join(this.root, file);
    await mkdir(path.dirname(place), { recursive: true });
    await rename(part, place);
  }

  /**
   * Removes the pictures of earlier runs that the catalog names otherwise now. `known`: every SHA-256 it has; a file
   * with other bytes is not of this command, and the export does not end with it.
   */
  private async clear(wanted: ReadonlySet<string>, known: ReadonlySet<string>): Promise<void> {
    for (const entry of await readdir(this.root, { recursive: true, withFileTypes: true })) {
      const file = path.relative(this.root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
      const isOwn = OWN.includes(file) || wanted.has(file) || entry.name.startsWith('.');
      if (entry.isDirectory() || isOwn) continue;
      const found = entry.isFile() ? await digestIn(this.root, file) : null;
      const isPicture = found?.sha256 != null && known.has(found.sha256);
      if (!isPicture) throw new ExportError(`${file} in ${this.root} is not of this export. Move it away.`);
      await rm(path.join(this.root, file));
    }
  }

  /** Writes the list and gives the folder its name. */
  async finish(list: ExportList, known: ReadonlySet<string>): Promise<void> {
    const wanted = new Set(list.items.flatMap(({ file }) => file ?? []));
    await rm(path.join(this.root, PARTS), { recursive: true, force: true });
    await this.clear(wanted, known);
    await rm(path.join(this.root, LIST_FILE), { force: true });
    const handle = await open(path.join(this.root, LIST_FILE), 'wx');
    await handle.writeFile(`${JSON.stringify(list, null, 2)}\n`);
    await handle.datasync();
    await handle.close();
    await refuseExisting(this.folder);
    if (process.platform === 'win32') this.close(); // it does not rename a folder with an open file
    await rename(this.root, this.folder);
    this.close();
    for (const file of tableFiles(MARK_FILE)) await rm(path.join(this.folder, file), { force: true });
  }

  private isOpen = true;

  close(): void {
    if (this.isOpen) this.mark.close();
    this.isOpen = false;
  }
}
