// What an import made in a site, kept in the settings folder of this computer while it is not finished. An item is the
// import's own only when it is in this record; nothing else about an item says so. Each change is written down before
// it is sent and again when it is saved, so the next run knows what a stopped one left.
//
// One record is for one list (every byte of it), one server and one site, and one process holds it at a time.
import { createHash } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { configDir } from '../settings.js';
import type { Catalog, MediaItem } from './add-picture.js';
import { ExportError } from './export-list.js';
import { LockedFile, tableFiles } from './locked-file.js';
import { infoOf } from './plain-file.js';
import { codeOf, readPatiently } from './requests.js';

/** An item as the import left it. */
export interface Left {
  id: string;
  rev: number;
  path: string;
}

interface Entry {
  /** After the last change that is known to be saved; null: none is. */
  left: Left | null;
  /** The change that was sent and not answered yet, and how it leaves the item. */
  sent: { request: string; leaves: Left } | null;
}

/** What is known of an item of the record: how to go on with it, or why nobody can. */
export type Known = { left: Left | null } | { why: string };

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';

/** The id of the item that a `media.create` with this request makes, as the engine's contract has it. */
export function itemIdOf(site: string, request: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(['catalog-item/1', site, request]))
    .digest();
  return `as_${Array.from(digest.subarray(0, 20), (byte) => CROCKFORD[byte & 31]).join('')}`;
}

/** Whether the site has the item exactly as the import left it. */
async function isAsLeft({ core, site }: Catalog, { id, rev, path: name }: Left): Promise<boolean> {
  try {
    const item: MediaItem = await readPatiently(() => core.media.get({ site, item: `~${id}` }));
    return item.rev === rev && item.path === name;
  } catch (error) {
    if (codeOf(error) === 'MEDIA_ITEM_UNKNOWN') return false;
    throw error;
  }
}

/** What became of a change without an answer: saved, not saved, or not known yet. */
export async function outcomeOf({ core, site }: Catalog, request: string): Promise<'saved' | 'not-saved' | 'open'> {
  const { state } = await readPatiently(() => core.media.request({ site, request }));
  if (state === 'pending') return 'open';
  return state === 'applied' ? 'saved' : 'not-saved';
}

const TOUCHED = 'an earlier import began it and somebody changed it since; it is left as it is';
const OPEN = 'the last change of an earlier import is not finished in the catalog yet; run the command again later';

export class ImportRecord {
  private constructor(
    private readonly catalog: Catalog,
    private readonly table: LockedFile,
    private readonly file: string,
  ) {}

  static async open(catalog: Catalog, list: Buffer): Promise<ImportRecord> {
    const { origin, site } = catalog.files;
    const ofList = createHash('sha256').update(list).digest('hex');
    const key = createHash('sha256')
      .update(JSON.stringify([origin, site, ofList]))
      .digest('hex');
    const file = path.join(configDir(), 'media-imports', `${key}.sqlite`);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const info = await infoOf(file);
    if (info !== null && !info.isFile()) throw new ExportError(`${file} is no regular file.`);
    const table = await LockedFile.open(file);
    if (table === null) throw new ExportError('Another import of this folder into this site is running.');
    return new ImportRecord(catalog, table, file);
  }

  private entry(name: string): Entry {
    const text = this.table.get(name);
    return text === null ? { left: null, sent: null } : (JSON.parse(text) as Entry);
  }

  private write(name: string, entry: Entry): void {
    this.table.put(name, JSON.stringify(entry));
  }

  /** Before a change is sent. */
  sending(name: string, request: string, leaves: Left): void {
    this.write(name, { left: this.entry(name).left, sent: { request, leaves } });
  }

  saved(name: string, left: Left): void {
    this.write(name, { left, sent: null });
  }

  /** What an earlier run left of an item; null: nothing to be finished. Asks the site, changes nothing. */
  async recall(name: string): Promise<Known | null> {
    const { left, sent } = this.entry(name);
    if (left === null && sent === null) return null;
    const outcome = sent === null ? 'not-saved' : await outcomeOf(this.catalog, sent.request);
    if (outcome === 'open') return { why: OPEN };
    const now = outcome === 'saved' ? sent!.leaves : left;
    if (now === null || now.path === name) return null; // not made, or finished: the site itself tells
    return (await isAsLeft(this.catalog, now)) ? { left: now } : { why: TOUCHED };
  }

  /** After a lost answer: whether the change is saved, and the item exactly as it left it. */
  async confirms({ request, leaves }: NonNullable<Entry['sent']>): Promise<'as-left' | 'touched' | 'unknown'> {
    if ((await outcomeOf(this.catalog, request)) !== 'saved') return 'unknown';
    return (await isAsLeft(this.catalog, leaves)) ? 'as-left' : 'touched';
  }

  /** A record without an unfinished item has nothing to tell another run, and goes. */
  async close(): Promise<void> {
    const entries = this.table.entries().map(([name, text]) => ({ name, ...(JSON.parse(text) as Entry) }));
    const isDone = entries.every(({ name, left, sent }) => sent === null && left?.path === name);
    this.table.close();
    if (isDone) for (const file of tableFiles(this.file)) await rm(file, { force: true });
  }
}
