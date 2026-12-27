// What an import made in a site, kept in the settings folder of this computer while it is not finished. An item is the
// import's own only when it is in this record; nothing else about an item says so. Each change is written down before
// it is sent and again when it is saved, so the next run knows what a stopped one left.
//
// One record is for one list (every byte of it), one server and one site, and one process holds it at a time.
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { configDir } from '../settings.js';
import type { Catalog, MediaItem } from './add-picture.js';
import { ExportError } from './export-list.js';
import { LockedFile } from './locked-file.js';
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

export type Sent = NonNullable<Entry['sent']>;

/**
 * What is known of an item of the record: how to go on with it, or why nobody can. `again`: a change that may still be
 * saved though the site does not know it yet; the same request is sent again, so it is saved once at most.
 */
export type Known = { left: Left | null; again: Sent | null } | { why: string };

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

/**
 * After this a server refuses a request: a day, and an hour to spare. A new request takes its place then, though the
 * catalog may, rarely, still take an entry that was written late (README, "Export and import").
 */
const REQUEST_LIFE_MS = 25 * 60 * 60 * 1000;

/** The time in a request id: `rq_20260105T100000Z_…`. */
function isAlive(request: string): boolean {
  const found = /^rq_(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z_/.exec(request) ?? [];
  const [, year, month, day, hour, minute, second] = found;
  const at = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Date.now() - at < REQUEST_LIFE_MS;
}

/** What became of a change without an answer. `open`: it may still be saved. */
async function outcomeOf({ core, site }: Catalog, request: string): Promise<'saved' | 'not-saved' | 'open'> {
  const { state } = await readPatiently(() => core.media.request({ site, request }));
  if (state === 'applied') return 'saved';
  return state === 'void' || !isAlive(request) ? 'not-saved' : 'open';
}

const TOUCHED = 'an earlier import began it and somebody changed it since; it is left as it is';

export class ImportRecord {
  private constructor(
    private readonly catalog: Catalog,
    private readonly table: LockedFile | null,
  ) {}

  /** `isDry`: nothing will be sent, so no record is made; one that is there is read. */
  static async open(catalog: Catalog, list: Buffer, isDry: boolean): Promise<ImportRecord> {
    const { origin, site } = catalog.files;
    const ofList = createHash('sha256').update(list).digest('hex');
    const key = createHash('sha256')
      .update(JSON.stringify([origin, site, ofList]))
      .digest('hex');
    const file = path.join(configDir(), 'media-imports', `${key}.sqlite`);
    const info = await infoOf(file);
    if (info === null && isDry) return new ImportRecord(catalog, null);
    if (info !== null && !info.isFile()) throw new ExportError(`${file} is no regular file.`);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const table = await LockedFile.open(file, { make: true });
    if (table === 'busy') throw new ExportError('Another import of this folder into this site is running.');
    if (table === 'foreign') throw new ExportError(`${file} is no record of an import.`);
    return new ImportRecord(catalog, table);
  }

  private entry(name: string): Entry {
    const text = this.table?.get(name) ?? null;
    return text === null ? { left: null, sent: null } : (JSON.parse(text) as Entry);
  }

  private write(name: string, entry: Entry): void {
    this.table?.put(name, JSON.stringify(entry));
  }

  /** Before a change is sent. */
  sending(name: string, request: string, leaves: Left): void {
    this.write(name, { left: this.entry(name).left, sent: { request, leaves } });
  }

  saved(name: string, left: Left): void {
    this.write(name, { left, sent: null });
  }

  /** The change that was sent last is refused for good, and no earlier try of it can be saved any more. */
  refused(name: string): void {
    this.write(name, { left: this.entry(name).left, sent: null });
  }

  /** What an earlier run left of an item; null: nothing to be finished. Asks the site, changes nothing. */
  async recall(name: string): Promise<Known | null> {
    const { left, sent } = this.entry(name);
    if (left === null && sent === null) return null;
    const outcome = sent === null ? 'not-saved' : await outcomeOf(this.catalog, sent.request);
    const again = outcome === 'open' ? sent : null;
    const now = outcome === 'saved' ? sent!.leaves : left;
    if (now === null) return again === null ? null : { left: null, again };
    if (now.path === name) return null; // finished: the site itself tells
    return (await isAsLeft(this.catalog, now)) ? { left: now, again } : { why: TOUCHED };
  }

  /** After a lost answer: whether the change is saved, and the item exactly as it left it. */
  async confirms({ request, leaves }: Sent): Promise<'as-left' | 'touched' | 'unknown'> {
    if ((await outcomeOf(this.catalog, request)) !== 'saved') return 'unknown';
    return (await isAsLeft(this.catalog, leaves)) ? 'as-left' : 'touched';
  }

  /**
   * A record without an unfinished item has nothing to tell another run and is emptied, while it is still held. The file
   * stays: another process may be opening it.
   */
  close(): void {
    if (this.table === null) return;
    const entries = this.table.entries().map(([name, text]) => ({ name, ...(JSON.parse(text) as Entry) }));
    if (entries.every(({ name, left, sent }) => sent === null && (left === null || left.path === name))) {
      this.table.clear();
    }
    this.table.close();
  }
}
